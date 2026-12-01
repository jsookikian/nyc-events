/* {
  "function-description": {
    "title": "Ingest a source",
    "description": "GET ?source=<slug>[&dry=1][&force=1] fetches one source, extracts events, validates against the last good run, normalizes and upserts. Thin wrapper over lib/ingest-run.js (the scheduled tick calls the same code).",
    "public": true,
    "exported": false
  }
} */

import { route, json } from "../system/serverless";
import { runIngest } from "./lib/ingest-run.js";

export default route({
  async GET(request, ctx) {
    const q = new URL(request.url).searchParams;
    const slug = q.get("source");
    if (!slug) return json({ error: "pass ?source=<slug>" }, { status: 400 });
    try {
      return json(await runIngest(ctx, { slug, dry: q.get("dry") === "1", force: q.get("force") === "1" }));
    } catch (e) {
      return json({ ok: false, crashed: true, error: String((e && e.stack) || e).slice(0, 1500) });
    }
  },
});
