/* {
  "function-description": {
    "title": "Feed data (read-only)",
    "description": "Published, still-listed events in a date range (one row per date) with series, categories, category counts and source freshness. The same event listed twice (across or within sources) is shown once. Read-only; all request input is validated and bound as SQL parameters.",
    "public": true,
    "exported": false
  }
} */

import { route, json } from "../system/serverless";
import { findDuplicates, stripCategoryPrefix } from "./lib/dedupe.js";
import SOURCES from "./lib/sources.js";

// Sources whose cards prefix titles with a category label ("Holiday Macy's Santaland"); see stripCategoryPrefix.
const PREFIXED = new Set(SOURCES.filter((s) => s.title_category_prefix).map((s) => s.slug));
function cleanTitles(e) {
  if (!PREFIXED.has(e.source_slug)) return;
  e.title = stripCategoryPrefix(e.title, e.url);
  if (e.series_title) e.series_title = stripCategoryPrefix(e.series_title, e.url);
}

const MAX_ROWS = 500;
const MAX_FACET_ROWS = 5000;
const MAX_RANGE_DAYS = 400;
const BOROUGHS = ["Manhattan", "Brooklyn", "Queens", "Bronx", "Staten Island"]; // plus "unknown" = null borough
const FREE_TIERS = ["free", "free_rsvp", "donation"];

function nyToday() {
  // en-CA formats as YYYY-MM-DD
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/New_York", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
}

