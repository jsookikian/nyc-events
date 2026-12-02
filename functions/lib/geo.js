// Borough lookup via NYC Planning Geosearch (free, no key), cached per address in nycev_geocache.
import { addressKey } from "./normalize.js";

const UA = "nyc-events-personal-aggregator/0.1 (personal project; link-back only)";
const LOW_CONFIDENCE = 0.6;

export async function boroughFor(ctx, address, budget) {
  const key = addressKey(address);
  if (!key) return { borough: null, confidence: null, lat: null, lng: null };
  const hit = await ctx.db.query(`SELECT borough, confidence, lat, lng FROM nycev_geocache WHERE address_key = $1`, [key]);
  // A real match cached before coordinates were stored (confidence set, lat null) is looked up again to fill them in.
  const legacy = hit.length && hit[0].lat == null && hit[0].confidence != null;
  const cached = { borough: hit.length ? hit[0].borough : null, confidence: hit.length ? hit[0].confidence : null, lat: hit.length ? hit[0].lat : null, lng: hit.length ? hit[0].lng : null };
  if (hit.length && !legacy) return cached;
  if (budget.lookups <= 0) return legacy ? cached : { borough: null, confidence: null, lat: null, lng: null, deferred: true };
  budget.lookups -= 1;
  try {
    const res = await fetch(
      "https://geosearch.planninglabs.nyc/v2/search?size=1&text=" + encodeURIComponent(address),
      { headers: { "User-Agent": UA } },
    );
    if (!res.ok) return legacy ? cached : { borough: null, confidence: null, lat: null, lng: null };
    const j = await res.json();
    const p = j.features && j.features[0] && j.features[0].properties;
    const borough = p ? p.borough || null : null;
    const confidence = p && typeof p.confidence === "number" ? p.confidence : null;
    const c = j.features && j.features[0] && j.features[0].geometry && j.features[0].geometry.coordinates;
    const lng = Array.isArray(c) && Number.isFinite(c[0]) ? c[0] : null;
    const lat = Array.isArray(c) && Number.isFinite(c[1]) ? c[1] : null;
    await ctx.db.query(
      `INSERT INTO nycev_geocache (address_key, borough, confidence, match_type, lat, lng) VALUES ($1,$2,$3,$4,$5,$6)
       ON CONFLICT (address_key) DO UPDATE SET lat = excluded.lat, lng = excluded.lng`,
      [key, borough, confidence, p ? p.match_type || null : null, lat, lng],
    );
    return { borough, confidence, lat, lng };
  } catch (_) {
    return legacy ? cached : { borough: null, confidence: null, lat: null, lng: null };
  }
}

export { LOW_CONFIDENCE };
