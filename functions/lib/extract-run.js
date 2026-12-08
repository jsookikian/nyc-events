// LLM text-extraction jobs. A daily 'extract-plan' job fetches a source, splits it into small chunks and
// queues one 'extract-chunk' job per chunk it has not processed before (content-hash dedupe). Each chunk job
// makes one model call, validates everything the model said, and writes through the shared write stage.
// The model's output is untrusted: dates, times, URLs and prices are all re-validated here, and the model
// never decides status, borough, series or categories.
import { createHash } from "node:crypto";
import SOURCES from "./sources.js";
import { fetchSourceText, chunkText, extractChunk, todayInTz } from "./text-extract.js";
import { validateRule, expandRule, ruleKey, describeRule, parseRecurrenceFallback } from "./recurrence.js";
import { parseStart, categoriesFor, statusFor, linkHost, seriesKey, isExternalLink, cleanImageUrl } from "./normalize.js";
import { boroughFor } from "./geo.js";
import { COLS, writeEvents } from "./write-events.js";
import { enqueue } from "./queue.js";

const BASE_CHUNK_CHARS = 1400; // small on purpose: one model call per job must stay well inside the 10 s budget
const MIN_CHARS = 500;
// A timed-out chunk is halved until it is this small: output length, not input, is what outruns the budget
// (five multi-week courses in ~700 chars came back as ~19 items), so even short chunks may need a split.
const SPLIT_MIN_CHARS = 300;
const HORIZON_DAYS = 90;
// Recurring series are expanded HORIZON_DAYS ahead at extraction time, and unchanged chunks are never re-extracted,
// so a chunk that produced a rule is re-queued after this many days to keep the window topped up.
const RULE_REFRESH_DAYS = 28;
const MAX_ROWS_PER_EVENT = 30;
const MAX_ROWS_PER_CHUNK = 120;

// Missing detection (see docs/extract-missing.md). Two completed plan runs at least this far apart must both have
// missed an event before it is hidden, so a manual re-run an hour after the daily one does not count as a second miss.
const MIN_PLAN_GAP_MS = 12 * 60 * 60 * 1000;
const TRACK_MARK = '"missingTrack":1'; // in the result of plan jobs that refreshed fetched_at (see refreshListed)

// Bump when extraction/validation rules change: it is mixed into every chunk hash, so unchanged pages are
// re-extracted once under the new rules instead of being skipped as "already seen".
const EXTRACT_VERSION = "v6";
const sha = (t) => createHash("sha256").update(EXTRACT_VERSION + "|" + t).digest("hex").slice(0, 32);

// The image URLs for the event links that appear in this chunk of text (links are marked as \u27e6url\u27e7).
function imagesFor(text, map) {
  const out = {};
  for (const m of String(text).matchAll(/\u27e6([^\u27e7\s]+)\u27e7/g)) if (map[m[1]]) out[m[1]] = map[m[1]];
  return out;
}

async function loadSource(ctx, id) {
  const rows = await ctx.db.query(`SELECT * FROM nycev_sources WHERE id = $1`, [id]);
  if (!rows.length) return null;
  const cfg = SOURCES.find((s) => s.slug === rows[0].slug) || {};
  return { ...rows[0], ...cfg, id: rows[0].id };
}

// ---- missing detection ---------------------------------------------------------------------------------
// An llm-text event counts as "seen" when its chunk is still on the page unchanged (the plan refreshes fetched_at
// for every event whose content_hash is among the current chunk hashes) or when a chunk job re-extracts it.
// An event whose fetched_at predates BOTH of the last two completed plan runs, with every chunk job of the latest
// run finished and none failed, has been absent from two consecutive runs and gets missing_since (the feed hides
// missing_since IS NOT NULL). Nothing is deleted and reviewed rows are never touched.
const isoOf = (v) => new Date(v).toISOString();

// Plan step 1: refresh events whose chunk is still on the page, and clear missing_since on them.
export async function refreshListed(ctx, srcId, hashes, planAt) {
  let n = 0;
  for (let i = 0; i < hashes.length; i += 40) {
    const part = hashes.slice(i, i + 40);
    const res = await ctx.db.query(
      `UPDATE nycev_events SET fetched_at = $2, missing_since = NULL
       WHERE source_id = $1 AND extraction_method = 'llm-text' AND reviewed = false
         AND content_hash IN (${part.map((_, k) => `$${k + 3}`).join(",")}) RETURNING id`,
      [srcId, planAt, ...part],
    );
    n += res.length;
  }
  return n;
}

