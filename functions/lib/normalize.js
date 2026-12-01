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
  if (!nums.length) return { tier: "unknown", min: null, max: null };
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
];

export function categoriesFor(text, defaults) {
  const found = new Set();
  for (const [re, slug] of RULES) if (re.test(text)) found.add(slug);
  if (!found.size && defaults) for (const d of String(defaults).split(",")) if (d.trim()) found.add(d.trim());
  if (!found.size) found.add("other");
  return [...found];
}

// Publish gate: valid date + link + known price tier, else pending for review.
export function statusFor({ startsAt, url, tier }) {
  return startsAt && url && tier !== "unknown" ? "published" : "pending";
}
