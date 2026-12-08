// Duplicate detection for the feed. The same real-world event often arrives more than once: from two sources
// (The Skint and NYC for Free both list a tree lighting), or from one LLM-text source whose overlapping chunks
// re-extract a card under a slightly different title. Nothing is deleted: the feed keeps one canonical row per
// group and leaves the rest out of its results (query time, so it is always consistent across sources).
//
// Two rows are the same event when they share local_date, their times agree (both unset, or within
// TIME_SLACK_MIN), their places do not disagree, and their titles match (same event URL, or normalized
// token-set containment). Pure functions only; tested in tests/dedupe.test.mjs.

const TIME_SLACK_MIN = 30;

// Category labels some sources glue onto the front of a card title ("Holiday Macy's Santaland").
export const CATEGORY_WORDS = [
  "holiday", "holidays", "food", "drink", "drinks", "beauty", "community", "fashion", "pet", "pets", "art", "arts",
  "music", "fitness", "wellness", "family", "kids", "shopping", "tech", "film", "sports", "comedy", "culture",
  "theater", "theatre", "dance", "books", "outdoors", "nightlife", "lifestyle", "home", "health", "gaming", "travel",
];
const CATEGORY_SET = new Set(CATEGORY_WORDS);

const STOP = new Set([
  "a", "an", "the", "and", "or", "of", "at", "in", "on", "with", "for", "to", "by", "from", "x", "vs",
  "nyc", "ny", "new", "york", "city", "is", "this", "its", "our", "your", "pop", "up", "popup",
]);
// Words that say what kind of thing an event is, not which one. The loose rule below needs a shared word
// outside this list, so "KO'LLECTION Holiday Pop Up" and "Kishmish Pop-Up" at 10 am stay apart.
const GENERIC = new Set([
  "holiday", "christma", "grand", "opening", "launch", "party", "market", "shop", "store", "show", "night",
  "day", "event", "festival", "fest", "free", "live", "celebration", "experience", "open", "class", "workshop",
]);
const BOROUGH_TOKENS = ["manhattan", "brooklyn", "queens", "bronx", "staten"];

