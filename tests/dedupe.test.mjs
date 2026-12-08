import assert from "node:assert/strict";
import { isDuplicate, findDuplicates, titleTokens, stripCategoryPrefix, placesAgree } from "../functions/lib/dedupe.js";

let n = 0;
const t = (name, fn) => {
  try { fn(); n++; } catch (e) { console.error("FAIL:", name); throw e; }
};
let seq = 0;
const ev = (title, extra = {}) => ({
  id: "id" + String(++seq).padStart(3, "0"), title, local_date: "2026-12-08", local_time: "16:00",
  venue_name: null, borough: null, lat: null, lng: null, image_url: null, price_tier: "unlisted", url: null, ...extra,
});

// ---------- tokens ----------
t("leading category word, punctuation, stop words and plurals are normalized away", () => {
  assert.deepEqual([...titleTokens("Holiday Free Christmas Trees Giveaway")], ["free", "christma", "tree", "giveaway"]);
  assert.deepEqual([...titleTokens("Free Christmas Tree Giveaway")], [...titleTokens("Holiday Free Christmas Trees Giveaway")]);
  assert.deepEqual([...titleTokens("Macy's Santaland 2026")], ["macy", "santaland"]);
});

// ---------- real duplicates from the Dec 8-14, 2026 feed ----------
t("tree vs trees giveaway, same time", () => {
  assert.ok(isDuplicate(ev("Holiday Free Christmas Tree Giveaway", { borough: "Brooklyn" }), ev("Holiday Free Christmas Trees Giveaway", { borough: "Brooklyn" })));
});
t("Washington Square tree lighting across sources", () => {
  const a = ev("Holiday Washington Square Tree Lighting Ceremony", { local_time: "18:00", venue_name: "Washington Square Park", borough: "Manhattan" });
  const b = ev("Washington Square Park Holiday Tree Lighting Ceremony", { local_time: "18:00", venue_name: "Washington Square Park", borough: "Manhattan" });
  assert.ok(isDuplicate(a, b));
});
t("Snoopy Doghouse Box x3: reordered title, Food prefix, mis-geocoded borough with the same venue", () => {
  const base = { local_date: "2026-12-09", local_time: "13:00", venue_name: "Chelsea Triangle", borough: "Manhattan" };
  const a = ev("Burger King x Peanuts Holiday Table (Snoopy Doghouse Box)", base);
  const b = ev("Food Snoopy Doghouse Box: The Burger King x Peanuts Holiday Table", base);
  const c = ev("Snoopy Doghouse Box: The Burger King x Peanuts Holiday Table", { ...base, borough: "Brooklyn" });
  const { hidden, groups } = findDuplicates([a, b, c]);
  assert.equal(groups.length, 1);
  assert.equal(hidden.size, 2);
});
t("Aerie opening x3 at noon (one with venue, two without)", () => {
  const base = { local_date: "2026-12-09", local_time: "12:00", borough: "Manhattan" };
  const a = ev("Aerie Flagship Grand Opening", base);
  const b = ev("Aerie Flatiron NYC Store Opening", { ...base, venue_name: "Aerie Flatiron NYC", lat: 40.74, lng: -73.99, image_url: "https://x/y.jpg" });
  const c = ev("Community Aerie Flatiron NYC Store Opening", base);
  const { hidden, groups } = findDuplicates([a, b, c]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].keep, b.id, "the row with venue, coordinates and image is canonical");
  assert.ok(hidden.has(a.id) && hidden.has(c.id));
});
t("same event page URL is enough even when titles diverge", () => {
  const url = "https://www.nycforfree.co/events/porcelanosa-christmas-campaign";
  assert.ok(isDuplicate(ev("Holiday Porcelanosa Christmas Campaign", { url, local_time: "10:00" }), ev("Holiday Porcelanosa Your Home Away From Home", { url, local_time: "10:00" })));
});
t("truncated and date-stamped variants of one show", () => {
  const base = { local_date: "2026-12-09", local_time: null, venue_name: "Littlefield", borough: "Brooklyn" };
  const { hidden } = findDuplicates([
    ev("Grown adults take the stage", base), ev("Grown adults take the stage t…", base), ev("WED DECEMBER 9th! Grown adults take the stage t...", base),
  ]);
  assert.equal(hidden.size, 2);
});
t("cross-source with one side missing venue and borough", () => {
  assert.ok(isDuplicate(
    ev("Holiday Nostalgia Rides 2026", { local_time: "10:00", venue_name: "2 Av–Houston St", borough: "Brooklyn" }),
    ev("Holiday Nostalgia Train Rides", { local_time: "10:00" }),
  ));
});
t("times within 30 minutes match, further apart do not", () => {
  assert.ok(isDuplicate(ev("Broadway Under The Stars", { local_time: "17:00" }), ev("Broadway Under the Stars", { local_time: "17:30" })));
  assert.ok(!isDuplicate(ev("Broadway Under The Stars", { local_time: "17:00" }), ev("Broadway Under the Stars", { local_time: "19:00" })));
});

