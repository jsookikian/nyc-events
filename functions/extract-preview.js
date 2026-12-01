/* {
  "function-description": {
    "title": "Extract preview (no writes)",
    "description": "GET ?source=<slug>[&chunk=N] fetches a configured source, converts it to link-preserving text, runs ONE model call over one chunk, and returns the structured events plus timing and cost. Writes nothing.",
    "public": true,
    "exported": false
  }
} */

import { route, json, LlmError } from "../system/serverless";
import SOURCES from "./lib/sources.js";
import { fetchSourceText, chunkText, extractChunk } from "./lib/text-extract.js";

export default route({
  async GET(request, ctx) {
    const q = new URL(request.url).searchParams;
    const slug = q.get("source");
    const chunkIdx = Math.max(0, parseInt(q.get("chunk") || "0", 10) || 0);
    const size = Math.min(6000, Math.max(800, parseInt(q.get("size") || "0", 10) || 0)) || undefined;
    const src = SOURCES.find((s) => s.slug === slug);
    if (!src || !src.url) return json({ error: "unknown or non-text source", known: SOURCES.filter((s) => s.url).map((s) => s.slug) }, { status: 404 });
    const t0 = Date.now();
    try {
      const { text, bytes, isFeed } = await fetchSourceText(src);
      const chunks = chunkText(text, size);
      const fetchMs = Date.now() - t0;
      if (chunkIdx >= chunks.length) return json({ ok: true, note: "no such chunk", chunks: chunks.length });
      const out = await extractChunk(ctx, { chunk: chunks[chunkIdx], src });
      return json({
        ok: true, source: slug, isFeed, bytes, textChars: text.length, chunks: chunks.length, chunk: chunkIdx,
        chunkChars: chunks[chunkIdx].length, fetch_ms: fetchMs, total_ms: Date.now() - t0,
        llm_ms: out.ms, usage: out.usage, costUsd: out.costUsd, stopReason: out.stopReason, truncated: out.truncated,
        parsed: out.parsed, eventCount: out.events.length, events: out.events, raw: out.raw,
        textSample: chunks[chunkIdx].slice(0, 500),
      });
    } catch (e) {
      const off = e instanceof LlmError && e.status === 403;
      return json({ ok: false, error: off ? "LLM access is off for this space" : String((e && e.message) || e) });
    }
  },
});
