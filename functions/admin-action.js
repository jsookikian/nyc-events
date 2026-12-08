/* {
  "function-description": {
    "title": "Admin actions",
    "description": "POST JSON. {action:'enqueue', kind:'ingest'|'classify'|'geocode', slug?} queues a job for the next tick; {action:'retry'} makes all queued/failed jobs due now; {action:'review', id, decision:'approve'|'reject'} sets an event's status and locks it against re-scrape overwrites; {action:'reclassify'} hands every upcoming unreviewed event back to the LLM classifier.",
    "public": true,
    "exported": false
  }
} */

import { route, json, readBody } from "../system/serverless";
import { enqueue, isOneShot } from "./lib/queue.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export default route({
  async POST(request, ctx) {
    let body;
    try {
      body = await readBody(request);
    } catch (_) {
      return json({ ok: false, error: "bad request body" }, { status: 400 });
    }
    try {
      if (body.action === "enqueue") {
        if (body.kind === "classify") return json({ ok: true, queued: await enqueue(ctx, "classify", null, new Date()) });
        if (body.kind === "geocode") return json({ ok: true, queued: await enqueue(ctx, "geocode", null, new Date()) });
        if (body.kind === "ingest") {
          const s = await ctx.db.query(`SELECT id, extractor FROM nycev_sources WHERE slug = $1`, [String(body.slug || "")]);
          if (!s.length) return json({ ok: false, error: "unknown source" }, { status: 404 });
          // JSON-LD sources run a one-shot ingest; LLM-text sources run a plan that queues chunk jobs.
          const kind = isOneShot(s[0].extractor) ? "ingest" : "extract-plan";
          return json({ ok: true, kind, queued: await enqueue(ctx, kind, s[0].id, new Date()) });
        }
        return json({ ok: false, error: "kind must be ingest, classify or geocode" }, { status: 400 });
      }
      if (body.action === "reclassify") {
        // After categories change: hand every upcoming, unreviewed event back to the LLM classifier, which replaces
        // its categories with ones from the current list. Past events and human-reviewed rows keep theirs.
        const today = new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York" }).format(new Date());
        const rows = await ctx.db.query(
          `UPDATE nycev_events SET class_version = NULL
            WHERE reviewed = false AND status != 'rejected' AND local_date >= $1 AND class_version IS NOT NULL RETURNING id`,
          [today],
        );
        return json({ ok: true, reset: rows.length, queued: await enqueue(ctx, "classify", null, new Date()) });
      }
      if (body.action === "retry") {
        // Make every waiting or failed job due immediately and give failed ones a fresh set of attempts.
        const now = new Date().toISOString();
        const rows = await ctx.db.query(
          `UPDATE nycev_jobs SET status = 'queued', attempts = CASE WHEN status = 'failed' THEN 0 ELSE attempts END,
             run_after = $1, finished_at = NULL WHERE status IN ('queued','failed') AND created_at IS NOT NULL RETURNING id`,
          [now],
        );
        return json({ ok: true, retried: rows.length });
      }
      if (body.action === "review") {
        if (!UUID.test(String(body.id || ""))) return json({ ok: false, error: "bad id" }, { status: 400 });
        if (body.decision !== "approve" && body.decision !== "reject") return json({ ok: false, error: "decision must be approve or reject" }, { status: 400 });
        const status = body.decision === "approve" ? "published" : "rejected";
        // reviewed = true locks the row: a re-scrape will never overwrite a human decision.
        const rows = await ctx.db.query(`UPDATE nycev_events SET status = $2, reviewed = true WHERE id = $1 RETURNING id`, [body.id, status]);
        return json({ ok: true, updated: rows.length, status });
      }
      return json({ ok: false, error: "unknown action" }, { status: 400 });
    } catch (e) {
      return json({ ok: false, error: String((e && e.message) || e) }, { status: 500 });
    }
  },
});
