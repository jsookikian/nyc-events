// Pure normalization helpers: timezone, price tier, categories, address.

const TZ_PARTS = ["year", "month", "day", "hour", "minute", "second"];

function partsInTz(date, tz) {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: tz, hourCycle: "h23",
    year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", second: "2-digit",
  });
  const o = {};
  for (const p of f.formatToParts(date)) if (TZ_PARTS.includes(p.type)) o[p.type] = Number(p.value);
  return o;
}

// "2026-11-24T18:00" (floating, no offset) in `tz` -> UTC Date. Two-pass offset fix handles DST.
export function localToUtc(local, tz) {
  const m = local.match(/^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?$/);
  if (!m) return null;
  const [y, mo, d, h = 0, mi = 0, s = 0] = m.slice(1).map((v) => (v === undefined ? 0 : Number(v)));
  const wall = Date.UTC(y, mo - 1, d, h, mi, s);
  let guess = wall;
  for (let i = 0; i < 2; i++) {
    const p = partsInTz(new Date(guess), tz);
    const asUtc = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
    guess += wall - asUtc;
  }
  return new Date(guess);
}

// Any schema.org startDate -> { startsAt: Date, localDate: 'YYYY-MM-DD', localTime: 'HH:MM'|null, allDay }
export function parseStart(startDate, tz) {
  const s = String(startDate).trim();
  const hasZone = /(Z|[+-]\d{2}:?\d{2})$/.test(s);
  const dateOnly = /^\d{4}-\d{2}-\d{2}$/.test(s);
  let date;
  if (hasZone) date = new Date(s);
  else date = localToUtc(s, tz);
  if (!date || isNaN(date.getTime())) return null;
  const p = partsInTz(date, tz);
  const pad = (n) => String(n).padStart(2, "0");
  return {
    startsAt: date,
    localDate: `${p.year}-${pad(p.month)}-${pad(p.day)}`,
    localTime: dateOnly ? null : `${pad(p.hour)}:${pad(p.minute)}`,
    allDay: dateOnly,
  };
}

export function priceFromOffers(offers) {
  const list = Array.isArray(offers) ? offers : offers ? [offers] : [];
  const nums = list
    .map((o) => (o && o.price != null && o.price !== "" ? Number(String(o.price).replace(/[^0-9.]/g, "")) : NaN))
    .filter((n) => Number.isFinite(n));
  if (!nums.length) return { tier: "unlisted", min: null, max: null };
  const min = Math.min(...nums);
  const max = Math.max(...nums);
  return { tier: max === 0 ? "free" : "paid", min, max };
}

export function addressOf(location) {
  const a = location && location.address;
  if (!a) return null;
  if (typeof a === "string") return a;
  const parts = [a.streetAddress, a.addressLocality, a.addressRegion, a.postalCode].filter(Boolean);
  return parts.length ? parts.join(", ") : null;
}

export function addressKey(addr) {
  return addr ? addr.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim() : null;
}