function addDays(ymd, n) {
  const d = new Date(ymd + "T12:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function validDate(s) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s || "")) return null;
  const d = new Date(s + "T12:00:00Z");
  return !isNaN(d) && d.toISOString().slice(0, 10) === s ? s : null;
}

// Builds the shared WHERE clause. Every request value goes into `params`; only fixed text is concatenated.
function buildFilter(opts, withCats) {
  const params = [];
  const p = (v) => { params.push(v); return "$" + params.length; };
  const where = [
    "e.status = 'published'",
    "e.missing_since IS NULL",
    // Params are positional: $1 = to, $2 = from (the main query's display-date CASE relies on $2).
    // A continuous run (ends_at set) matches while it overlaps the window, not only on its start date.
    "e.local_date <= " + p(opts.to),
    // ends_at is 23:59 local on the last day, so "ends on/after `from`" == ends_at >= from 05:00Z (holds across DST).
    "((e.ends_at IS NULL AND e.local_date >= " + p(opts.from) + ") OR e.ends_at >= " + p(opts.from + "T05:00:00Z") + ")",
  ];
  if (opts.boroughs) {
    const named = opts.boroughs.filter((b) => b !== "unknown");
    const parts = [];
    if (named.length) parts.push("e.borough IN (" + named.map(p).join(", ") + ")");
    if (opts.boroughs.includes("unknown")) parts.push("e.borough IS NULL");
    where.push("(" + parts.join(" OR ") + ")");
  }
  if (opts.price === "free") where.push("e.price_tier IN (" + FREE_TIERS.map(p).join(", ") + ")");
  // "Under $N": free events plus paid listings whose lowest stated price is at or below N; no price, no match
  else if (opts.price) where.push("(e.price_tier IN (" + FREE_TIERS.map(p).join(", ") + ") OR (e.price_tier = 'paid' AND e.price_min <= " + p(Number(opts.price)) + "))");
  // Sources the viewer has switched off (by slug); new sources stay on by default.
  if (opts.exclude && opts.exclude.length) {
    where.push("e.source_id NOT IN (SELECT id FROM nycev_sources WHERE slug IN (" + opts.exclude.map(p).join(", ") + "))");
  }
  if (withCats && opts.cats.length) {
    // A selected slug matches itself and every descendant (slug starts with "slug/").
    const ors = opts.cats.map((c) => "(ec.category_slug = " + p(c) + " OR ec.category_slug LIKE " + p(c + "/%") + ")");
    where.push("EXISTS (SELECT 1 FROM nycev_event_categories ec WHERE ec.event_id = e.id AND (" + ors.join(" OR ") + "))");
  }
  return { where: where.join(" AND "), params };
}

export default route({
  async GET(request, ctx) {
    try {
      const sp = new URL(request.url).searchParams;
      const today = nyToday();

      // Single event (detail page / deep link): the event plus its series' upcoming dates.
      if (sp.has("id")) {
        const id = sp.get("id") || "";
        if (!/^[0-9a-f-]{36}$/i.test(id)) return json({ ok: false, error: "Unknown event" }, { headers: { "Cache-Control": "no-store" } });
        const hit = await ctx.db.query(
          `SELECT e.id, e.title, e.summary, e.local_date, e.local_time, e.all_day, e.venue_name, e.address, e.borough,
                  e.price_tier, e.price_min, e.price_max, e.lat, e.lng, e.url, e.link_host, e.link_external, e.image_url, e.series_id,
                  CASE WHEN e.ends_at IS NULL THEN false ELSE true END AS ongoing,
                  s.title AS series_title, src.name AS source_name, src.slug AS source_slug
             FROM nycev_events e
             JOIN nycev_sources src ON src.id = e.source_id
             LEFT JOIN nycev_series s ON s.id = e.series_id
            WHERE e.id = $1 AND e.status = 'published' AND e.missing_since IS NULL`,
          [id]
        );
        const ev = hit[0] || null;
        let dates = [];
        if (ev) {
          ev.cats = (await ctx.db.query(`SELECT category_slug FROM nycev_event_categories WHERE event_id = $1`, [id])).map((r) => r.category_slug);
          ev.image_url = ev.image_url || null;
          cleanTitles(ev);
          if (ev.series_id) {
            dates = await ctx.db.query(
              `SELECT e.id, e.local_date, e.local_time, e.all_day, e.url FROM nycev_events e
                WHERE e.series_id = $1 AND e.status = 'published' AND e.missing_since IS NULL AND e.local_date >= $2
                ORDER BY e.local_date, COALESCE(e.local_time, '99:99') LIMIT 60`,
              [ev.series_id, today]
            );
          }
        }
        const categories = await ctx.db.query(`SELECT slug, parent_slug, label, sort FROM nycev_categories ORDER BY sort, label`);
        return json({ ok: true, today, event: ev, dates, categories },
          { headers: { "Cache-Control": "public, max-age=60, s-maxage=300, stale-while-revalidate=300" } });
      }

      let from = validDate(sp.get("from")) || today;
      let to = validDate(sp.get("to")) || addDays(from, 7);
      if (to < from) to = from;
      if (to > addDays(from, MAX_RANGE_DAYS)) to = addDays(from, MAX_RANGE_DAYS);

      let boroughs = null;
      if (sp.has("boroughs")) {
        const allowed = BOROUGHS.concat(["unknown"]);
        boroughs = sp.get("boroughs").split(",").map((s) => s.trim()).filter((s) => allowed.includes(s));
        if (!boroughs.length) boroughs = null;
      }
      const cats = (sp.get("cats") || "").split(",").map((s) => s.trim()).filter((s) => /^[a-z0-9/-]{1,80}$/.test(s)).slice(0, 20);
      // price=free | price=<whole dollars>; free=1 is the older spelling of price=free
      const pr = sp.get("price") || (sp.get("free") === "1" ? "free" : "");
      const price = pr === "free" || /^[1-9]\d{0,3}$/.test(pr) ? pr : "";
      const exclude = (sp.get("exclude") || "").split(",").map((x) => x.trim()).filter((x) => /^[a-z0-9_-]{1,60}$/.test(x)).slice(0, 60);
      const opts = { from, to, boroughs, cats, price, exclude };

      // 1) occurrences
      const f = buildFilter(opts, true);
      const rows = await ctx.db.query(
        `SELECT e.id, e.title, e.summary,
                CASE WHEN e.local_date < $2 THEN $2 ELSE e.local_date END AS local_date, e.local_time, e.all_day, e.venue_name, e.address, e.borough,
                e.price_tier, e.price_min, e.price_max, e.lat, e.lng, e.url, e.link_host, e.link_external, e.image_url, e.series_id,
                CASE WHEN e.ends_at IS NULL THEN false ELSE true END AS ongoing,
                s.title AS series_title, src.name AS source_name, src.slug AS source_slug
           FROM nycev_events e
           JOIN nycev_sources src ON src.id = e.source_id
           LEFT JOIN nycev_series s ON s.id = e.series_id
          WHERE ${f.where}
          ORDER BY CASE WHEN e.local_date < $2 THEN $2 ELSE e.local_date END, COALESCE(e.local_time, '99:99'), e.title
          LIMIT ${MAX_ROWS + 1}`,
        f.params
      );
      // 1b) duplicates: the same event listed twice (two sources, or one source's overlapping extractions).
      //     Matched over the whole window without the interest filter, so the canonical row does not depend on
      //     which interests are selected. Every source's rows take part (for per-source counts); the list and
      //     category counts use only the sources the viewer has on, so switching one source off brings back
      //     the other source's copy.
      const fc = buildFilter({ ...opts, exclude: [] }, false);
      const cand = await ctx.db.query(
        `SELECT e.id, e.source_id, src.slug AS source_slug,
                CASE WHEN e.local_date < $2 THEN $2 ELSE e.local_date END AS local_date, e.local_time, e.title,
                e.venue_name, e.address, e.borough, e.lat, e.lng, e.image_url, e.price_tier, e.summary, e.url
           FROM nycev_events e JOIN nycev_sources src ON src.id = e.source_id
          WHERE ${fc.where} LIMIT ${MAX_FACET_ROWS}`,
        fc.params
      );
      const hiddenAll = findDuplicates(cand).hidden;
      const hidden = exclude.length ? findDuplicates(cand.filter((r) => !exclude.includes(r.source_slug))).hidden : hiddenAll;

      const kept = rows.filter((e) => !hidden.has(e.id));
      const truncated = kept.length > MAX_ROWS;
      const events = kept.slice(0, MAX_ROWS);
      for (const e of events) cleanTitles(e);

      // 2) category slugs for the returned events
      const byEvent = {};
      if (events.length) {
        // At most 250 parameters per statement, so look the ids up in batches.
        const ids = events.map((e) => e.id);
        for (let i = 0; i < ids.length; i += 200) {
          const part = ids.slice(i, i + 200);
          const cp = await ctx.db.query(
            `SELECT event_id, category_slug FROM nycev_event_categories WHERE event_id IN (${part.map((_, k) => "$" + (k + 1)).join(", ")})`,
            part
          );
          for (const r of cp) (byEvent[r.event_id] = byEvent[r.event_id] || []).push(r.category_slug);
        }
      }
      for (const e of events) e.cats = byEvent[e.id] || [];
      for (const e of events) e.image_url = e.image_url || null;

      // 3) category tree with counts for the current date/borough/price filters (ignores the interest
      //    selection itself so the user can still see and add other interests)
      const ff = buildFilter(opts, false);
      const [cats0, pairs] = await Promise.all([
        ctx.db.query(`SELECT slug, parent_slug, label, sort FROM nycev_categories ORDER BY sort, label`),
        ctx.db.query(
          `SELECT ec.event_id, ec.category_slug
             FROM nycev_events e JOIN nycev_event_categories ec ON ec.event_id = e.id
            WHERE ${ff.where} LIMIT ${MAX_FACET_ROWS}`,
          ff.params
        ).then((list) => list.filter((r) => !hidden.has(r.event_id))),
      ]);
      const parentOf = {};
      for (const c of cats0) parentOf[c.slug] = c.parent_slug || null;
      const sets = {}; // slug -> Set(event ids), rolled up through ancestors so a parent counts each event once
      for (const r of pairs) {
        let slug = r.category_slug;
        for (let depth = 0; slug && depth < 10; depth++) {
          (sets[slug] = sets[slug] || new Set()).add(r.event_id);
          slug = parentOf[slug];
        }
      }
      const categories = cats0.map((c) => ({
        slug: c.slug, parent_slug: c.parent_slug || null, label: c.label, sort: c.sort,
        count: sets[c.slug] ? sets[c.slug].size : 0,
      }));

      // 4) source freshness
      //    and per-source counts for the current filters except the source selection itself
      //    (from the duplicate candidates above, so a source is not credited with copies the feed hides)
      const sources0 = await ctx.db.query(`SELECT id, slug, name, last_success_at, stale FROM nycev_sources WHERE enabled = true ORDER BY name`);
      const countBy = {};
      for (const r of cand) if (!hiddenAll.has(r.id)) countBy[r.source_id] = (countBy[r.source_id] || 0) + 1;
      const sources = sources0.map((r) => ({ slug: r.slug, name: r.name, last_success_at: r.last_success_at, stale: r.stale, count: countBy[r.id] || 0 }));

      // The data changes at most a few times a day, so identical queries can be served from the browser/edge
      // cache for a short while (stale copies are served for 5 more minutes while a fresh one loads).
      return json({ ok: true, asOf: new Date().toISOString(), today, from, to, truncated, events, categories, sources },
        { headers: { "Cache-Control": "public, max-age=60, s-maxage=300, stale-while-revalidate=300" } });
    } catch (e) {
      return json({ ok: false, error: String((e && e.message) || e) }, { headers: { "Cache-Control": "no-store" } });
    }
  },
});
