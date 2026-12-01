// Borough lookup via NYC Planning Geosearch (free, no key), cached per address in nycev_geocache.
import { addressKey } from "./normalize.js";

const UA = "nyc-events-personal-aggregator/0.1 (personal project; link-back only)";
const LOW_CONFIDENCE = 0.6;

export async function boroughFor(ctx, address, budget) {
  const key = addressKey(address);
  if (!key) return { borough: null, confidence: null };
  const hit = await ctx.db.query(`SELECT borough, confidence FROM nycev_geocache WHERE address_key = $1`, [key]);
  if (hit.length) return { borough: hit[0].borough, confidence: hit[0].confidence };
  if (budget.lookups <= 0) return { borough: null, confidence: null, deferred: true };
  budget.lookups -= 1;
  try {
    const res = await fetch(
      "https://geosearch.planninglabs.nyc/v2/search?size=1&text=" + encodeURIComponent(address),
      { headers: { "User-Agent": UA } },
    );
    if (!res.ok) return { borough: null, confidence: null };
    const j = await res.json();
    const p = j.features && j.features[0] && j.features[0].properties;
    const borough = p ? p.borough || null : null;
    const confidence = p && typeof p.confidence === "number" ? p.confidence : null;
    await ctx.db.query(
      `INSERT INTO nycev_geocache (address_key, borough, confidence, match_type) VALUES ($1,$2,$3,$4)
       ON CONFLICT (address_key) DO NOTHING`,
      [key, borough, confidence, p ? p.match_type || null : null],
    );
    return { borough, confidence };
  } catch (_) {
    return { borough: null, confidence: null };
  }
}

export { LOW_CONFIDENCE };
