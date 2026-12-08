// The Events Calendar (WordPress plugin, "tribe") REST API: /wp-json/tribe/events/v1/events.
// Many venue sites run this plugin; its API is structured and paged, so no model call is needed.
// Events are mapped to the schema.org JSON-LD shape so they go through the JSON-LD ingest path unchanged.

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ", rsquo: "’", lsquo: "‘", ldquo: "“", rdquo: "”", ndash: "–", mdash: "—", hellip: "…" };
export function decodeEntities(s) {
  return String(s || "").replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, c) => {
    if (c[0] === "#") {
      const n = c[1] === "x" || c[1] === "X" ? parseInt(c.slice(2), 16) : parseInt(c.slice(1), 10);
      return Number.isFinite(n) && n > 0 && n < 0x110000 ? String.fromCodePoint(n) : m;
    }
    return ENTITIES[c.toLowerCase()] ?? m;
  });
}

export function plainText(html, max = 300) {
  const t = decodeEntities(String(html || "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const end = cut.lastIndexOf(". ");
  return end > max * 0.5 ? cut.slice(0, end + 1) : cut.replace(/\s+\S*$/, "") + "…";
}

// The plugin's free-text cost -> schema.org offers. "Free with Rink Admission" is not free, and "Prices Vary"
// states nothing, so both stay unlisted (no offers).
export function offersFromCost(cost) {
  const c = decodeEntities(cost).trim();
  if (!c) return null;
  if (/^free\b/i.test(c) && !/\b(with|plus|\+)\b.*\b(admission|ticket|entry|fee)\b/i.test(c)) return [{ price: 0 }];
  const nums = [...c.matchAll(/\$\s*(\d+(?:\.\d{1,2})?)/g)].map((m) => Number(m[1]));
  return nums.length ? nums.map((price) => ({ price })) : null;
}

// One API event -> a JSON-LD-shaped Event. start_date is local wall time in the event's timezone
// ("2026-12-08 18:00:00"); the ingest's parseStart reads it as local in the source's tz.
export function mapTribeEvent(e, fallbackLocation = null) {
  if (!e || !e.title || !e.start_date) return null;
  const v = e.venue && !Array.isArray(e.venue) && e.venue.venue ? e.venue : null;
  const location = v
    ? {
        name: decodeEntities(v.venue),
        // A venue with no street address (e.g. "Urban Farm") is inside the source's default location.
        address: [v.address, v.city, v.state || v.stateprovince, v.zip].filter(Boolean).join(", ") || (fallbackLocation && fallbackLocation.address) || undefined,
      }
    : fallbackLocation
      ? { name: fallbackLocation.name, address: fallbackLocation.address }
      : undefined;
  const day = String(e.start_date).slice(0, 10);
  return {
    "@type": "Event",
    "@id": `tribe:${e.id}`,
    name: decodeEntities(e.title),
    startDate: e.all_day ? day : String(e.start_date).replace(" ", "T").slice(0, 16),
    endDate: e.end_date ? String(e.end_date).replace(" ", "T").slice(0, 16) : undefined,
    url: e.url || undefined,
    description: plainText(e.excerpt || e.description),
    image: e.image && e.image.url ? e.image.url : undefined,
    offers: offersFromCost(e.cost) || undefined,
    location,
  };
}

// Pages through the API for [from, to] (YYYY-MM-DD). fetchJson(url) -> parsed body; injected for tests.
export async function fetchTribeEvents(fetchJson, apiUrl, from, to, maxPages = 6) {
  const out = [];
  let url = `${apiUrl}${apiUrl.includes("?") ? "&" : "?"}per_page=50&start_date=${from}&end_date=${to}`;
  for (let page = 0; url && page < maxPages; page++) {
    const body = await fetchJson(url);
    for (const e of body.events || []) out.push(e);
    // Follow only next links on the same API (the URL comes from the remote site).
    url = body.next_rest_url && String(body.next_rest_url).startsWith(apiUrl) ? body.next_rest_url : null;
  }
  return out;
}
