/* {
  "function-description": {
    "title": "Gate-check spike",
    "description": "Fetch Recess Grove /events, parse JSON-LD, geocode one address, insert rows, report timings.",
    "public": true,
    "exported": false
  }
} */

import { route, json } from "../system/serverless";

const UA = "nyc-events-personal-aggregator/0.1 (personal project; link-back only)";

function jsonLdEvents(html) {
  const out = [];
  const re = /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    try {
      const d = JSON.parse(m[1]);
      const list = Array.isArray(d) ? d : d["@graph"] || [d];
      for (const e of list) if (e && e["@type"] === "Event" && e.startDate) out.push(e);
    } catch (_) {}
  }
  return out;
}

function priceOf(e) {
  const o = Array.isArray(e.offers) ? e.offers[0] : e.offers;
  return o && o.price != null ? String(o.price) : null;
}

export default route({
  async GET(request, ctx) {
    const t = {};
    const t0 = Date.now();
    const res = await fetch("https://www.recessgrove.com/events", { headers: { "User-Agent": UA } });
    const html = await res.text();
    t.fetch_ms = Date.now() - t0;

    const t1 = Date.now();
    const events = jsonLdEvents(html);
    t.parse_ms = Date.now() - t1;

    const t2 = Date.now();
    const g = await fetch(
      "https://geosearch.planninglabs.nyc/v2/search?size=1&text=" + encodeURIComponent("327 Grand Street Brooklyn NY"),
      { headers: { "User-Agent": UA } },
    );
    const gj = await g.json();
    const borough = gj.features?.[0]?.properties?.borough ?? null;
    t.geocode_ms = Date.now() - t2;

    const t3 = Date.now();
    const rows = events.map((e) => [e.url || e.name, e.startDate, e.name, priceOf(e), e.url || null]);
    let written = 0;
    for (let i = 0; i < rows.length; i += 20) {
      const chunk = rows.slice(i, i + 20);
      const values = chunk
        .map((_, r) => `($${r * 5 + 1},$${r * 5 + 2},$${r * 5 + 3},$${r * 5 + 4},$${r * 5 + 5})`)
        .join(",");
      await ctx.db.query(
        `INSERT INTO nycev_spike_events (source_event_key, starts_at_local, title, price, url) VALUES ${values}`,
        chunk.flat(),
      );
      written += chunk.length;
    }
    t.db_ms = Date.now() - t3;
    t.total_ms = Date.now() - t0;
    ctx.log.info("spike", { ...t, status: res.status, bytes: html.length, events: events.length, written, borough });
    return json({ status: res.status, bytes: html.length, events: events.length, written, borough, timings: t });
  },
});
