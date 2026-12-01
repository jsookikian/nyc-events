/* {
  "function-description": {
    "title": "Ingest a source",
    "description": "GET ?source=<slug>[&dry=1] fetches one source, extracts events (JSON-LD rung), validates against the last run, normalizes, and upserts. Idempotent. A failed or suspicious run never replaces the last good data.",
    "public": true,
    "exported": false
  }
} */

import { createHash } from "node:crypto";
import { route, json } from "../system/serverless";
import { extractJsonLdEvents, eventsPayload } from "./lib/jsonld.js";
import {
  parseStart, priceFromOffers, addressOf, categoriesFor, statusFor, describe, linkHost, seriesKey, isExternalLink,
} from "./lib/normalize.js";
import SOURCE_CONFIG from "./lib/sources.js";

// Bump when extraction/normalization rules change so unchanged pages are reprocessed.
const EXTRACTOR_VERSION = "v3";
import { boroughFor, LOW_CONFIDENCE } from "./lib/geo.js";

const UA = "nyc-events-personal-aggregator/0.1 (personal project; link-back only)";
const HORIZON_DAYS = 90;
const CHUNK = 10;
const COLS = [
  "source_id", "source_event_key", "starts_at", "local_date", "local_time", "all_day", "title", "summary",
  "venue_name", "address", "borough", "borough_confidence", "price_tier", "price_min", "price_max",
  "url", "link_host", "link_external", "status", "extraction_method", "content_hash", "fetched_at", "series_key",
];

function eventKey(e) {
  return String(e.url || e["@id"] || e.name).slice(0, 500);
}

export default route({
  async GET(request, ctx) {
    try {
      return await run(request, ctx);
    } catch (e) {
      // Surface the real error as JSON instead of the platform's generic 500 page.
      return json({ ok: false, crashed: true, error: String((e && e.stack) || e).slice(0, 1500) }, { status: 200 });
    }
  },
});

