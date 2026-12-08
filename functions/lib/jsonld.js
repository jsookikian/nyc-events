// Extract schema.org Event objects from JSON-LD <script> blocks. No DOM parser is
// available in functions, so this is a regex over the script tags + JSON.parse.
// Accepts Event subtypes (MusicEvent, TheaterEvent, ...) and events nested in @graph or an ItemList
// (Luma's city page wraps its events in ItemList > ListItem > item).
const EVENT_TYPE = /^(?:\w*Event|Festival)$/;

function isEvent(x) {
  const types = [].concat(x["@type"] || []);
  return types.some((t) => typeof t === "string" && EVENT_TYPE.test(t));
}

export function extractJsonLdEvents(html) {
  const out = [];
  const re = /<script[^>]*type=["']?application\/ld\+json["']?[^>]*>([\s\S]*?)<\/script>/gi;
  let m;
  while ((m = re.exec(html))) {
    let data;
    try {
      data = JSON.parse(m[1]);
    } catch (_) {
      continue;
    }
    const walk = (x, depth) => {
      if (!x || typeof x !== "object" || depth > 4) return;
      if (Array.isArray(x)) return x.forEach((y) => walk(y, depth + 1));
      if (isEvent(x)) {
        if (x.startDate && x.name) out.push({ ...x, "@type": "Event" });
        return;
      }
      if (x["@graph"]) walk(x["@graph"], depth + 1);
      if (x.itemListElement) walk(x.itemListElement, depth + 1);
      if (x.item) walk(x.item, depth + 1);
    };
    walk(data, 0);
  }
  return out;
}

// The payload we hash for change detection: only the event blocks, not the page chrome.
export function eventsPayload(events) {
  return JSON.stringify(events);
}
