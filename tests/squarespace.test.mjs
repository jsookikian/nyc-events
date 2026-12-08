import assert from "node:assert/strict";
import { tidyTitle, mapSquarespaceItem, fetchSquarespaceEvents } from "../functions/lib/squarespace.js";

let pass = 0;
const t = async (name, fn) => { await fn(); pass++; console.log("ok -", name); };

await t("tidyTitle: all caps -> title case, trailing NYC dropped, acronyms kept", () => {
  assert.equal(tidyTitle("VELENCI HOLIDAY POP-UP, NYC"), "Velenci Holiday Pop-Up");
  assert.equal(tidyTitle("MOMA PS1 PRESENTS THE LIVING FOREST, NYC"), "MoMA PS1 Presents the Living Forest");
  assert.equal(tidyTitle("NYBG: 35TH ANNUAL HOLIDAY TRAIN SHOW, NYC"), "NYBG: 35th Annual Holiday Train Show");
  assert.equal(tidyTitle("THE RINK AT ROCKEFELLER CENTER 2026"), "The Rink at Rockefeller Center 2026");
});
await t("tidyTitle: mixed-case titles are left alone (except trailing NYC)", () => {
  assert.equal(tidyTitle("Jazz at the Garden"), "Jazz at the Garden");
  assert.equal(tidyTitle("Edge NYC"), "Edge");
  assert.equal(tidyTitle("NYC"), "NYC");
});
await t("mapSquarespaceItem: dates, url, venue, address, image", () => {
  const e = mapSquarespaceItem({
    id: "abc", title: "STREET FOOD CITY EXHIBIT, NYC", startDate: Date.UTC(2026, 0, 15, 17), endDate: Date.UTC(2026, 11, 31, 23),
    fullUrl: "/nyc-events/2026/1/15/street-food", assetUrl: "https://images.squarespace-cdn.com/x.jpg",
    location: { addressTitle: "Museum of Food &amp; Drink", addressLine1: "55 Water St", addressLine2: " Brooklyn, NY" },
  }, "https://www.averagesocialite.com");
  assert.equal(e.name, "Street Food City Exhibit");
  assert.equal(e.startDate, "2026-01-15T17:00:00.000Z");
  assert.equal(e.endDate, "2026-12-31T23:00:00.000Z");
  assert.equal(e.url, "https://www.averagesocialite.com/nyc-events/2026/1/15/street-food");
  assert.deepEqual(e.location, { name: "Museum of Food & Drink", address: "55 Water St, Brooklyn, NY" });
  assert.equal(e.image, "https://images.squarespace-cdn.com/x.jpg");
});
await t("mapSquarespaceItem: no location -> undefined; bad items dropped", () => {
  assert.equal(mapSquarespaceItem({ title: "A", startDate: 1, location: {} }, "https://x.com").location, undefined);
  assert.equal(mapSquarespaceItem({ title: "A" }, "https://x.com"), null);
  assert.equal(mapSquarespaceItem(null, "https://x.com"), null);
});
await t("fetchSquarespaceEvents: asks for ?format=json and reads only upcoming", async () => {
  let asked;
  const out = await fetchSquarespaceEvents(async (u) => {
    asked = u;
    return { upcoming: [{ title: "A", startDate: 1 }, { nope: 1 }], past: [{ title: "P", startDate: 0 }] };
  }, "https://www.averagesocialite.com/nyc-events");
  assert.equal(asked, "https://www.averagesocialite.com/nyc-events?format=json");
  assert.deepEqual(out.map((e) => e.name), ["A"]);
});
console.log(`${pass} passed`);
