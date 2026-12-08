// Geocode backfill: fills lat/lng (and a missing borough) on published upcoming events that were written
// before coordinates were stored, or whose lookup was deferred by an ingest's geocoding budget.
// Uses the same lookup string and confidence rules as the LLM extract path, and the shared nycev_geocache,
// so a later re-scrape finds the same answer in the cache and keeps the coordinates.
import { boroughFor, LOW_CONFIDENCE } from "./geo.js";

const NAME_ONLY_CONFIDENCE = 0.7; // a venue-name-only match must be a strong one (as in extract-run.js)
const LOOKUPS_PER_RUN = 12;
const RUN_BUDGET_MS = 4000; // the tick starts jobs within 3 s and must finish under ~10 s

// The text sent to the geocoder: the street address if there is one, else the venue name in NYC.
export function lookupFor(row) {
  const address = row.address && String(row.address).trim();
  if (address) return { lookup: address, hasAddress: true };
  const venue = row.venue_name && String(row.venue_name).trim();
  if (venue) return { lookup: `${venue}, New York, NY`, hasAddress: false };
  return null;
}

// Which parts of a geocoder answer may be written. Mirrors extract-run.js: name-only matches need 0.7,
// and coordinates are never stored below 0.6.
export function acceptGeo(geo, hasAddress) {
  const out = { borough: null, lat: null, lng: null };
  if (!geo || geo.confidence == null) return out;
  if (!hasAddress && geo.confidence < NAME_ONLY_CONFIDENCE) return out;
  out.borough = geo.borough || null;
  if (geo.confidence >= LOW_CONFIDENCE && Number.isFinite(geo.lat) && Number.isFinite(geo.lng)) {
    out.lat = geo.lat;
    out.lng = geo.lng;
  }
  return out;
}

// One run. Returns { ok, groups, updated, deferred } where deferred > 0 means another run is needed.
export async function runGeocodeBackfill(ctx, today) {
  const t0 = Date.now();
  const rows = await ctx.db.query(
    `SELECT id, address, venue_name, borough FROM nycev_events
      WHERE status = 'published' AND missing_since IS NULL AND lat IS NULL
        AND (local_date >= $1 OR ends_at >= $2)
        AND (address IS NOT NULL OR venue_name IS NOT NULL)`,
    [today, today + "T05:00:00Z"],
  );
  // Group by lookup text so each place costs one lookup however many dates it has.
  const groups = new Map();
  for (const r of rows) {
    const l = lookupFor(r);
    if (!l) continue;
    const k = l.lookup.toLowerCase();
    if (!groups.has(k)) groups.set(k, { ...l, rows: [] });
    groups.get(k).rows.push(r);
  }
  const budget = { lookups: LOOKUPS_PER_RUN };
  let updated = 0;
  let deferred = 0;
  let located = 0;
  for (const g of groups.values()) {
    if (Date.now() - t0 > RUN_BUDGET_MS) { deferred++; continue; }
    const geo = await boroughFor(ctx, g.lookup, budget);
    if (geo.deferred) { deferred++; continue; }
    const ok = acceptGeo(geo, g.hasAddress);
    if (ok.lat == null && !ok.borough) continue; // a weak or failed match is cached and won't be retried
    if (ok.lat != null) located++;
    for (const r of g.rows) {
      const borough = r.borough || ok.borough;
      const res = await ctx.db.query(
        `UPDATE nycev_events SET lat = $2, lng = $3, borough = $4,
           borough_confidence = CASE WHEN borough IS NULL THEN $5 ELSE borough_confidence END
         WHERE id = $1 AND lat IS NULL RETURNING id`,
        [r.id, ok.lat, ok.lng, borough, geo.confidence],
      );
      updated += res.length;
    }
  }
  return { ok: true, candidates: rows.length, groups: groups.size, located, updated, deferred, ms: Date.now() - t0 };
}

// Upcoming events that could be placed vs those that are: the admin coverage figure.
export async function geocodeCoverage(ctx, today) {
  const r = await ctx.db.query(
    `SELECT count(*) AS placeable, count(lat) AS located FROM nycev_events
      WHERE status = 'published' AND missing_since IS NULL
        AND (local_date >= $1 OR ends_at >= $2)
        AND (address IS NOT NULL OR venue_name IS NOT NULL)`,
    [today, today + "T05:00:00Z"],
  );
  const placeable = Number(r[0].placeable) || 0;
  const located = Number(r[0].located) || 0;
  return { placeable, located, pct: placeable ? Math.round((located / placeable) * 100) : null };
}
