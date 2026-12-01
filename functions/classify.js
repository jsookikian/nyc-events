/* {
  "function-description": {
    "title": "Classify events (LLM)",
    "description": "GET processes one batch of up to 8 distinct event titles not yet LLM-classified; ?dry=1 previews. Thin wrapper over lib/classify-run.js (the scheduled tick calls the same code).",
    "public": true,
    "exported": false
  }
} */

import { route, json } from "../system/serverless";
import { runClassify } from "./lib/classify-run.js";

export default route({
  async GET(request, ctx) {
    const dry = new URL(request.url).searchParams.get("dry") === "1";
    try {
      return json(await runClassify(ctx, { dry }));
    } catch (e) {
      return json({ ok: false, crashed: true, error: String((e && e.stack) || e).slice(0, 1500) });
    }
  },
});