async function run(request, ctx) {
    const q = new URL(request.url).searchParams;
    const slug = q.get("source");
    const dry = q.get("dry") === "1";
    const force = q.get("force") === "1";
    if (!slug) return json({ error: "pass ?source=<slug>" }, { status: 400 });

    const t0 = Date.now();
    const timings = {};
    const runStart = new Date().toISOString();

    const srcRows = await ctx.db.query(`SELECT * FROM nycev_sources WHERE slug = $1 AND enabled = true`, [slug]);
    const src = srcRows[0];
    if (!src) return json({ error: `no enabled source '${slug}'` }, { status: 404 });

    // Source config lives in the repo (functions/lib/sources.json) and is synced to the row on every run.
    const cfg = SOURCE_CONFIG.find((s) => s.slug === slug);
    if (cfg) {
      src.default_categories = cfg.default_categories ?? src.default_categories;
      src.allowed_link_hosts = JSON.stringify(cfg.allowed_link_hosts || []);
      await ctx.db.query(`UPDATE nycev_sources SET default_categories = $2, allowed_link_hosts = $3 WHERE id = $1`, [
        src.id, src.default_categories ?? null, src.allowed_link_hosts,
      ]);
    }
    let allowedHosts = [];
    try { allowedHosts = JSON.parse(src.allowed_link_hosts || "[]"); } catch (_) {}
    const ownHost = linkHost(src.url);
    if (ownHost) allowedHosts.push(ownHost);

    const fail = async (msg, extra = {}) => {
      await ctx.db.query(
        `UPDATE nycev_sources SET last_fetched_at = $2, last_error = $3, stale = true WHERE id = $1`,
        [src.id, runStart, msg],
      );
      return json({ ok: false, error: msg, ...extra }, { status: 200 });
    };

    // 1. fetch
    let html;
    try {
      const res = await fetch(src.url, { headers: { "User-Agent": UA } });
      if (!res.ok) return fail(`fetch ${res.status}`);
      html = await res.text();
    } catch (e) {
      return fail(`fetch failed: ${String(e && e.message ? e.message : e)}`);
    }
    timings.fetch_ms = Date.now() - t0;

    // 2. extract (rung 2: JSON-LD)
    const raw = extractJsonLdEvents(html);
    const hash = createHash("sha256").update(EXTRACTOR_VERSION + eventsPayload(raw)).digest("hex");

    // 3. validate against the last good run: zero rows, or a >50% drop, is suspicious and never replaces data
    const last = src.last_row_count;
    if (raw.length === 0 || (last && raw.length < last * 0.5)) {
      return fail(`validation: got ${raw.length} events, last good run had ${last ?? "none"}`, { rows: raw.length });
    }
    if (hash === src.last_content_hash && !dry && !force) {
      await ctx.db.query(
        `UPDATE nycev_sources SET last_fetched_at = $2, last_success_at = $2, stale = false, last_error = NULL WHERE id = $1`,
        [src.id, runStart],
      );
      return json({ ok: true, unchanged: true, rows: raw.length, timings: { ...timings, total_ms: Date.now() - t0 } });
    }

    // 4. normalize
    const horizon = Date.now() + HORIZON_DAYS * 86400000;
    const geoBudget = { lookups: 5 };
    const rows = [];
    const cats = new Map();
    let skippedBadDate = 0;
    let skippedPast = 0;
    let skippedFar = 0;
    for (const e of raw) {
      const start = parseStart(e.startDate, src.default_tz);
      if (!start) { skippedBadDate++; continue; }
      if (start.startsAt.getTime() < Date.now() - 86400000) { skippedPast++; continue; }
      if (start.startsAt.getTime() > horizon) { skippedFar++; continue; }
      const price = priceFromOffers(e.offers);
      const addr = addressOf(e.location);
      const geo = await boroughFor(ctx, addr, geoBudget);
      const lowGeo = geo.borough == null || (geo.confidence != null && geo.confidence < LOW_CONFIDENCE);
      const url = e.url || (e.offers && (Array.isArray(e.offers) ? e.offers[0] : e.offers).url) || src.url;
      const key = eventKey(e) + "";
      const venue = (e.location && e.location.name) || null;
      const { summary, kind } = describe(String(e.name), e.description, venue);
      const host = linkHost(url);
      const external = isExternalLink(host, allowedHosts);
      const status = statusFor({ startsAt: start.startsAt, url });
      const row = [
        src.id, key, start.startsAt.toISOString(), start.localDate, start.localTime, start.allDay,
        String(e.name).slice(0, 300), summary, venue, addr, geo.borough, geo.confidence,
        price.tier, price.min, price.max, url, host, external, status, "jsonld", hash, runStart,
        seriesKey(e.name),
      ];
      const dedupeKey = key + "|" + row[2];
      if (cats.has(dedupeKey)) continue; // same event listed twice in one page
      rows.push(row);
      // Classify on the title and the class-type phrase only; never on the venue boilerplate.
      cats.set(dedupeKey, categoriesFor(`${e.name} ${kind}`, src.default_categories));
    }
    timings.normalize_ms = Date.now() - t0 - timings.fetch_ms;

    if (dry) {
      return json({ ok: true, dry: true, parsed: raw.length, wouldWrite: rows.length, skippedBadDate, skippedPast, skippedFar, sample: rows.slice(0, 3) });
    }

    // 5. upsert. Human-reviewed rows are never overwritten by a re-scrape.
    const update = COLS.filter((c) => !["source_id", "source_event_key", "starts_at"].includes(c))
      .map((c) => `${c} = excluded.${c}`).join(", ");
    let written = 0;
    const idRows = [];
    for (let i = 0; i < rows.length; i += CHUNK) {
      const chunk = rows.slice(i, i + CHUNK);
      const values = chunk
        .map((_, r) => "(" + COLS.map((_, c) => `$${r * COLS.length + c + 1}`).join(",") + ")")
        .join(",");
      const back = await ctx.db.query(
        `INSERT INTO nycev_events (${COLS.join(",")}) VALUES ${values}
         ON CONFLICT (source_id, source_event_key, starts_at) DO UPDATE SET ${update}, missing_since = NULL
         WHERE nycev_events.reviewed = false
         RETURNING id, source_event_key, starts_at, class_version`,
        chunk.flat(),
      );
      idRows.push(...back);
      written += chunk.length;
    }
    // Reviewed rows are not overwritten above, but they still count as seen this run.
    if (rows.length) {
      await ctx.db.query(
        `UPDATE nycev_events SET fetched_at = $2, missing_since = NULL WHERE source_id = $1 AND reviewed = true
           AND source_event_key IN (${rows.map((_, i) => `$${i + 3}`).join(",")})`,
        [src.id, runStart, ...rows.map((r) => r[1])],
      );
    }

    // 6. categories (join table), idempotent; only rows the upsert actually wrote (never reviewed rows)
    // Rule-based categories are only a first pass: events the LLM classifier has already handled
    // (class_version set) keep their categories untouched.
    const ruleRows = idRows.filter((r) => !r.class_version);
    const joins = [];
    for (const r of ruleRows) {
      const k = r.source_event_key + "|" + new Date(r.starts_at).toISOString();
      for (const slugC of cats.get(k) || []) joins.push([r.id, slugC]);
    }
    // Replace (not append to) the categories of every rule-classified event, so a fixed rule drops stale tags.
    for (let i = 0; i < ruleRows.length; i += 40) {
      const ids = ruleRows.slice(i, i + 40).map((r) => r.id);
      await ctx.db.query(
        `DELETE FROM nycev_event_categories WHERE event_id IN (${ids.map((_, k) => `$${k + 1}`).join(",")})`,
        ids,
      );
    }
    for (let i = 0; i < joins.length; i += 40) {
      const chunk = joins.slice(i, i + 40);
      await ctx.db.query(
        `INSERT INTO nycev_event_categories (event_id, category_slug) VALUES ${chunk.map((_, r) => `($${r * 2 + 1},$${r * 2 + 2})`).join(",")}
         ON CONFLICT (event_id, category_slug) DO NOTHING`,
        chunk.flat(),
      );
    }

    // 6b. series: one row per (source, normalized title); events link to it. Grouping is a UI concern,
    // the data stays one row per occurrence so date-range filters remain exact.
    const seriesTitles = new Map();
    for (const r of rows) seriesTitles.set(r[COLS.indexOf("series_key")], r[COLS.indexOf("title")]);
    const seriesList = [...seriesTitles.entries()];
    for (let i = 0; i < seriesList.length; i += 40) {
      const chunk = seriesList.slice(i, i + 40);
      await ctx.db.query(
        `INSERT INTO nycev_series (source_id, series_key, title) VALUES ${chunk.map((_, r) => `($1,$${r * 2 + 2},$${r * 2 + 3})`).join(",")}
         ON CONFLICT (source_id, series_key) DO NOTHING`,
        [src.id, ...chunk.flat()],
      );
    }
    await ctx.db.query(
      `UPDATE nycev_events SET series_id = (SELECT s.id FROM nycev_series s WHERE s.source_id = nycev_events.source_id AND s.series_key = nycev_events.series_key)
       WHERE source_id = $1 AND series_key IS NOT NULL AND series_id IS NULL`,
      [src.id],
    );

    // 7. mark upcoming events this source no longer lists (hidden after consecutive misses; never deleted)
    const missing = await ctx.db.query(
      `UPDATE nycev_events SET missing_since = $2 WHERE source_id = $1 AND starts_at >= $2 AND fetched_at < $2 AND missing_since IS NULL RETURNING id`,
      [src.id, runStart],
    );

    await ctx.db.query(
      `UPDATE nycev_sources SET last_fetched_at = $2, last_success_at = $2, last_row_count = $3,
         last_content_hash = $4, stale = false, last_error = NULL WHERE id = $1`,
      [src.id, runStart, raw.length, hash],
    );
    timings.total_ms = Date.now() - t0;
    const pending = rows.filter((r) => r[COLS.indexOf("status")] === "pending").length;
    ctx.log.info("ingest", { slug, parsed: raw.length, written, pending, markedMissing: missing.length, ...timings });
    return json({ ok: true, parsed: raw.length, written, pending, skippedBadDate, skippedPast, skippedFar, markedMissing: missing.length, timings });
}
