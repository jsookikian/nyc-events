import { syncSources } from "./sync-sources.js";
import { syncCategories } from "./categories.js";

// DB-backed job queue. All timestamps are written from JS as ISO strings so text comparisons in SQL
// (run_after <= $now) are reliable on CosmicDB; never rely on the now() default for queue columns.

export const MAX_ATTEMPTS = 3;

// Extractors that read structured data in one request (no model): their sources run a one-shot 'ingest' job.
// Everything else (html-llm, rss-llm) runs an 'extract-plan' that queues model chunk jobs.
export const isOneShot = (extractor) => extractor === "jsonld" || extractor === "tribe-api" || extractor === "squarespace-events" || extractor === "detail-jsonld";
const STUCK_MS = 5 * 60 * 1000; // a 'running' job older than this is assumed dead (tick crashed or timed out)
const REDISPATCH_MS = 20 * 60 * 60 * 1000; // a source is re-ingested about once a day

const iso = (d) => new Date(d).toISOString();

// Enqueue unless an identical job is already queued or running. Returns true when a job was added.
export async function enqueue(ctx, kind, sourceId = null, runAfter = new Date(), payload = null, dedupe = true) {
  const dup = !dedupe ? [] : sourceId
    ? await ctx.db.query(`SELECT id FROM nycev_jobs WHERE kind = $1 AND source_id = $2 AND status IN ('queued','running') LIMIT 1`, [kind, sourceId])
    : await ctx.db.query(`SELECT id FROM nycev_jobs WHERE kind = $1 AND source_id IS NULL AND status IN ('queued','running') LIMIT 1`, [kind]);
  if (dup.length) return false;
  await ctx.db.query(
    `INSERT INTO nycev_jobs (kind, source_id, status, run_after, created_at, payload) VALUES ($1, $2, 'queued', $3, $3, $4)`,
    [kind, sourceId, iso(runAfter), payload],
  );
  return true;
}

// Jobs stuck 'running' go back to the queue, or fail once they have used their attempts.
export async function reap(ctx, now) {
  const res = await ctx.db.query(
    `UPDATE nycev_jobs SET status = CASE WHEN attempts >= $1 THEN 'failed' ELSE 'queued' END,
       last_error = 'timed out while running', finished_at = CASE WHEN attempts >= $1 THEN $2 ELSE NULL END
     WHERE status = 'running' AND claimed_at < $3 RETURNING id`,
    [MAX_ATTEMPTS, iso(now), iso(now.getTime() - STUCK_MS)],
  );
  return res.length;
}

// Once a day per enabled source (and whenever events are waiting for classification).
export async function dispatch(ctx, now) {
  let added = 0;
  await syncCategories(ctx); // before sources: a source's default_categories may name a new slug
  await syncSources(ctx);
  const sources = await ctx.db.query(`SELECT id, extractor FROM nycev_sources WHERE enabled = true`, []);
  const cutoff = iso(now.getTime() - REDISPATCH_MS);
  for (const s of sources) {
    const recent = await ctx.db.query(
      `SELECT id FROM nycev_jobs WHERE kind IN ('ingest','extract-plan') AND source_id = $1 AND (status IN ('queued','running') OR run_after > $2) LIMIT 1`,
      [s.id, cutoff],
    );
    const kind = isOneShot(s.extractor) ? "ingest" : "extract-plan";
    if (!recent.length && (await enqueue(ctx, kind, s.id, now))) added++;
  }
  const waiting = await ctx.db.query(
    `SELECT count(*) AS n FROM nycev_events WHERE class_version IS NULL AND status != 'rejected' AND reviewed = false`,
    [],
  );
  if (Number(waiting[0].n) > 0 && (await enqueue(ctx, "classify", null, now))) added++;
  return added;
}

// Claim at most one due job with a single UPDATE ... RETURNING (safe if two ticks ever overlap). One-shot ingests
// go first: they take a few seconds, never call the model, and should not wait behind a backlog of model chunks.
export async function claim(ctx, now) {
  const rows = await ctx.db.query(
    `UPDATE nycev_jobs SET status = 'running', attempts = attempts + 1, claimed_at = $1
     WHERE id = (SELECT id FROM nycev_jobs WHERE status = 'queued' AND run_after <= $1
                 ORDER BY CASE WHEN kind = 'ingest' THEN 0 ELSE 1 END, run_after LIMIT 1)
     RETURNING id, kind, source_id, attempts, payload, last_error`,
    [iso(now)],
  );
  return rows[0] || null;
}

export async function succeed(ctx, job, now, result) {
  await ctx.db.query(
    `UPDATE nycev_jobs SET status = 'done', finished_at = $2, last_error = NULL, result = $3 WHERE id = $1`,
    [job.id, iso(now), String(result || "").slice(0, 900)],
  );
}

// A failed job is retried with a growing delay until it has used MAX_ATTEMPTS, then stays 'failed'.
export async function fail(ctx, job, now, message, permanent = false) {
  const exhausted = permanent || job.attempts >= MAX_ATTEMPTS;
  await ctx.db.query(
    `UPDATE nycev_jobs SET status = $2, last_error = $3, finished_at = $4, run_after = $5 WHERE id = $1`,
    [
      job.id,
      exhausted ? "failed" : "queued",
      String(message || "unknown error").slice(0, 900),
      exhausted ? iso(now) : null,
      iso(exhausted ? now : now.getTime() + job.attempts * 10 * 60 * 1000),
    ],
  );
  return exhausted;
}