// Lowercase words, apostrophes folded ("Macy's" -> "macys"), everything else non-alphanumeric is a separator.
function words(s) {
  return String(s || "")
    .toLowerCase()
    .normalize("NFKD").replace(/[̀-ͯ]/g, "")
    .replace(/['‘’`]/g, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

// Crude plural fold so "tree"/"trees" and "ride"/"rides" compare equal; leaves short words and -ss alone.
function stem(w) {
  if (w.length > 3 && w.endsWith("s") && !w.endsWith("ss")) return w.slice(0, -1);
  return w;
}

// Normalized token set used for matching: no leading category word, no stop words, no years, no 1-char crumbs
// (a truncated "take the stage t..." leaves a lone "t").
export function titleTokens(title) {
  let w = words(title);
  if (w.length > 1 && CATEGORY_SET.has(w[0])) w = w.slice(1);
  const out = new Set();
  for (const t of w) {
    if (t.length < 2 || STOP.has(t) || /^(19|20)\d\d$/.test(t)) continue;
    out.add(stem(t));
  }
  return out;
}

// Share of the smaller set found in the larger one (token-set containment) plus the raw overlap.
export function tokenOverlap(a, b) {
  let shared = 0;
  for (const t of a) if (b.has(t)) shared++;
  const min = Math.min(a.size, b.size);
  return { shared, ratio: min ? shared / min : 0 };
}

function minutes(t) {
  const m = /^(\d{1,2}):(\d{2})/.exec(t || "");
  return m ? Number(m[1]) * 60 + Number(m[2]) : null;
}

// Borough names mentioned in a piece of text.
function boroughsIn(text) {
  const w = new Set(words(text).map(stem));
  return BOROUGH_TOKENS.filter((b) => w.has(b));
}

// Places "disagree" only on positive evidence. Venue names are compared first (geocoded boroughs are sometimes
// wrong: "Chelsea Triangle" came back as Brooklyn); a venue naming one borough against one naming another is a
// conflict ("Grand Army Plaza (Brooklyn)" vs "(Manhattan)"). Without two venues, fall back to the borough column.
export function placesAgree(a, b) {
  const va = a.venue_name && String(a.venue_name).trim();
  const vb = b.venue_name && String(b.venue_name).trim();
  if (va && vb) {
    const ba = boroughsIn(va), bb = boroughsIn(vb);
    if (ba.length && bb.length && !ba.some((x) => bb.includes(x))) return false;
    const ta = titleTokens(va), tb = titleTokens(vb);
    if (!ta.size || !tb.size) return true;
    return tokenOverlap(ta, tb).ratio >= 0.5;
  }
  if (a.borough && b.borough) return a.borough === b.borough;
  return true;
}

function sameEventUrl(a, b) {
  if (!a.url || !b.url) return false;
  // Query and fragment stay: some sites identify the event there (?wfea_eb_id=..., #.../session=...).
  const norm = (u) => String(u).trim().replace(/^https?:\/\/(www\.)?/i, "").replace(/\/+(?=$|[?#])/, "").toLowerCase();
  const x = norm(a.url), y = norm(b.url);
  // A bare host or a top-level listing page is not specific enough to identify one event.
  return x === y && (x.split(/[?#]/)[0].split("/").filter(Boolean).length >= 3 || /[?#]./.test(x));
}

// The pairwise rule. Rows need local_date, local_time, title, and optionally venue_name, borough, url.
export function isDuplicate(a, b) {
  if (a.local_date !== b.local_date) return false;
  const ma = minutes(a.local_time), mb = minutes(b.local_time);
  if ((ma === null) !== (mb === null)) return false;
  if (ma !== null && Math.abs(ma - mb) > TIME_SLACK_MIN) return false;
  if (!placesAgree(a, b)) return false;

  const ta = titleTokens(a.title), tb = titleTokens(b.title);
  // Titles naming different boroughs are different events (two "world's largest menorah" lightings).
  const ba = boroughsIn(a.title + " " + (a.venue_name || "")), bb = boroughsIn(b.title + " " + (b.venue_name || ""));
  if (ba.length && bb.length && !ba.some((x) => bb.includes(x))) return false;

  if (sameEventUrl(a, b)) return true;
  if (!ta.size || !tb.size) return false;
  const { shared, ratio } = tokenOverlap(ta, tb);
  if (Math.min(ta.size, tb.size) === 1) return ratio === 1 && ta.size === tb.size;
  if (ratio >= 0.75 && shared >= 2) return true;
  // Looser for an exact, stated start time in the same borough: "Aerie Flatiron NYC Store Opening" and
  // "Aerie Flagship Grand Opening" at noon share only {aerie, opening}.
  if (!(ratio >= 0.5 && shared >= 2 && ma !== null && ma === mb && !!a.borough && a.borough === b.borough)) return false;
  for (const t of ta) if (tb.has(t) && !GENERIC.has(t)) return true;
  return false;
}

// Higher is a better row to show: a place, a map pin, a picture and a stated price beat a bare listing.
export function completeness(r) {
  return (r.venue_name ? 4 : 0) + (r.lat != null && r.lng != null ? 4 : 0) + (r.image_url ? 2 : 0)
    + (r.price_tier && r.price_tier !== "unlisted" ? 1 : 0) + (r.summary ? 1 : 0) + (r.address ? 1 : 0);
}

function better(a, b) {
  const d = completeness(b) - completeness(a);
  if (d) return d > 0 ? b : a;
  // A title without a glued-on category word, then the shorter title (truncation and prefixes make titles longer).
  const pa = hasCategoryPrefix(a.title), pb = hasCategoryPrefix(b.title);
  if (pa !== pb) return pa ? b : a;
  const la = String(a.title || "").length, lb = String(b.title || "").length;
  if (la !== lb) return lb < la ? b : a;
  return String(b.id) < String(a.id) ? b : a;
}

// Groups rows into duplicate clusters (transitively, per local_date) and picks one canonical row per cluster.
// Returns { hidden: Set(ids of non-canonical rows), groups: [{ keep, ids }] for clusters of 2+ }.
export function findDuplicates(rows) {
  const byDate = new Map();
  for (const r of rows) {
    if (!byDate.has(r.local_date)) byDate.set(r.local_date, []);
    byDate.get(r.local_date).push(r);
  }
  const hidden = new Set();
  const groups = [];
  for (const list of byDate.values()) {
    const parent = list.map((_, i) => i);
    const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        if (find(i) !== find(j) && isDuplicate(list[i], list[j])) parent[find(j)] = find(i);
      }
    }
    const clusters = new Map();
    for (let i = 0; i < list.length; i++) {
      const root = find(i);
      if (!clusters.has(root)) clusters.set(root, []);
      clusters.get(root).push(list[i]);
    }
    for (const members of clusters.values()) {
      if (members.length < 2) continue;
      const keep = members.reduce(better);
      for (const m of members) if (m !== keep) hidden.add(m.id);
      groups.push({ keep: keep.id, ids: members.map((m) => m.id) });
    }
  }
  return { hidden, groups };
}

// ---- display titles ------------------------------------------------------------------------------------

export function hasCategoryPrefix(title) {
  const m = /^\s*([A-Za-z]+)\s+\S/.exec(String(title || ""));
  return !!m && CATEGORY_SET.has(m[1].toLowerCase());
}

// Some sources' cards put a category label right before the title, and the extractor reads it as part of the
// title ("Holiday Macy's Santaland"). The event page's URL slug tells a label from a real first word: strip the
// word only when the slug does not contain it together with the word after it ("holiday-train-show" keeps
// "Holiday Train Show 2026"). Titles continuing in lower case ("Holiday at TOM FORD Beauty") are left alone.
export function stripCategoryPrefix(title, url) {
  const t = String(title || "");
  const m = /^\s*([A-Za-z]+)\s+(\S.*)$/.exec(t);
  if (!m || !CATEGORY_SET.has(m[1].toLowerCase())) return t;
  const rest = m[2];
  if (!/^[A-Z0-9$"'“‘]/.test(rest)) return t;
  let slug = "";
  try {
    slug = new URL(url).pathname.split("/").filter(Boolean).pop() || "";
  } catch (_) {
    return t;
  }
  if (!slug) return t;
  const slugWords = " " + words(slug.replace(/-/g, " ")).join(" ") + " ";
  const next = words(rest)[0];
  if (next && slugWords.includes(" " + m[1].toLowerCase() + " " + next + " ")) return t;
  return rest;
}
