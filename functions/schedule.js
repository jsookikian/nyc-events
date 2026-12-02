/* {
  "function-description": {
    "title": "Start or stop the tick schedule",
    "description": "GET ?do=start books the recurring tick (every 15 minutes, the plan's minimum); ?do=stop cancels it; ?do=now runs one tick in ~20 s; ?do=status shows the latest tick log lines.",
    "public": true,
    "exported": false
  }
} */

import { route, json, scheduleRecurring, scheduleTask, cancelRecurringSchedules } from "../system/serverless";

const HANDLE = { requestingObjectId: "ingest-tick", requestType: "tick" };

export default route({
  async GET(request, ctx) {
    const what = new URL(request.url).searchParams.get("do") || "status";
    try {
      if (what === "start") {
        await cancelRecurringSchedules(ctx, HANDLE);
        const rec = await scheduleRecurring(ctx, {
          title: "NYC events ingest tick",
          cron: "*/15 * * * *",
          ...HANDLE,
          requestFunction: "tick",
          requestFunctionParams: {},
        });
        return json({ started: true, schedule: rec });
      }
      if (what === "now") {
        // One-off tick in ~20 s, for testing or an on-demand run; the recurring schedule is unaffected.
        // ?n=5 books five ticks 30 s apart (chunk jobs run one per tick, so a test needs several).
        const n = Math.min(12, Math.max(1, parseInt(new URL(request.url).searchParams.get("n") || "1", 10) || 1));
        // ?gap=<8..60> seconds between ticks (default 30). Claims are atomic, so closely spaced ticks just work in parallel.
        const gap = Math.min(60, Math.max(8, parseInt(new URL(request.url).searchParams.get("gap") || "30", 10) || 30));
        const booked = [];
        for (let i = 0; i < n; i++) {
          const t = await scheduleTask(ctx, {
            title: "NYC events tick (on demand)",
            runOn: new Date(Date.now() + 20 * 1000 + i * gap * 1000),
            requestingObjectId: "ingest-tick-now-" + Date.now() + "-" + i,
            requestType: "tick-now",
            requestFunction: "tick",
            requestFunctionParams: {},
          });
          booked.push(t.runOn);
        }
        return json({ booked });
      }
      if (what === "stop") {
        return json({ stopped: true, cancelled: await cancelRecurringSchedules(ctx, HANDLE) });
      }
      const log = await ctx.db.query(`SELECT at, note FROM nycev_tick_log ORDER BY at DESC LIMIT 8`, []);
      return json({ now: new Date().toISOString(), log });
    } catch (e) {
      return json({ ok: false, error: String((e && e.message) || e) });
    }
  },
});
