// LLM text-extraction jobs. A daily 'extract-plan' job fetches a source, splits it into small chunks and
// queues one 'extract-chunk' job per chunk it has not processed before (content-hash dedupe). Each chunk job
// makes one model call, validates everything the model said, and writes through the shared write stage.
// The model's output is untrusted: dates, times, URLs and prices are all re-validated here, and the model
// never decides status, borough, series or categories.
import { createHash } from "node:crypto";
import SOURCES from "./sources.js";
import { fetchSourceText, chunkText, extractChunk } from "./text-extract.js";
import { parseStart, categoriesFor, statusFor, linkHost, seriesKey, isExternalLink } from "./normalize.js";
import { boroughFor } from "./geo.js";
import { COLS, writeEvents } from "./write-events.js";
import { enqueue } from "./queue.js";

const BASE_CHUNK_CHARS = 1400; // small on purpose: one model call per job must stay well inside the 10 s budget
const MIN_CHARS = 500;
const HORIZON_DAYS = 90;

const sha = (t) => createHash("sha256").update(t).digest("hex").slice(0, 32);

async function loadSource(ctx, id) {
  const rows = await ctx.db.query(`SELECT * FROM nycev_sources WHERE id = $1`, [id]);
  if (!rows.length) return null;
  const cfg = SOURCES.find((s) => s.slug === rows[0].slug) || {};
  return { ...rows[0], ...cfg, id: rows[0].id };
}

// ---- plan ---------------------------------------------------------------------------------------------
export async function runExtractPlan(ctx, job) {
  const src = await loadSource(ctx, job.source_id);
  if (!src || src.enabled === false) return { ok: false, error: "source missing or disabled" };
  const now = new Date().toISOString();
  try {
    const { text, bytes } = await fetchSourceText(src);
    if (!text || text.length < 200) throw new Error(`page text too short (${(text || "").length} chars)`);
    // A retried plan uses smaller chunks.
    const size = Math.max(MIN_CHARS, Math.floor(BASE_CHUNK_CHARS / Math.max(1, job.attempts)));
    const chunks = chunkText(text, size);
    const seen = await ctx.db.query(`SELECT chunk_hash FROM nycev_chunks_seen WHERE source_id = $1`, [src.id]);
    const seenSet = new Set(seen.map((r) => r.chunk_hash));
    let queued = 0;
    for (const c of chunks) {
      const h = sha(c);
      if (seenSet.has(h)) continue;
      await enqueue(ctx, "extract-chunk", src.id, new Date(), JSON.stringify({ text: c, hash: h }), false);
      queued++;
    }
    await ctx.db.query(
      `UPDATE nycev_sources SET last_fetched_at = $2, last_success_at = $2, stale = false, last_error = NULL WHERE id = $1`,
      [src.id, now],
    );
    return { ok: true, chunks: chunks.length, queued, alreadySeen: chunks.length - queued, textChars: text.length, bytes };
  } catch (e) {
    const msg = String((e && e.message) || e).slice(0, 300);
    await ctx.db.query(`UPDATE nycev_sources SET last_fetched_at = $2, stale = true, last_error = $3 WHERE id = $1`, [src.id, now, msg]);
    return { ok: false, error: msg };
  }
}

// ---- chunk --------------------------------------------------------------------------------------------
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

function priceFrom(free, priceText) {
  const t = String(priceText || "");
  const nums = [...t.matchAll(/\$\s*(\d+(?:\.\d{1,2})?)/g)].map((m) => Number(m[1]));
  const min = nums.length ? Math.min(...nums) : null;
  const max = nums.length ? Math.max(...nums) : null;
  if (/donation|pay what|sliding scale|suggested/i.test(t)) return { tier: "donation", min, max };
  if (nums.length) return max === 0 ? { tier: "free", min, max } : { tier: "paid", min, max };
  if (free === true || /\bfree\b/i.test(t)) return { tier: /rsvp|register|ticket/i.test(t) ? "free_rsvp" : "free", min: null, max: null };
  if (free === false) return { tier: "paid", min: null, max: null };
  return { tier: "unlisted", min: null, max: null };
}

function cleanUrl(u) {
  if (typeof u !== "string") return null;
  try {
    const x = new URL(u);
    return x.protocol === "http:" || x.protocol === "https:" ? x.toString().slice(0, 1000) : null;
  } catch (_) {
    return null;
  }
}

const str = (v, n) => (typeof v === "string" && v.trim() ? v.trim().slice(0, n) : null);

