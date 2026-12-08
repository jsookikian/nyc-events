import { createHash } from "node:crypto";
// Handlers return plain objects; the route files / tick decide how to wrap them.
const json = (body) => body;
import { extractJsonLdEvents, eventsPayload } from "./jsonld.js";
import { fetchTribeEvents, mapTribeEvent } from "./tribe.js";
import { fetchSquarespaceEvents } from "./squarespace.js";
import { detailUrls, crawlDetails } from "./detail-crawl.js";
import {
  parseStart, priceFromOffers, addressOf, categoriesFor, statusFor, describe, linkHost, seriesKey, isExternalLink, imageFromJsonLd, cleanImageUrl,
} from "./normalize.js";
import SOURCE_CONFIG from "./sources.js";

// Bump when extraction/normalization rules change so unchanged pages are reprocessed.
const EXTRACTOR_VERSION = "v5"; // v5: multi-day runs get ends_at
import { boroughFor, LOW_CONFIDENCE } from "./geo.js";
import { COLS, writeEvents } from "./write-events.js";

const UA = "nyc-events-personal-aggregator/0.1 (personal project; link-back only)";
const HORIZON_DAYS = 90;


function eventKey(e) {
  return String(e.url || e["@id"] || e.name).slice(0, 500);
}

export async function runIngest(ctx, { slug, dry = false, force = false }) {
    if (!slug) return json({ error: "pass ?source=<slug>" }, { status: 400 });

    const t0 = Date.now();
    const timings = {};
    const runStart = new Date().toISOString();

    const srcRows = await ctx.db.query(`SELECT * FROM nycev_sources WHERE slug = $1 AND enabled = true`, [slug]);
    const src = srcRows[0];
    if (!src) return json({ error: `no enabled source '${slug}'` }, { status: 404 });

    // Source config lives in the repo (functions/lib/sources.js) and is synced to the row on every run.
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
    const imageHosts = (cfg && cfg.allowed_image_hosts) || [];

    const fail = async (msg, extra = {}) => {
      await ctx.db.query(
        `UPDATE nycev_sources SET last_fetched_at = $2, last_error = $3, stale = true WHERE id = $1`,
        [src.id, runStart, msg],
      );
      return json({ ok: false, error: msg, ...extra }, { status: 200 });
    };

    // 1. fetch + 2. extract. 'tribe-api' sources page through The Events Calendar REST API and map each event to the
    // JSON-LD shape; 'jsonld' sources read the Event blocks from one HTML page. Everything after this is shared.
    let raw;
    let crawl = null; // detail-jsonld only: { fetched, failed, complete }
    try {
      if (src.extractor === "tribe-api") {
        const day = (ms) => new Intl.DateTimeFormat("en-CA", { timeZone: src.default_tz || "America/New_York" }).format(new Date(ms));
        const fetchJson = async (u) => {
          const res = await fetch(u, { headers: { "User-Agent": UA, Accept: "application/json" } });
          if (!res.ok) throw new Error(`fetch ${res.status}`);
          return res.json();
        };
        const list = await fetchTribeEvents(fetchJson, src.url, day(Date.now()), day(Date.now() + HORIZON_DAYS * 86400000));
        raw = list.map((e) => mapTribeEvent(e, cfg && cfg.default_location)).filter(Boolean);
      } else if (src.extractor === "detail-jsonld") {
        const res = await fetch(src.url, { headers: { "User-Agent": UA } });
        if (!res.ok) return fail(`fetch ${res.status}`);
        const urls = detailUrls(await res.text(), src.url, (cfg && cfg.detail_path) || "/event", (cfg && cfg.max_pages) || 300);
        const out = await crawlDetails(async (u) => {
          const r = await fetch(u, { headers: { "User-Agent": UA } });
          if (!r.ok) throw new Error(`fetch ${r.status}`);
          return r.text();
        }, urls, { concurrency: 12, deadlineMs: 5000 });
        crawl = { urls: urls.length, fetched: out.fetched, failed: out.failed, complete: out.complete };
        // Too many failed pages looks like a block or an outage: don't write a partial picture.
        if (out.failed > Math.max(5, out.fetched * 0.2)) return fail(`crawl: ${out.failed} of ${out.fetched} pages failed`, crawl);
        raw = out.events;
      } else if (src.extractor === "squarespace-events") {
        raw = await fetchSquarespaceEvents(async (u) => {
          const res = await fetch(u, { headers: { "User-Agent": UA, Accept: "application/json" } });
          if (!res.ok) throw new Error(`fetch ${res.status}`);
          return res.json();
        }, src.url);
      } else {
        const res = await fetch(src.url, { headers: { "User-Agent": UA } });
        if (!res.ok) return fail(`fetch ${res.status}`);
        raw = extractJsonLdEvents(await res.text());
      }
    } catch (e) {
      return fail(`fetch failed: ${String(e && e.message ? e.message : e)}`);
    }
    timings.fetch_ms = Date.now() - t0;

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
      // A run over several days (endDate on a later local day) is stored as one row with ends_at = 23:59 local on
      // its last day, like the model path does, so it stays listed while it runs even if it started weeks ago.
      let endsAt = null;
      if (e.endDate) {
        const end = parseStart(e.endDate, src.default_tz);
        if (end && end.localDate > start.localDate) endsAt = (parseStart(end.localDate + "T23:59", src.default_tz) || {}).startsAt || null;
      }
      if ((endsAt ? endsAt.getTime() : start.startsAt.getTime() + 86400000) < Date.now()) { skippedPast++; continue; }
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
        price.tier, price.min, price.max, url, host, external, status, src.extractor || "jsonld", hash, runStart,
        seriesKey(e.name),
        cleanImageUrl(imageFromJsonLd(e.image), imageHosts),
        endsAt ? endsAt.toISOString() : null, lowGeo ? null : geo.lat, lowGeo ? null : geo.lng, // ends_at, lat, lng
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

    const { written } = await writeEvents(ctx, src, rows, cats, runStart);

    // 7. mark upcoming events this source no longer lists (hidden after consecutive misses; never deleted).
    // An unfinished crawl did not see every page, so it marks nothing.
    const missing = crawl && !crawl.complete ? [] : await ctx.db.query(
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
    return json({ ok: true, parsed: raw.length, written, pending, skippedBadDate, skippedPast, skippedFar, markedMissing: missing.length, crawl, timings });
}
