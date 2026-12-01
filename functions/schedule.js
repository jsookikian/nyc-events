/* {
  "function-description": {
    "title": "Start or stop the tick schedule",
    "description": "GET ?do=start books the recurring tick (every 15 minutes, the plan's minimum); ?do=stop cancels it; ?do=status shows the latest tick log lines.",
    "public": true,
    "exported": false
  }
} */

import { route, json, scheduleRecurring, cancelRecurringSchedules } from "../system/serverless";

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
