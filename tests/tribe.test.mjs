import assert from "node:assert/strict";
import { mapTribeEvent, offersFromCost, fetchTribeEvents, decodeEntities, plainText } from "../functions/lib/tribe.js";
import { priceFromOffers, parseStart } from "../functions/lib/normalize.js";

let n = 0;
const t = (name, fn) => Promise.resolve().then(fn).then(() => n++, (e) => { console.error("FAIL:", name); throw e; });

const PARK = { name: "Prospect Park", address: "Prospect Park, Brooklyn, NY 11215" };
const api = (over = {}) => ({
  id: 10019490, title: "Holiday Week Adult &#038; Youth Tennis Programs", url: "https://www.prospectpark.org/event/x/2026-12-26/",
  start_date: "2026-12-26 09:00:00", end_date: "2026-12-26 12:00:00", all_day: false, cost: "$85", venue: [],
  description: "<p>Prospect Park Alliance offers &amp; more.</p>", excerpt: "", image: { url: "https://www.prospectpark.org/wp-content/a.png" }, ...over,
});

await t("maps an API event to the JSON-LD shape the ingest reads", () => {
  const e = mapTribeEvent(api(), PARK);
  assert.equal(e.name, "Holiday Week Adult & Youth Tennis Programs");
  assert.equal(e.startDate, "2026-12-26T09:00");
  assert.equal(e["@id"], "tribe:10019490");
  assert.deepEqual(e.location, PARK);
  assert.equal(e.image, "https://www.prospectpark.org/wp-content/a.png");
  assert.equal(e.description, "Prospect Park Alliance offers & more.");
  assert.deepEqual(priceFromOffers(e.offers), { tier: "paid", min: 85, max: 85 });
});
await t("local wall time is read in New York time", () => {
  const s = parseStart(mapTribeEvent(api({ start_date: "2026-12-08 18:00:00" }), PARK).startDate, "America/New_York");
  assert.equal(s.startsAt.toISOString(), "2026-12-08T23:00:00.000Z");
  assert.equal(s.localTime, "18:00");
});
await t("all-day events become date-only", () => {
  const e = mapTribeEvent(api({ all_day: true, start_date: "2026-12-12 00:00:00" }), PARK);
  assert.equal(e.startDate, "2026-12-12");
  assert.equal(parseStart(e.startDate, "America/New_York").allDay, true);
});
await t("a real venue wins over the fallback", () => {
  const e = mapTribeEvent(api({ venue: { venue: "Lefferts Historic House", address: "452 Flatbush Ave", city: "Brooklyn", state: "NY", zip: "11225" } }), PARK);
  assert.deepEqual(e.location, { name: "Lefferts Historic House", address: "452 Flatbush Ave, Brooklyn, NY, 11225" });
});
await t("cost strings", () => {
  const tier = (c) => priceFromOffers(offersFromCost(c)).tier;
  assert.equal(tier("Free"), "free");
  assert.equal(tier("Free, Registration Required"), "free");
  assert.equal(tier("Free with Rink Admission"), "unlisted");
  assert.equal(tier("Prices Vary"), "unlisted");
  assert.equal(tier(""), "unlisted");
  assert.deepEqual(priceFromOffers(offersFromCost("$10 - $25")), { tier: "paid", min: 10, max: 25 });
});
await t("rows without a title or start are dropped", () => {
  assert.equal(mapTribeEvent(api({ title: "" }), PARK), null);
  assert.equal(mapTribeEvent(api({ start_date: null }), PARK), null);
});
await t("pages through next_rest_url, only on the same API, up to maxPages", async () => {
  const base = "https://www.prospectpark.org/wp-json/tribe/events/v1/events";
  const seen = [];
  const pages = {
    1: { events: [{ id: 1 }, { id: 2 }], next_rest_url: base + "?page=2" },
    2: { events: [{ id: 3 }], next_rest_url: "https://evil.example/wp-json/tribe/events/v1/events?page=3" },
  };
  const fetchJson = async (u) => { seen.push(u); const m = /[?&]page=(\d)/.exec(u); return pages[m ? m[1] : 1]; };
  const got = await fetchTribeEvents(fetchJson, base, "2026-12-08", "2027-03-08");
  assert.deepEqual(got.map((e) => e.id), [1, 2, 3]);
  assert.equal(seen.length, 2);
  assert.ok(seen[0].includes("start_date=2026-12-08") && seen[0].includes("end_date=2027-03-08"));
  const capped = await fetchTribeEvents(async () => ({ events: [{ id: 9 }], next_rest_url: base + "?page=1" }), base, "a", "b", 3);
  assert.equal(capped.length, 3);
});
await t("entities and long text", () => {
  assert.equal(decodeEntities("Rock &amp; Roll &#8217;26 &hellip;"), "Rock & Roll ’26 …");
  assert.ok(plainText("<p>" + "word ".repeat(100) + "</p>", 50).length <= 51);
});

console.log(`ok ${n} tests`);