// Plan step 2: judge the PREVIOUS runs (called before this run queues its own chunk jobs).
export async function markMissing(ctx, srcId, nowIso) {
  const plans = await ctx.db.query(
    `SELECT claimed_at, result FROM nycev_jobs WHERE kind = 'extract-plan' AND source_id = $1 AND status = 'done'
     ORDER BY claimed_at DESC LIMIT 2`,
    [srcId],
  );
  if (plans.length < 2) return { skipped: "fewer than two completed plan runs" };
  const [p1, p2] = plans;
  if (!String(p1.result || "").includes(TRACK_MARK) || !String(p2.result || "").includes(TRACK_MARK)) {
    return { skipped: "earlier plan runs predate missing tracking" };
  }
  const t1 = isoOf(p1.claimed_at);
  const t2 = isoOf(p2.claimed_at);
  if (new Date(t1).getTime() - new Date(t2).getTime() < MIN_PLAN_GAP_MS) return { skipped: "last two plan runs too close together" };
  const open = await ctx.db.query(
    `SELECT id FROM nycev_jobs WHERE kind = 'extract-chunk' AND source_id = $1
       AND (status IN ('queued','running') OR (status = 'failed' AND created_at >= $2)) LIMIT 1`,
    [srcId, t1],
  );
  if (open.length) return { skipped: "chunk jobs of the last plan run are unfinished or failed" };
  const res = await ctx.db.query(
    `UPDATE nycev_events SET missing_since = $2
     WHERE source_id = $1 AND extraction_method = 'llm-text' AND reviewed = false AND missing_since IS NULL
       AND starts_at >= $2 AND fetched_at < $3 RETURNING id`,
    [srcId, nowIso, t2],
  );
  return { marked: res.length };
}

