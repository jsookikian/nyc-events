// Squarespace events collections via <collection>?format=json: one request, no model. Items come out in the
// JSON-LD Event shape so they go through the JSON-LD ingest path unchanged.
import { decodeEntities } from "./tribe.js";

const SMALL = new Set(["a", "an", "and", "at", "by", "for", "in", "of", "on", "or", "the", "to", "with", "x", "vs"]);
const ACRONYMS = new Map(
  ["NYC", "NY", "NJ", "DJ", "HBO", "NYBG", "UGG", "MoMA", "USA", "UK", "TV", "LES", "UES", "UWS", "NBA", "NFL", "MLB", "NHL", "NBC", "CBS", "ABC", "ESPN", "AI", "VIP", "LGBTQ", "BBQ", "BAM", "MTA", "ICP", "IFC", "DUMBO", "SoHo", "NoHo", "NoMad", "BTS", "KAWS", "LEGO", "IKEA", "AMC", "IMAX", "PS"]
    .map((a) => [a.toUpperCase(), a]),
);

// Some sites write every title in capitals ("VELENCI HOLIDAY POP-UP, NYC"). Title-case it, keeping known acronyms
// (NYC, HBO, MoMA) and tokens with digits (PS1, 35TH stays readable as 35th); drop a trailing ", NYC" (the whole feed
// is NYC). Titles that are not mostly capitals are left alone.
export function tidyTitle(t) {
  let s = String(t || "").replace(/[,\s]*\bNYC\s*$/i, "").trim() || String(t || "").trim();
  const letters = s.replace(/[^A-Za-z]/g, "");
  if (letters.length < 4 || letters.replace(/[^A-Z]/g, "").length / letters.length < 0.8) return s;
  let first = true;
  s = s.replace(/[A-Za-z0-9][A-Za-z0-9']*/g, (w) => {
    const upper = w.toUpperCase();
    const lower = w.toLowerCase();
    let out;
    if (ACRONYMS.has(upper)) out = ACRONYMS.get(upper);
    else if (/\d/.test(w)) out = /^\d+(st|nd|rd|th)$/i.test(w) ? lower : w;
    else if (!first && SMALL.has(lower)) out = lower;
    else out = lower.charAt(0).toUpperCase() + lower.slice(1);
    first = false;
    return out;
  });
  return s;
}

// One item of <collection>?format=json (`upcoming` array: epoch-ms start/end, structured location, image).
export function mapSquarespaceItem(item, origin) {
  if (!item || !item.title || !Number.isFinite(item.startDate)) return null;
  const loc = item.location || {};
  const address = [loc.addressLine1, loc.addressLine2].map((x) => String(x || "").trim()).filter(Boolean).join(", ");
  const venue = loc.addressTitle ? decodeEntities(loc.addressTitle).trim() : "";
  let url;
  try {
    url = item.fullUrl ? new URL(item.fullUrl, origin).toString() : undefined;
  } catch (_) {}
  return {
    "@type": "Event",
    "@id": url || `sqs:${item.id}`,
    name: tidyTitle(decodeEntities(item.title)),
    startDate: new Date(item.startDate).toISOString(),
    endDate: Number.isFinite(item.endDate) ? new Date(item.endDate).toISOString() : undefined,
    url,
    image: typeof item.assetUrl === "string" && item.assetUrl.startsWith("https:") ? item.assetUrl : undefined,
    location: venue || address ? { name: venue || undefined, address: address || undefined } : undefined,
  };
}

// <collection>?format=json -> JSON-LD-shaped events. fetchJson(url) -> parsed body; injected for tests.
// robots.txt Disallows ?format=json on many Squarespace sites; the user chose to read it anyway (decisions.md Q50).
export async function fetchSquarespaceEvents(fetchJson, collectionUrl) {
  const u = new URL(collectionUrl);
  u.searchParams.set("format", "json");
  const body = await fetchJson(u.toString());
  const items = Array.isArray(body && body.upcoming) ? body.upcoming : [];
  return items.map((it) => mapSquarespaceItem(it, u.origin)).filter(Boolean);
}
