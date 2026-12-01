// Extract schema.org Event objects from JSON-LD <script> blocks. No DOM parser is
// available in functions, so this is a regex over the script tags + JSON.parse.
export function extractJsonLdEvents(html) {
  const out = [];
  const re = /<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    let data;
    try {
      data = JSON.parse(m[1]);
    } catch (_) {
      continue;
    }
    const list = Array.isArray(data) ? data : data["@graph"] || [data];
    for (const e of list) {
      if (e && e["@type"] === "Event" && e.startDate && e.name) out.push(e);
    }
  }
  return out;
}

// The payload we hash for change detection: only the event blocks, not the page chrome.
export function eventsPayload(events) {
  return JSON.stringify(events);
}
