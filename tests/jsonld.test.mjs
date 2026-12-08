import assert from "node:assert/strict";
import { extractJsonLdEvents } from "../functions/lib/jsonld.js";

let pass = 0;
const t = (name, fn) => { fn(); pass++; console.log("ok -", name); };
const page = (obj, q = '"') => `<html><script type=${q}application/ld+json${q}>${JSON.stringify(obj)}</script></html>`;

t("plain Event", () => {
  assert.equal(extractJsonLdEvents(page({ "@type": "Event", name: "A", startDate: "2026-12-10" })).length, 1);
});
t("subtype is accepted and normalized to Event", () => {
  const [e] = extractJsonLdEvents(page({ "@type": "MusicEvent", name: "A", startDate: "2026-12-10" }));
  assert.equal(e["@type"], "Event");
});
t("ItemList > ListItem > item (Luma)", () => {
  const html = page({ "@type": "ItemList", itemListElement: [
    { "@type": "ListItem", position: 1, item: { "@type": "Event", name: "A", startDate: "2026-12-10T17:00:00-05:00" } },
    { "@type": "ListItem", position: 2, item: { "@type": "Event", name: "B", startDate: "2026-12-11T17:00:00-05:00" } },
  ] });
  assert.deepEqual(extractJsonLdEvents(html).map((e) => e.name), ["A", "B"]);
});
t("@graph and arrays", () => {
  assert.equal(extractJsonLdEvents(page({ "@graph": [{ "@type": "Organization" }, { "@type": "Event", name: "A", startDate: "x" }] })).length, 1);
  assert.equal(extractJsonLdEvents(page([{ "@type": "Event", name: "A", startDate: "x" }, { "@type": "Event", name: "B", startDate: "y" }])).length, 2);
});
t("events without name or startDate are dropped; non-events ignored", () => {
  assert.equal(extractJsonLdEvents(page({ "@type": "Event", name: "A" })).length, 0);
  assert.equal(extractJsonLdEvents(page({ "@type": "EventVenue", name: "A", startDate: "x" })).length, 0);
  assert.equal(extractJsonLdEvents(page({ "@type": "Place", name: "A", startDate: "x" })).length, 0);
});
t("single-quoted and unquoted type attribute", () => {
  assert.equal(extractJsonLdEvents(page({ "@type": "Event", name: "A", startDate: "x" }, "'")).length, 1);
  assert.equal(extractJsonLdEvents(page({ "@type": "Event", name: "A", startDate: "x" }, "")).length, 1);
});
console.log(`${pass} passed`);
