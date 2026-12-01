/* {
  "function-description": {
    "title": "Ingest tick (spike)",
    "description": "Scheduler callback. Claims one queued job with a single UPDATE ... RETURNING and logs it. PRIVATE and NOT EXPORTED: only the platform scheduler calls it. Booked with params.fail=true it deliberately returns 500 to test failed-run behavior.",
    "public": false,
    "exported": false
  }
} */

import { route, json, readBody } from "../system/serverless";

export default route({
  async POST(request, ctx) {
    const body = await readBody(request);
    const params = body.params ?? {};
    const t0 = Date.now();
    const claimed = await ctx.db.query(
      `UPDATE nycev_jobs SET status = 'running', attempts = attempts + 1, claimed_at = now()
       WHERE id = (SELECT id FROM nycev_jobs WHERE status = 'queued' AND run_after <= now() ORDER BY run_after LIMIT 1)
       RETURNING id, kind, attempts`,
      [],
    );
    const job = claimed[0] ?? null;
    if (job) await ctx.db.query(`UPDATE nycev_jobs SET status = 'done' WHERE id = $1`, [job.id]);
    await ctx.db.query(`INSERT INTO nycev_tick_log (note) VALUES ($1)`, [
      `tick fail=${!!params.fail} job=${job ? job.kind + "#" + job.attempts : "none"} ms=${Date.now() - t0} task=${body.task?.id ?? "?"}`,
    ]);
    if (params.fail) return json({ error: "deliberate failure" }, { status: 500 });
    return json({ ok: true, claimed: !!job });
  },
});
