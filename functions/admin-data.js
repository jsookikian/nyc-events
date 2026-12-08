/* {
  "function-description": {
    "title": "Admin data (read-only)",
    "description": "Sources with health, map coverage, recent jobs, tick log, counts, and events needing attention (pending or flagged external link). ?failed=1 lists every failed or running job and the queued backlog. Read-only.",
    "public": true,
    "exported": false
  }
} */

import { route, json } from "../system/serverless";
import { geocodeCoverage } from "./lib/geocode-backfill.js";

const nyToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());

export default route({
  async GET(request, ctx) {
    const q = (sql, p = []) => ctx.db.query(sql, p);
    try {
      // ?failed=1: every failed or running job (the main view shows only the 25 newest jobs), plus the queue backlog by kind/source.
      if (new URL(request.url).searchParams.get("failed") === "1") {
        const [failed, backlog] = await Promise.all([
          q(`SELECT j.id, j.kind, j.status, j.attempts, j.last_error, j.result, j.payload, j.created_at, j.claimed_at, j.finished_at, s.slug
               FROM nycev_jobs j LEFT JOIN nycev_sources s ON s.id = j.source_id
              WHERE j.status IN ('failed','running') ORDER BY j.created_at DESC LIMIT 200`),
          q(`SELECT j.kind, s.slug, count(*) AS n, min(j.created_at) AS oldest
               FROM nycev_jobs j LEFT JOIN nycev_sources s ON s.id = j.source_id
              WHERE j.status = 'queued' GROUP BY j.kind, s.slug ORDER BY n DESC`),
        ]);
        return json({ now: new Date().toISOString(), failed, backlog });
      }
      const [sources, jobs, ticks, byStatus, unclassified, attention, jobCounts, coverage] = await Promise.all([
        q(`SELECT s.slug, s.name, s.source_type, s.url, s.enabled, s.stale, s.last_error, s.last_fetched_at, s.last_success_at, s.last_row_count,
                  (SELECT count(*) FROM nycev_events e WHERE e.source_id = s.id AND e.status = 'published' AND e.local_date >= $1) AS upcoming,
                  (SELECT count(*) FROM nycev_events e WHERE e.source_id = s.id AND e.missing_since IS NOT NULL AND e.local_date >= $1) AS missing
             FROM nycev_sources s ORDER BY s.name`, [new Date().toISOString().slice(0, 10)]),
        q(`SELECT j.id, j.kind, j.status, j.attempts, j.last_error, j.result, j.created_at, j.run_after, j.finished_at, s.slug
             FROM nycev_jobs j LEFT JOIN nycev_sources s ON s.id = j.source_id
             WHERE j.created_at IS NOT NULL ORDER BY j.created_at DESC LIMIT 25`),
        q(`SELECT at, note FROM nycev_tick_log ORDER BY at DESC LIMIT 10`),
        q(`SELECT status, count(*) AS n FROM nycev_events GROUP BY status`),
        q(`SELECT count(*) AS n FROM nycev_events WHERE class_version IS NULL AND status != 'rejected'`),
        q(`SELECT e.id, e.title, e.local_date, e.local_time, e.price_tier, e.url, e.link_host, e.link_external, e.status, e.reviewed
             FROM nycev_events e
             WHERE e.reviewed = false AND (e.status = 'pending' OR e.link_external = true)
             ORDER BY e.local_date LIMIT 60`),
        q(`SELECT status, count(*) AS n FROM nycev_jobs WHERE created_at IS NOT NULL GROUP BY status`),
        geocodeCoverage(ctx, nyToday()),
      ]);
      return json({ now: new Date().toISOString(), sources, jobs, ticks, byStatus, unclassified: unclassified[0].n, attention, jobCounts, coverage });
    } catch (e) {
      return json({ ok: false, error: String((e && e.message) || e) });
    }
  },
});