// ---------- must NOT match ----------
t("different dates never match", () => {
  assert.ok(!isDuplicate(ev("Organize NYC Fest"), ev("Organize NYC Fest", { local_date: "2026-12-09" })));
});
t("timed vs untimed rows do not match", () => {
  assert.ok(!isDuplicate(ev("Organize NYC Fest"), ev("Organize NYC Fest", { local_time: null })));
});
t("Brooklyn and Manhattan menorah lightings stay separate", () => {
  const base = { local_time: null, borough: "Manhattan" };
  const bk = ev("Brooklyn's largest menorah lighting", { ...base, venue_name: "Grand Army Plaza (Brooklyn)" });
  const mn = ev("Lighting of the world's largest menorah", { ...base, venue_name: "Grand Army Plaza (Manhattan)" });
  assert.ok(!isDuplicate(bk, mn));
  const { groups } = findDuplicates([
    bk, ev("Brooklyn's largest menorah lighting (Grand Army Plaza, Brooklyn)", { ...base, venue_name: "Grand Army Plaza, Brooklyn" }),
    mn, ev("World's largest menorah lighting (Grand Army Plaza, Manhattan)", { ...base, venue_name: "Grand Army Plaza, Manhattan" }),
  ]);
  assert.equal(groups.length, 2);
  for (const g of groups) assert.equal(g.ids.length, 2);
});
t("same brand, different events at the same time", () => {
  assert.ok(!isDuplicate(ev("Holiday Macy's Magical Weekends", { local_time: "10:00", borough: "Manhattan" }), ev("Holiday Macy's Santaland", { local_time: "10:00", borough: "Manhattan" })));
});
t("different classes at one venue and time", () => {
  const base = { local_time: "18:30", venue_name: "Recess Grove", borough: "Brooklyn" };
  assert.ok(!isDuplicate(ev("Beginner Woodshop", base), ev("Felted Portraits: Painting with Wool", base)));
});
t("loose rule needs an exact time and the same borough", () => {
  assert.ok(!isDuplicate(ev("Aerie Flagship Grand Opening", { local_time: "12:00", borough: "Manhattan" }), ev("Aerie Flatiron NYC Store Opening", { local_time: "12:00", borough: "Brooklyn" })));
  assert.ok(!isDuplicate(ev("Aerie Flagship Grand Opening", { local_time: "12:00" }), ev("Aerie Flatiron NYC Store Opening", { local_time: "12:15" })));
});
t("different venues disagree", () => {
  assert.ok(!placesAgree({ venue_name: "Littlefield" }, { venue_name: "Pioneer Works" }));
  assert.ok(placesAgree({ venue_name: "Sunglass Hut (SoHo)" }, { venue_name: "Sunglass Hut SoHo" }));
});
t("unrelated pop-ups at the same time and borough stay apart", () => {
  const base = { local_date: "2026-12-12", local_time: "10:00", borough: "Manhattan" };
  const { hidden } = findDuplicates([
    ev("Beauty Kishmish NYC Pop-Up", { ...base, venue_name: "Beauty Kishmish NYC Pop-Up" }), ev("KO\u2019LLECTION Holiday Pop Up", base),
    ev("The Art of the Nail Pop-Up", base), ev("Valentino Beauty x Rolling Stone Pop-Up", base),
  ]);
  assert.equal(hidden.size, 0);
});
t("event id in the query or fragment keeps two classes on one booking site apart", () => {
  const base = { local_time: null, venue_name: "Textile Arts Center", borough: "Brooklyn" };
  const u = "https://campscui.active.com/orgs/TextileArtsCenter#/selectSessions/3833437/filter/session=";
  assert.ok(!isDuplicate(ev("After Workshop Embroidery", { ...base, url: u + "71412446" }), ev("After Workshop Hand Quilting", { ...base, url: u + "71858140" })));
  const lf = "https://littlefieldnyc.com/event/?wfea_eb_id=2003588724811";
  assert.ok(isDuplicate(ev("PUNDERDOME: Comedy PUN-SLAM", { url: lf }), ev("Tonight at Littlefield", { url: lf })));
});
t("one-word titles must match exactly", () => {
  assert.ok(!isDuplicate(ev("Light it!"), ev("Light Show")));
});