// Cheap deterministic category hints from title/description; the LLM classifier (later stage)
// handles what this misses. Slugs must exist in nycev_categories.
const RULES = [
  [/woodwork|woodshop|carpentry|joinery/i, "diy/woodworking"],
  [/sew|textile|knit|crochet|weav|embroider|fiber/i, "diy/textiles"],
  [/ceramic|pottery|clay/i, "diy/ceramics"],
  [/\b(craft|diy|make)\b/i, "diy/craft"],
  [/paint|draw|sketch|illustrat|watercolor/i, "arts/drawing-painting"],
  [/writing|poetry|zine|journal/i, "arts/writing"],
  [/jam|open mic/i, "music/jam"],
  [/concert|live music|band|jazz|dj\b|singer|choir/i, "music/live"],
  [/comedy|stand-?up|improv/i, "comedy"],
  [/lecture|talk|panel|reading|discussion/i, "learning/lecture"],
  [/repair|fix-?it|mend/i, "repair"],
  // Slugs below come from lib/categories.js (synced on every tick).
  [/holiday|christmas|hanukkah|menorah|santa|tree lighting|new year|kwanzaa/i, "holiday"],
  [/greenmarket|farmers'? market|flea|makers mart|holiday market|night market|food fair/i, "food/markets"],
  [/pop-?up|activation|store opening|grand opening/i, "shopping"],
  [/screening|film|movie|cinema/i, "arts/film"],
  [/exhibition|on view|gallery opening/i, "arts/exhibitions"],
  [/\b(kids?|children|family|toddler|teen)\b/i, "family"],
  [/\b(tour|walk|birding|nature walk)\b/i, "learning/tour"],
  [/tennis|skating|yoga|running|\brun\b|fitness|bike ride|sports/i, "outdoors/sports"],
  [/volunteer|clean-?up|corps/i, "community/volunteer"],
];

export function categoriesFor(text, defaults) {
  const found = new Set();
  for (const [re, slug] of RULES) if (re.test(text)) found.add(slug);
  if (!found.size && defaults) for (const d of String(defaults).split(",")) if (d.trim()) found.add(d.trim());
  if (!found.size) found.add("other");
  return [...found];
}

// Publish gate: valid date and a link. A missing price is NOT a reason to hold an event back: it
// publishes with price_tier 'unlisted' and the UI shows "Price not listed".
export function statusFor({ startsAt, url }) {
  return startsAt && url ? "published" : "pending";
}

// Many sources' JSON-LD descriptions are templated: "<Title> — a <kind> class at <Venue>, <venue blurb>,
// taught by <Name>." The venue blurb is boilerplate (and made every event look like woodworking), so we
// keep only the part that varies. Returns { summary, kind } where kind is the class-type phrase.
export function describe(name, description, venue) {
  if (!description) return { summary: null, kind: "" };
  let d = String(description).trim();
  const lead = `${name} — `;
  if (d.startsWith(lead)) d = d.slice(lead.length);
  const teacher = (d.match(/taught by ([^.]+?)\.?$/i) || [])[1] || null;
  let kind = d;
  if (venue) {
    const i = d.indexOf(` at ${venue}`);
    if (i >= 0) kind = d.slice(0, i);
  }
  kind = kind.replace(/\s*,?\s*taught by .*/i, "").trim();
  // Sources sometimes template a placeholder type ("a other class"); drop it instead of showing it.
  if (/^an? (other|misc\w*|n\/a)\b/i.test(kind)) kind = "";
  const head = kind || "Class";
  const cap = head.charAt(0).toUpperCase() + head.slice(1);
  const summary = (teacher ? `${cap}, taught by ${teacher}` : cap).slice(0, 160);
  return { summary, kind: head };
}

// A series is the same source + the same normalized title. Bracketed format suffixes stay part of the key
// ("Hardwood serving board [date night]" is a different offering from "[regular format]").
export function seriesKey(title) {
  return String(title).toLowerCase().replace(/[^a-z0-9]+/g, " ").trim().slice(0, 200);
}

// True when the link's host is neither a listed allowed host nor a subdomain of one.
export function isExternalLink(host, allowedHosts) {
  if (!host) return false;
  return !allowedHosts.some((h) => host === h || host.endsWith("." + h));
}

export function linkHost(url) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch (_) {
    return null;
  }
}

// ---- images (hotlinked: we store only the URL, never the bytes) -----------------------------------------
// schema.org `image` may be a string, an array, or an ImageObject.
export function imageFromJsonLd(img) {
  const first = Array.isArray(img) ? img[0] : img;
  if (!first) return null;
  if (typeof first === "string") return first;
  if (typeof first === "object") {
    if (typeof first.url === "string") return first.url;
    if (typeof first.contentUrl === "string") return first.contentUrl;
  }
  return null;
}

// Scraped image URLs are untrusted: https only, no credentials, no IP literals or localhost, optional
// per-source host allowlist, bounded length. Returns a clean URL or null.
export function cleanImageUrl(u, allowedHosts = []) {
  if (typeof u !== "string") return null;
  let x;
  try {
    x = new URL(u.trim());
  } catch (_) {
    return null;
  }
  if (x.protocol !== "https:" || x.username || x.password) return null;
  const host = x.hostname.toLowerCase();
  if (host === "localhost" || host.includes(":") || /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return null;
  if (allowedHosts.length && !allowedHosts.some((h) => host === h || host.endsWith("." + h))) return null;
  x.hash = "";
  const out = x.toString();
  return out.length <= 1000 ? out : null;
}
