/* {
  "function-description": {
    "title": "Ingest tick",
    "description": "Scheduler callback. Reaps stuck jobs, enqueues the daily ingest per source, then runs due jobs from nycev_jobs within a small time budget; books a follow-up tick (up to 6 in a row) while due work remains. PRIVATE and NOT EXPORTED: only the platform scheduler calls it. Always answers 2xx once a failure is recorded in the job row, because a failed scheduler run is never retried.",
    "public": false,
    "exported": false
  }
} */

import { route, json, readBody, scheduleTask } from "../system/serverless";
import { runIngest } from "./lib/ingest-run.js";
import { runClassify } from "./lib/classify-run.js";
import { runExtractPlan, runExtractChunkJob } from "./lib/extract-run.js";
import { runGeocodeBackfill } from "./lib/geocode-backfill.js";
import { enqueue, reap, dispatch, claim, succeed, fail, isOneShot } from "./lib/queue.js";

const nyToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

const START_NEW_JOB_BEFORE_MS = 3000; // classify takes ~3-4 s; keep the whole tick well under the 10 s budget
const MAX_JOBS_PER_TICK = 3;
// Follow-up ticks: a tick that leaves due work books one more tick CHAIN_GAP_S later, up to MAX_CHAIN in a row,
// so a backlog drains in minutes instead of one job per 15-minute cron tick. The cron tick starts each chain at 0;
// at most MAX_CHAIN one-off bookings per cron period. Claims are atomic, so an overlapping tick is harmless.
const MAX_CHAIN = 6;
const CHAIN_GAP_S = 20;
const MAX_FOLLOWUPS_PER_HOUR = 40;

async function runJob(ctx, job) {
  if (job.kind === "ingest") {
    const src = await ctx.db.query(`SELECT slug, extractor FROM nycev_sources WHERE id = $1`, [job.source_id]);
    if (!src.length) throw new Error("source no longer exists");
    // A queued 'ingest' for an LLM-text source (older jobs, manual queueing) must never run the JSON-LD path,
    // which would find no events and wrongly flag the source stale. Run its extract plan instead.
    if (!isOneShot(src[0].extractor)) {
      const planRes = await runExtractPlan(ctx, job);
      return { ok: planRes.ok !== false, summary: JSON.stringify(planRes).slice(0, 600), res: planRes };
    }
    const res = await runIngest(ctx, { slug: src[0].slug });
    // Success must be explicit: a result like {error: "..."} has no ok flag and used to count as a success.
    return { ok: res.ok === true && !res.crashed, summary: JSON.stringify(res).slice(0, 600), res };
  }
  if (job.kind === "classify") {
    const res = await runClassify(ctx, {});
    return { ok: res.ok !== false && !res.crashed, summary: JSON.stringify({ ...res, results: undefined, rawText: undefined }).slice(0, 600), res };
  }
  if (job.kind === "extract-plan" || job.kind === "extract-chunk") {
    const res = job.kind === "extract-plan" ? await runExtractPlan(ctx, job) : await runExtractChunkJob(ctx, job);
    return { ok: res.ok !== false, summary: JSON.stringify(res).slice(0, 600), res };
  }
  if (job.kind === "geocode") {
    const res = await runGeocodeBackfill(ctx, nyToday());
    return { ok: res.ok !== false, summary: JSON.stringify(res).slice(0, 600), res };
  }
  // An unknown kind can never succeed, so fail it for good instead of retrying.
  return { ok: false, permanent: true, summary: `unknown job kind '${job.kind}'`, res: {} };
}

export default route({
  async POST(request, ctx) {
    const t0 = Date.now();
    const log = [];
    let chain = 0;
    try {
      const body = await readBody(request);
      chain = Math.min(MAX_CHAIN, Math.max(0, parseInt(body && body.chain, 10) || 0));
    } catch (_) {}
    try {
      const now = new Date();
      const reaped = await reap(ctx, now);
      const dispatched = await dispatch(ctx, now);
      if (reaped || dispatched) log.push(`reaped=${reaped} dispatched=${dispatched}`);
      // Book the follow-up BEFORE running jobs: a slow model call can push this tick past the platform's time
      // limit, which kills it outright, and a killed tick must still hand the backlog to the next one.
      // The scheduler does not hand requestFunctionParams to the body reliably, so the hard cap is in the database:
      // at most MAX_FOLLOWUPS_PER_HOUR follow-up bookings (tick-log rows with "next=") in the last hour.
      const recent = await ctx.db.query(
        `SELECT count(*) AS n FROM nycev_tick_log WHERE at > $1 AND note LIKE '%next=%'`,
        [new Date(Date.now() - 3600 * 1000).toISOString()],
      );
      if (chain < MAX_CHAIN && Number(recent[0].n) < MAX_FOLLOWUPS_PER_HOUR) {
        const runOn = new Date(Date.now() + CHAIN_GAP_S * 1000);
        const due = await ctx.db.query(`SELECT id FROM nycev_jobs WHERE status = 'queued' AND run_after <= $1 LIMIT 1`, [runOn.toISOString()]);
        if (due.length) {
          try {
            await scheduleTask(ctx, {
              title: "NYC events tick (follow-up)",
              runOn,
              requestingObjectId: `ingest-tick-chain-${Date.now()}`,
              requestType: "tick-chain",
              requestFunction: "tick",
              requestFunctionParams: { chain: chain + 1 },
            });
            log.push(`next=${chain + 1}`);
          } catch (e) {
            log.push(`follow-up not booked: ${String((e && e.message) || e).slice(0, 120)}`);
          }
        }
      }

      for (let i = 0; i < MAX_JOBS_PER_TICK && Date.now() - t0 < START_NEW_JOB_BEFORE_MS; i++) {
        const job = await claim(ctx, new Date());
        if (!job) break;
        try {
          const out = await runJob(ctx, job);
          if (out.ok) {
            await succeed(ctx, job, new Date(), out.summary);
            if (job.kind === "ingest" || job.kind === "extract-chunk" || (job.kind === "classify" && Number(out.res.remainingGroups) > 0)) {
              await enqueue(ctx, "classify", null, new Date());
            }
            // New rows may lack coordinates (the ingest geocoding budget defers lookups); keep backfilling while work remains.
            if (job.kind === "ingest" || job.kind === "extract-chunk" || (job.kind === "geocode" && Number(out.res.deferred) > 0)) {
              await enqueue(ctx, "geocode", null, new Date());
            }
            log.push(`${job.kind}#${job.attempts} ok`);
          } else {
            const dead = await fail(ctx, job, new Date(), out.summary, out.permanent);
            log.push(`${job.kind}#${job.attempts} ${dead ? "FAILED" : "retry"}`);
          }
        } catch (e) {
          const dead = await fail(ctx, job, new Date(), String((e && e.message) || e));
          log.push(`${job.kind}#${job.attempts} ${dead ? "FAILED" : "retry"}: ${String((e && e.message) || e).slice(0, 120)}`);
        }
      }
      if (!log.length) log.push("idle");
    } catch (e) {
      log.push(`tick error: ${String((e && e.message) || e).slice(0, 200)}`);
    }
    const note = `${chain ? `chain=${chain} ` : ""}${log.join("; ")} ms=${Date.now() - t0}`;
    try {
      await ctx.db.query(`INSERT INTO nycev_tick_log (at, note) VALUES ($1, $2)`, [new Date().toISOString(), note]);
    } catch (_) {}
    return json({ ok: true, note }); // always 2xx: the outcome is in the job rows
  },
});
