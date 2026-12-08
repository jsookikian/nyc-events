import assert from "node:assert/strict";
import { lookupFor, acceptGeo } from "../functions/lib/geocode-backfill.js";

let n = 0;
const t = (name, fn) => { fn(); n++; };

t("address wins over venue", () => {
  assert.deepEqual(lookupFor({ address: " 12 Main St ", venue_name: "Hall" }), { lookup: "12 Main St", hasAddress: true });
});
t("venue-only lookup is scoped to NYC", () => {
  assert.deepEqual(lookupFor({ address: null, venue_name: "Littlefield" }), { lookup: "Littlefield, New York, NY", hasAddress: false });
});
t("nothing to look up", () => {
  assert.equal(lookupFor({ address: "", venue_name: "  " }), null);
});
const geo = (confidence) => ({ borough: "Brooklyn", confidence, lat: 40.7, lng: -73.9 });
t("strong address match keeps coords and borough", () => {
  assert.deepEqual(acceptGeo(geo(0.8), true), { borough: "Brooklyn", lat: 40.7, lng: -73.9 });
});
t("address match below 0.6 keeps borough only", () => {
  assert.deepEqual(acceptGeo(geo(0.5), true), { borough: "Brooklyn", lat: null, lng: null });
});
t("venue-only match needs 0.7", () => {
  assert.deepEqual(acceptGeo(geo(0.65), false), { borough: null, lat: null, lng: null });
  assert.deepEqual(acceptGeo(geo(0.7), false), { borough: "Brooklyn", lat: 40.7, lng: -73.9 });
});
t("no confidence means nothing", () => {
  assert.deepEqual(acceptGeo({ borough: "Queens", confidence: null, lat: 1, lng: 2 }, true), { borough: null, lat: null, lng: null });
});
console.log(`geocode-backfill: ${n} passed`);