// ---------- display title prefix ----------
const nf = (slug) => "https://www.nycforfree.co/events/" + slug;
t("strips a category label the URL slug does not have", () => {
  assert.equal(stripCategoryPrefix("Holiday Macy's Santaland", nf("macys-santaland")), "Macy's Santaland");
  assert.equal(stripCategoryPrefix("Food Snoopy Doghouse Box: The Burger King x Peanuts Holiday Table", nf("burger-king-is-bringing-the-iconic-snoopy-doghouse-box-to-life-this-week-in-nyc")), "Snoopy Doghouse Box: The Burger King x Peanuts Holiday Table");
  assert.equal(stripCategoryPrefix("Beauty Kishmish NYC Pop-Up", nf("kishmish-nyc-pop-up")), "Kishmish NYC Pop-Up");
  assert.equal(stripCategoryPrefix("Community Aerie Flatiron NYC Store Opening", nf("aerie-flatiron-nyc-store-opening")), "Aerie Flatiron NYC Store Opening");
  assert.equal(stripCategoryPrefix("Holiday Fifth Avenue Holiday Open Streets", nf("fifth-avenue-holiday-open-streets-3971")), "Fifth Avenue Holiday Open Streets");
});
t("keeps a category word that is part of the real name", () => {
  assert.equal(stripCategoryPrefix("Holiday Train Show 2026", nf("new-york-transit-museum-holiday-train-show-2026")), "Holiday Train Show 2026");
  assert.equal(stripCategoryPrefix("Holiday Under the Stars: Columbus Circle 2026", nf("holiday-under-the-stars-columbus-circle-2026")), "Holiday Under the Stars: Columbus Circle 2026");
  assert.equal(stripCategoryPrefix("Holiday Movie Nights @ Wollman Rink", nf("holiday-movie-nights-wollman-rink")), "Holiday Movie Nights @ Wollman Rink");
  assert.equal(stripCategoryPrefix("Holiday at TOM FORD Beauty (Soleil Neige collection)", nf("tom-ford-beauty-holiday")), "Holiday at TOM FORD Beauty (Soleil Neige collection)");
  assert.equal(stripCategoryPrefix("Valentino Beauty x Rolling Stone Pop-Up", nf("valentino-beauty-x-rolling-stone-pop-up")), "Valentino Beauty x Rolling Stone Pop-Up");
  assert.equal(stripCategoryPrefix("Holiday Macy's Santaland", null), "Holiday Macy's Santaland");
});

console.log(`ok ${n} tests`);