// ---- plan ---------------------------------------------------------------------------------------------
export async function runExtractPlan(ctx, job) {
  const src = await loadSource(ctx, job.source_id);
  if (!src || src.enabled === false) return { ok: false, error: "source missing or disabled" };
  const now = new Date().toISOString();
  try {
    const { text, bytes, images } = await fetchSourceText(src);
    if (!text || text.length < 200) throw new Error(`page text too short (${(text || "").length} chars)`);
    // A retried plan uses smaller chunks.
    const size = Math.max(MIN_CHARS, Math.floor(BASE_CHUNK_CHARS / Math.max(1, job.attempts)));
    const chunks = chunkText(text, size);
    const seen = await ctx.db.query(`SELECT chunk_hash, has_rule, seen_at FROM nycev_chunks_seen WHERE source_id = $1`, [src.id]);
    const staleBefore = Date.now() - RULE_REFRESH_DAYS * 86400000;
    // Chunks that produced a recurrence rule count as unseen again once they are older than the refresh interval.
    const seenSet = new Set(seen.filter((r) => !(r.has_rule && new Date(r.seen_at).getTime() < staleBefore)).map((r) => r.chunk_hash));
    let refreshed = null;
    let missing;
    try {
      refreshed = await refreshListed(ctx, src.id, chunks.map(sha), now);
      missing = await markMissing(ctx, src.id, now);
    } catch (e) {
      refreshed = null; // tracking problems never fail the plan; without the marker this run is not used for judging
      missing = { error: String((e && e.message) || e).slice(0, 120) };
    }
    let queued = 0;
    for (const c of chunks) {
      const h = sha(c);
      if (seenSet.has(h)) continue;
      await enqueue(ctx, "extract-chunk", src.id, new Date(), JSON.stringify({ text: c, hash: h, images: imagesFor(c, images || {}) }), false);
      queued++;
    }
    await ctx.db.query(
      `UPDATE nycev_sources SET last_fetched_at = $2, last_success_at = $2, stale = false, last_error = NULL WHERE id = $1`,
      [src.id, now],
    );
    return { ok: true, ...(refreshed == null ? {} : { missingTrack: 1 }), refreshed, missing, chunks: chunks.length, queued, alreadySeen: chunks.length - queued, textChars: text.length, bytes };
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

// "Through Dec 20" for a continuous run that the model collapsed into one row; null unless it is a valid later date.
function throughNote(x, startLocalDate) {
  if (typeof x !== "string" || !DATE_RE.test(x) || x <= startLocalDate) return null;
  const d = new Date(x + "T12:00:00Z");
  if (isNaN(d.getTime())) return null;
  return "Through " + d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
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
  // Halves of a split chunk keep the original chunk's hash on their events, so the plan still sees them as listed.
  const rootHash = payload.parent || hash;
  if (!text || !hash) return { ok: false, error: "empty chunk payload" };
  const src = await loadSource(ctx, job.source_id);
  if (!src) return { ok: false, error: "source missing" };

  // Adaptive retry: a chunk that already failed once (typically a model call that outran the time budget)
  // is split in half and the halves are queued as new jobs, instead of retrying the same size.
  // Only when the previous attempt timed out (reaped); other failures retry at the same size.
  if (job.attempts > 1 && /timed out/i.test(job.last_error || "") && text.length > SPLIT_MIN_CHARS) {
    const lines = text.split("\n");
    let acc = 0;
    let cut = 0;
    for (; cut < lines.length - 1 && acc < text.length / 2; cut++) acc += lines[cut].length + 1;
    const halves = [lines.slice(0, cut).join("\n"), lines.slice(cut).join("\n")].filter((h) => h.trim().length > 40);
    if (halves.length === 2) {
      for (const h of halves) await enqueue(ctx, "extract-chunk", src.id, new Date(), JSON.stringify({ text: h, hash: sha(h), parent: rootHash, images: imagesFor(h, payload.images || {}) }), false);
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
  const recBases = new Set(); // dated rows that produced rule-expanded occurrences in this chunk
  let chunkHasRule = false;
  const dropped = { badTitle: 0, badDate: 0, past: 0, far: 0, dupe: 0 };

  for (const e of out.events) {
    const title = str(e.title, 300);
    if (!title) { dropped.badTitle++; continue; }
    if (typeof e.date !== "string" || !DATE_RE.test(e.date)) { dropped.badDate++; continue; }
    const time = typeof e.time === "string" && TIME_RE.test(e.time) ? e.time : null;
    const start = parseStart(time ? `${e.date}T${time}` : e.date, tz);
    if (!start) { dropped.badDate++; continue; }
    // A continuous run keeps its real start date and an end date, so it stays listed until it ends (the start may be past).
    const throughLocal = typeof e.through === "string" && DATE_RE.test(e.through) && e.through > start.localDate ? e.through : null;
    const endsAt = throughLocal ? (parseStart(throughLocal + "T23:59", tz) || {}).startsAt || null : null;
    const stillRunning = !!endsAt && endsAt.getTime() >= Date.now();

    // Recurrence: validated rules (the model's, else a deterministic parse of its wording). Runs never recur.
    let rules = [];
    if (!throughLocal) {
      const rawRules = Array.isArray(e.rule) ? e.rule : e.rule ? [e.rule] : [];
      rules = rawRules.slice(0, 4).map(validateRule).filter(Boolean);
      if (!rules.length && e.recurrence_text) rules = parseRecurrenceFallback(e.recurrence_text);
      // Phase of "every N weeks" is only knowable from the event's own dated row.
      rules = rules.map((r) => {
        if (r.kind !== "weekly" || !(r.every > 1) || r.anchor) return r;
        const wd = new Date(e.date + "T12:00:00Z").getUTCDay();
        return wd === r.weekday ? validateRule({ ...r, anchor: e.date }) || r : r;
      });
    }
    const hasRules = rules.length > 0;
    if (!hasRules) {
      if (start.startsAt.getTime() < Date.now() - 86400000 && !stillRunning) { dropped.past++; continue; }
      if (start.startsAt.getTime() > horizon) { dropped.far++; continue; }
    }

    const evUrl = cleanUrl(e.url);
    const url = evUrl || src.url;
    const image = evUrl ? cleanImageUrl((payload.images || {})[evUrl], src.allowed_image_hosts || []) : null;
    // The source's default venue/address only applies when the event is plausibly AT that venue. If the model names a
    // different venue (e.g. an off-site event listed on the page), never borrow the source's address: that put a
    // Manhattan event in Brooklyn. Look the named place up instead, and trust it only at high confidence.
    const hint = src.venue_hint || null;
    const modelVenue = str(e.venue, 200);
    const norm = (x) => String(x || "").toLowerCase().replace(/[^a-z0-9]+/g, "");
    const atHint = !!hint && (!modelVenue || norm(modelVenue).includes(norm(hint.name)) || norm(hint.name).includes(norm(modelVenue)));
    const venue = modelVenue || (hint && hint.name) || null;
    const ownAddress = str(e.address, 300);
    const address = ownAddress || (atHint && hint ? hint.address : null);
    const price = priceFrom(e.free, e.price_text);
    // A source whose whole point is one price class (e.g. a free-things listing) supplies the default tier
    // only when the page states nothing; a stated price still wins.
    if (price.tier === "unlisted" && src.default_price_tier) price.tier = src.default_price_tier;
    const lookup = address || (modelVenue ? `${modelVenue}, New York, NY` : null);
    const geo = await boroughFor(ctx, lookup, geoBudget);
    if (!address && geo.confidence != null && geo.confidence < 0.7) { geo.borough = null; geo.lat = null; geo.lng = null; } // a name-only match must be a strong one
    if (geo.confidence != null && geo.confidence < 0.6) { geo.lat = null; geo.lng = null; } // never pin a weak match on the map
    const host = linkHost(url);
    const baseKey = `${url}#${seriesKey(title)}`;
    const external = isExternalLink(host, allowed);

    const push = (key, st, summary, method, ends) => {
      key = key.slice(0, 500);
      const dedupe = key + "|" + st.startsAt.toISOString();
      if (cats.has(dedupe)) { dropped.dupe++; return false; }
      rows.push([
        src.id, key, st.startsAt.toISOString(), st.localDate, st.localTime, st.allDay, title,
        summary, venue, address, geo.borough, geo.confidence,
        price.tier, price.min, price.max, url, host, external,
        statusFor({ startsAt: st.startsAt, url }), method, rootHash, runStart, seriesKey(title), image,
        ends, geo.lat ?? null, geo.lng ?? null,
      ]);
      cats.set(dedupe, categoriesFor(title, src.default_categories));
      return true;
    };

    const expandedDates = new Set();
    if (hasRules) {
      chunkHasRule = true;
      recBases.add(baseKey);
      const from = todayInTz(tz);
      const to = new Date(Date.parse(from + "T12:00:00Z") + HORIZON_DAYS * 86400000).toISOString().slice(0, 10);
      let made = 0;
      for (const rule of rules) {
        for (const occ of expandRule(rule, from, to, tz)) {
          if (made >= MAX_ROWS_PER_EVENT || rows.length >= MAX_ROWS_PER_CHUNK) break;
          const st = parseStart(occ.localTime ? `${occ.localDate}T${occ.localTime}` : occ.localDate, tz);
          if (!st) continue;
          if (st.startsAt.getTime() < Date.now() - 86400000) { dropped.past++; continue; }
          if (st.startsAt.getTime() > horizon) { dropped.far++; continue; }
          expandedDates.add(occ.localDate);
          if (push(`${baseKey}#rec:${ruleKey(rule)}`, st, describeRule(rule) || str(e.recurrence_text, 160), "llm-rule", null)) made++;
        }
      }
    }
    // The model's own dated row is the same occurrence when it lands on an expanded date; otherwise keep it (a one-off).
    if (expandedDates.has(start.localDate)) continue;
    if (hasRules) {
      if (start.startsAt.getTime() < Date.now() - 86400000) { dropped.past++; continue; }
      if (start.startsAt.getTime() > horizon) { dropped.far++; continue; }
    }
    push(baseKey, start, throughNote(e.through, start.localDate) || str(e.recurrence_text, 160), "llm-text", stillRunning ? endsAt.toISOString() : null);
  }

  if (rows.length) await writeEvents(ctx, src, rows, cats, runStart);
  // Replace stale generated rows (a changed rule or time yields a new key/starts_at, so the old rows would linger):
  // hide future llm-rule rows of this series that this extraction no longer produced. Reviewed rows are never touched.
  // A prefix compare, not LIKE: the database caps LIKE patterns at 50 bytes and these keys start with a full URL.
  // Keys are cut to 500 chars in push(), so the prefix is cut the same way.
  for (const base of recBases) {
    const prefix = (base + "#rec:").slice(0, 500);
    await ctx.db.query(
      `UPDATE nycev_events SET missing_since = $2
       WHERE source_id = $1 AND extraction_method = 'llm-rule' AND substr(source_event_key, 1, $4) = $3
         AND starts_at >= $2 AND fetched_at < $2 AND missing_since IS NULL AND reviewed = false`,
      [src.id, runStart, prefix, prefix.length],
    );
  }
  await ctx.db.query(
    `INSERT INTO nycev_chunks_seen (source_id, chunk_hash, seen_at, has_rule) VALUES ($1, $2, $3, $4)
     ON CONFLICT (source_id, chunk_hash) DO UPDATE SET seen_at = excluded.seen_at, has_rule = excluded.has_rule`,
    [src.id, hash, runStart, chunkHasRule],
  );
  await ctx.db.query(`UPDATE nycev_sources SET last_success_at = $2, stale = false, last_error = NULL WHERE id = $1`, [src.id, runStart]);
  return { ok: true, extracted: out.events.length, written: rows.length, dropped, llm_ms: out.ms, costUsd: out.costUsd };
}