export async function runExtractChunkJob(ctx, job) {
  let payload;
  try {
    payload = JSON.parse(job.payload || "{}");
  } catch (_) {
    return { ok: false, error: "bad job payload" };
  }
  const { text, hash } = payload;
  if (!text || !hash) return { ok: false, error: "empty chunk payload" };
  const src = await loadSource(ctx, job.source_id);
  if (!src) return { ok: false, error: "source missing" };

  // Adaptive retry: a chunk that already failed once (typically a model call that outran the time budget)
  // is split in half and the halves are queued as new jobs, instead of retrying the same size.
  // Only when the previous attempt timed out (reaped); other failures retry at the same size.
  if (job.attempts > 1 && /timed out/i.test(job.last_error || "") && text.length > MIN_CHARS * 2) {
    const lines = text.split("\n");
    let acc = 0;
    let cut = 0;
    for (; cut < lines.length - 1 && acc < text.length / 2; cut++) acc += lines[cut].length + 1;
    const halves = [lines.slice(0, cut).join("\n"), lines.slice(cut).join("\n")].filter((h) => h.trim().length > 40);
    if (halves.length === 2) {
      for (const h of halves) await enqueue(ctx, "extract-chunk", src.id, new Date(), JSON.stringify({ text: h, hash: sha(h) }), false);
      return { ok: true, split: true, parts: halves.length };
    }
  }

  const out = await extractChunk(ctx, { chunk: text, src });
  if (!out.parsed) return { ok: false, error: "model reply was not valid JSON", raw: out.raw };
  if (out.truncated) return { ok: false, error: "model reply was truncated" };

  const tz = src.default_tz || "America/New_York";
  const runStart = new Date().toISOString();
  const horizon = Date.now() + HORIZON_DAYS * 86400000;
  const ownHost = linkHost(src.url);
  let allowed = [];
  try { allowed = JSON.parse(src.allowed_link_hosts || "[]"); } catch (_) {}
  if (ownHost) allowed.push(ownHost);
  const geoBudget = { lookups: 4 };
  const rows = [];
  const cats = new Map();
  const dropped = { badTitle: 0, badDate: 0, past: 0, far: 0, dupe: 0 };

  for (const e of out.events) {
    const title = str(e.title, 300);
    if (!title) { dropped.badTitle++; continue; }
    if (typeof e.date !== "string" || !DATE_RE.test(e.date)) { dropped.badDate++; continue; }
    const time = typeof e.time === "string" && TIME_RE.test(e.time) ? e.time : null;
    const start = parseStart(time ? `${e.date}T${time}` : e.date, tz);
    if (!start) { dropped.badDate++; continue; }
    if (start.startsAt.getTime() < Date.now() - 86400000) { dropped.past++; continue; }
    if (start.startsAt.getTime() > horizon) { dropped.far++; continue; }

    const url = cleanUrl(e.url) || src.url;
    const venue = str(e.venue, 200) || (src.venue_hint && src.venue_hint.name) || null;
    const address = str(e.address, 300) || (src.venue_hint && src.venue_hint.address) || null;
    const price = priceFrom(e.free, e.price_text);
    const geo = await boroughFor(ctx, address, geoBudget);
    const host = linkHost(url);
    const key = `${url}#${seriesKey(title)}`.slice(0, 500);
    const dedupe = key + "|" + start.startsAt.toISOString();
    if (cats.has(dedupe)) { dropped.dupe++; continue; }
    rows.push([
      src.id, key, start.startsAt.toISOString(), start.localDate, start.localTime, start.allDay, title,
      str(e.recurrence_text, 160), venue, address, geo.borough, geo.confidence,
      price.tier, price.min, price.max, url, host, isExternalLink(host, allowed),
      statusFor({ startsAt: start.startsAt, url }), "llm-text", hash, runStart, seriesKey(title),
    ]);
    cats.set(dedupe, categoriesFor(title, src.default_categories));
  }

  if (rows.length) await writeEvents(ctx, src, rows, cats, runStart);
  await ctx.db.query(
    `INSERT INTO nycev_chunks_seen (source_id, chunk_hash, seen_at) VALUES ($1, $2, $3) ON CONFLICT (source_id, chunk_hash) DO NOTHING`,
    [src.id, hash, runStart],
  );
  await ctx.db.query(`UPDATE nycev_sources SET last_success_at = $2, stale = false, last_error = NULL WHERE id = $1`, [src.id, runStart]);
  return { ok: true, extracted: out.events.length, written: rows.length, dropped, llm_ms: out.ms, costUsd: out.costUsd };
}
