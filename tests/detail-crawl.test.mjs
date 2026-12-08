import assert from "node:assert/strict";
import { detailUrls, crawlDetails } from "../functions/lib/detail-crawl.js";

let pass = 0;
const t = async (name, fn) => { await fn(); pass++; console.log("ok -", name); };

await t("detailUrls: sitemap <loc>, same origin, path filter, dedupe", () => {
  const xml = `<urlset><url><loc>https://popupatlas.com/</loc></url>
    <url><loc>https://popupatlas.com/event/a-1</loc></url><url><loc> https://popupatlas.com/event/b-2 </loc></url>
    <url><loc>https://popupatlas.com/event/a-1</loc></url><url><loc>https://evil.com/event/x</loc></url>
    <url><loc>https://popupatlas.com/events/today</loc></url></urlset>`;
  assert.deepEqual(detailUrls(xml, "https://popupatlas.com/sitemap.xml", "/event/"), [
    "https://popupatlas.com/event/a-1", "https://popupatlas.com/event/b-2",
  ]);
});
await t("detailUrls: href and JSON-LD url values; max cap", () => {
  const html = `<a href="/event/x">x</a> {"url":"https://popupatlas.com/event/y"} <a href="/event/z#top">z</a>`;
  assert.deepEqual(detailUrls(html, "https://popupatlas.com/", "/event/"), [
    "https://popupatlas.com/event/x", "https://popupatlas.com/event/y", "https://popupatlas.com/event/z",
  ]);
  assert.equal(detailUrls(html, "https://popupatlas.com/", "/event/", 2).length, 2);
});
const page = (name) => `<script type="application/ld+json">${JSON.stringify({ "@type": "Event", name, startDate: "2026-12-10" })}</script>`;
await t("crawlDetails: reads every page, fills url, counts failures", async () => {
  const out = await crawlDetails(async (u) => { if (u.endsWith("bad")) throw new Error("404"); return page(u.slice(-1)); },
    ["https://x/e/a", "https://x/e/b", "https://x/e/bad"], { concurrency: 2 });
  assert.equal(out.complete, true);
  assert.equal(out.failed, 1);
  assert.deepEqual(out.events.map((e) => e.name).sort(), ["a", "b"]);
  assert.equal(out.events.find((e) => e.name === "a").url, "https://x/e/a");
});
await t("crawlDetails: stops at the deadline and reports incomplete", async () => {
  let clock = 0;
  const out = await crawlDetails(async (u) => { clock += 100; return page(u); }, ["1", "2", "3", "4", "5"],
    { concurrency: 1, deadlineMs: 250, now: () => clock });
  assert.equal(out.complete, false);
  assert.equal(out.fetched, 3);
});
console.log(`${pass} passed`);
