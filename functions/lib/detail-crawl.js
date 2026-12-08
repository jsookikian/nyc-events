// Event-page crawl: for sites whose listing has no dates but whose per-event pages carry a JSON-LD Event
// (Popup Atlas). The source url is a sitemap (or any page); every same-origin URL in it whose path contains the
// source's detail_path is fetched and its JSON-LD Events are read. No model call. The user approved fetching
// every event page daily for such sources (decisions.md Q51).
import { extractJsonLdEvents } from "./jsonld.js";

// <loc>…</loc> entries (sitemap) or href/url values (HTML, JSON-LD ItemList) on the same origin whose path
// contains detailPath. Deduped, in page order.
export function detailUrls(text, baseUrl, detailPath, max = 300) {
  const origin = new URL(baseUrl).origin;
  const seen = new Set();
  const re = /<loc>\s*([^<\s]+)\s*<\/loc>|(?:href=|"url":\s*)"([^"]+)"/g;
  let m;
  while ((m = re.exec(String(text || ""))) && seen.size < max) {
    let u;
    try {
      u = new URL((m[1] || m[2]).replace(/&amp;/g, "&"), origin);
    } catch (_) {
      continue;
    }
    if (u.origin !== origin || !u.pathname.includes(detailPath)) continue;
    u.hash = "";
    seen.add(u.toString());
  }
  return [...seen];
}

// Fetch pages with a few workers until done or the deadline passes. fetchText(url) -> html (throws on failure).
// complete = every URL was fetched (a failed page counts as fetched, but is reported in `failed`).
export async function crawlDetails(fetchText, urls, { concurrency = 12, deadlineMs = 5000, now = () => Date.now() } = {}) {
  const stopAt = now() + deadlineMs;
  const events = [];
  let next = 0;
  let failed = 0;
  let done = 0;
  const worker = async () => {
    while (next < urls.length && now() < stopAt) {
      const u = urls[next++];
      try {
        for (const e of extractJsonLdEvents(await fetchText(u))) events.push({ ...e, url: e.url || u });
      } catch (_) {
        failed++;
      }
      done++;
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, urls.length) }, worker));
  return { events, fetched: done, failed, complete: done === urls.length };
}
