// Pure recurrence helpers: validate a small rule shape, expand it into dated
// occurrences, and parse the most common English phrasings. No I/O, no imports.
// Works on calendar dates only (UTC arithmetic on Y-M-D), so DST never moves a
// local date. Turning localDate + localTime into a UTC instant stays with
// parseStart in functions/lib/normalize.js.

const MAX_EXCEPTIONS = 60;
const MAX_SPAN_DAYS = 800;
const ALLOWED_KEYS = new Set([
  "kind", "weekday", "every", "nth", "time", "endTime", "exceptions", "until", "anchor",
]);
const WEEKDAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const DAY_MS = 86400000;
// Day number 3 (1970-01-04) is a Sunday; biweekly-style phases without an anchor count from it.
const EPOCH_SUNDAY = 3;

export const RECURRENCE_PROMPT_HINT = `If the event says it repeats, add "rule" (else null). Shapes, weekday 0=Sunday..6:
{"kind":"weekly","weekday":4,"every":1,"time":"19:00","endTime":null}
{"kind":"monthly_nth","weekday":4,"nth":3,"time":"19:00","endTime":"22:00"}
nth is 1,2,3,4 or -1 (last); every is 1-4 weeks; times are 24h "HH:MM" or null. Optional: "exceptions":["YYYY-MM-DD"], "until":"YYYY-MM-DD".
Examples: "every third Thursday of the month 7-10 pm" = monthly_nth weekday 4 nth 3 time 19:00 endTime 22:00. "every Monday and Thursday" = TWO weekly rules (a list). "first Saturday of each month" = monthly_nth weekday 6 nth 1. "weekly on Tuesdays at 6" = weekly weekday 2 time 18:00.
Use null when unsure, when it is a single date, or when the pattern is not one of these shapes. Never guess.`;

// ---------- calendar helpers ----------

function isPlainObject(v) {
  if (v === null || typeof v !== "object" || Array.isArray(v)) return false;
  const p = Object.getPrototypeOf(v);
  return p === Object.prototype || p === null;
}

// "YYYY-MM-DD" -> day number since 1970-01-01 (UTC), or null if not a real date.
function parseDate(s) {
  if (typeof s !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s);
  if (!m) return null;
  const y = +m[1], mo = +m[2], d = +m[3];
  if (y < 1970 || y > 2200 || mo < 1 || mo > 12 || d < 1) return null;
  const t = Date.UTC(y, mo - 1, d);
  const dt = new Date(t);
  if (dt.getUTCFullYear() !== y || dt.getUTCMonth() !== mo - 1 || dt.getUTCDate() !== d) return null;
  return t / DAY_MS;
}

function pad(n) {
  return String(n).padStart(2, "0");
}

function fromDayNumber(n) {
  const dt = new Date(n * DAY_MS);
  return `${dt.getUTCFullYear()}-${pad(dt.getUTCMonth() + 1)}-${pad(dt.getUTCDate())}`;
}

function weekdayOf(n) {
  return (((n + 4) % 7) + 7) % 7; // 1970-01-01 was a Thursday
}

function validTime(v) {
  if (v === null || v === undefined) return { ok: true, value: null };
  if (typeof v !== "string") return { ok: false };
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(v);
  return m ? { ok: true, value: v } : { ok: false };
}

function isInt(v, min, max) {
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
}

// ---------- validateRule ----------

// Takes untrusted model output; returns a normalized rule or null. Never throws.
export function validateRule(input) {
  try {
    if (!isPlainObject(input)) return null;
    for (const k of Object.keys(input)) if (!ALLOWED_KEYS.has(k)) return null;
    const kind = input.kind;
    if (kind !== "weekly" && kind !== "monthly_nth") return null;
    if (!isInt(input.weekday, 0, 6)) return null;

    const rule = { kind, weekday: input.weekday };
    if (kind === "weekly") {
      if ("nth" in input) return null;
      const every = input.every === undefined ? 1 : input.every;
      if (!isInt(every, 1, 4)) return null;
      rule.every = every;
    } else {
      if ("every" in input || "anchor" in input) return null;
      if (!(isInt(input.nth, 1, 4) || input.nth === -1)) return null;
      rule.nth = input.nth;
    }

    const t = validTime(input.time);
    const e = validTime(input.endTime);
    if (!t.ok || !e.ok) return null;
    if (e.value !== null && t.value === null) return null;
    rule.time = t.value;
    rule.endTime = e.value;

    // anchor: a date the rule fires on; fixes the phase of every>1 weekly rules.
    if (input.anchor !== undefined && input.anchor !== null) {
      const a = parseDate(input.anchor);
      if (a === null || weekdayOf(a) !== rule.weekday) return null;
      if (rule.every > 1) rule.anchor = input.anchor;
    }
    if (input.until !== undefined && input.until !== null) {
      if (parseDate(input.until) === null) return null;
      rule.until = input.until;
    }
    if (input.exceptions !== undefined && input.exceptions !== null) {
      if (!Array.isArray(input.exceptions)) return null;
      const set = new Set();
      for (const x of input.exceptions) {
        if (parseDate(x) === null) return null;
        set.add(x);
      }
      if (set.size > 0) rule.exceptions = [...set].sort().slice(0, MAX_EXCEPTIONS);
    }
    return rule;
  } catch (_) {
    return null;
  }
}

// ---------- expandRule ----------

// `tz` is accepted for API symmetry; expansion is calendar-only so it is unused.
export function expandRule(rule, fromDate, toDate, tz = "America/New_York") {
  void tz;
  try {
    const r = validateRule(rule);
    const from = parseDate(fromDate);
    const to = parseDate(toDate);
    if (!r || from === null || to === null || to < from) return [];
    const end = Math.min(to, from + MAX_SPAN_DAYS);
    const until = r.until ? parseDate(r.until) : Infinity;
    const skip = new Set(r.exceptions || []);
    const anchorN = r.anchor ? parseDate(r.anchor) : null;
    const out = [];
    for (let n = from; n <= end; n++) {
      if (n > until) break;
      if (weekdayOf(n) !== r.weekday) continue;
      if (r.kind === "weekly") {
        if (r.every > 1) {
          const base = anchorN !== null ? anchorN : EPOCH_SUNDAY + r.weekday;
          const weeks = Math.round((n - base) / 7);
          if (((weeks % r.every) + r.every) % r.every !== 0) continue;
        }
      } else {
        const dt = new Date(n * DAY_MS);
        const dom = dt.getUTCDate();
        if (r.nth === -1) {
          const dim = new Date(Date.UTC(dt.getUTCFullYear(), dt.getUTCMonth() + 1, 0)).getUTCDate();
          if (dom + 7 <= dim) continue;
        } else if (Math.floor((dom - 1) / 7) + 1 !== r.nth) {
          continue;
        }
      }
      const localDate = fromDayNumber(n);
      if (skip.has(localDate)) continue;
      out.push({ localDate, localTime: r.time });
    }
    return out;
  } catch (_) {
    return [];
  }
}

// ---------- ruleKey / describeRule ----------

// Series identity: weekday and cadence only, so a time change keeps the series.
export function ruleKey(rule) {
  const r = validateRule(rule);
  if (!r) return "";
  if (r.kind === "weekly") {
    return `weekly:${r.weekday}:${r.every}` + (r.anchor ? `@${r.anchor}` : "");
  }
  return `monthly_nth:${r.weekday}:${r.nth}`;
}

function fmtTime(t) {
  const h = +t.slice(0, 2);
  const h12 = h % 12 === 0 ? 12 : h % 12;
  return `${h12}:${t.slice(3)} ${h < 12 ? "AM" : "PM"}`;
}

export function describeRule(rule) {
  const r = validateRule(rule);
  if (!r) return "";
  const day = WEEKDAY_NAMES[r.weekday];
  let s;
  if (r.kind === "weekly") {
    s = r.every === 1 ? `Every ${day}` : `Every ${r.every} weeks on ${day}`;
  } else {
    const ord = { 1: "1st", 2: "2nd", 3: "3rd", 4: "4th", [-1]: "last" }[r.nth];
    s = `Every ${ord} ${day}`;
  }
  if (r.time) s += `, ${fmtTime(r.time)}` + (r.endTime ? `-${fmtTime(r.endTime)}` : "");
  if (r.until) s += ` (until ${r.until})`;
  return s;
}

// ---------- parseRecurrenceFallback ----------

const WD_RE = "(sunday|monday|tuesday|wednesday|thursday|friday|saturday)";
const ORD_RE = "(first|second|third|fourth|last|1st|2nd|3rd|4th)";
const ORD_VAL = { first: 1, "1st": 1, second: 2, "2nd": 2, third: 3, "3rd": 3, fourth: 4, "4th": 4, last: -1 };
const WD_VAL = Object.fromEntries(WEEKDAY_NAMES.map((n, i) => [n.toLowerCase(), i]));
const REFUSE_RE =
  /\b(every other|bi-?weekly|fortnight|every \d+ weeks?|every (two|three|four) weeks?|alternate|alternating|except|unless|excluding|fifth|5th|daily|every day|weekdays?|weekends?|monthly|quarterly|annual|yearly|twice|once a|times a|biannual|tbd|varies|irregular)\b/;

function to24(h, mer) {
  if (mer === "am") return h === 12 ? 0 : h;
  return h === 12 ? 12 : h + 12;
}
const hhmm = (mins) => `${pad(Math.floor(mins / 60))}:${pad(mins % 60)}`;
const NO_TIME = { time: null, endTime: null };

function parseTimes(t) {
  // Range with a closing meridiem: "7-10 pm", "7:00-10:00 pm", "7pm-10pm".
  let m = /\b(\d{1,2})(?::([0-5]\d))?\s*(am|pm)?\s*(?:-|–|—|to|until)\s*(\d{1,2})(?::([0-5]\d))?\s*(am|pm)\b/.exec(t);
  if (m) {
    const h1 = +m[1], h2 = +m[4];
    if (h1 < 1 || h1 > 12 || h2 < 1 || h2 > 12) return NO_TIME;
    const endMer = m[6];
    const end = to24(h2, endMer) * 60 + +(m[5] || 0);
    let start = to24(h1, m[3] || endMer) * 60 + +(m[2] || 0);
    // "11-2 pm": inherited meridiem puts start after end, so start is the other half of the day.
    if (!m[3] && start >= end) start = to24(h1, endMer === "pm" ? "am" : "pm") * 60 + +(m[2] || 0);
    if (start >= end) return NO_TIME;
    return { time: hhmm(start), endTime: hhmm(end) };
  }
  m = /\b(\d{1,2})(?::([0-5]\d))?\s*(am|pm)\b/.exec(t);
  if (m && +m[1] >= 1 && +m[1] <= 12) {
    return { time: hhmm(to24(+m[1], m[3]) * 60 + +(m[2] || 0)), endTime: null };
  }
  // 24h clock only when unambiguous (some hour >= 13).
  m = /\b([01]?\d|2[0-3]):([0-5]\d)\s*(?:-|–|—|to)\s*([01]?\d|2[0-3]):([0-5]\d)\b/.exec(t);
  if (m) {
    const a = +m[1] * 60 + +m[2], b = +m[3] * 60 + +m[4];
    if ((+m[1] >= 13 || +m[3] >= 13) && a < b) return { time: hhmm(a), endTime: hhmm(b) };
  }
  return NO_TIME;
}

// Best-effort, deterministic, conservative: returns [] when unsure.
export function parseRecurrenceFallback(text) {
  try {
    if (typeof text !== "string" || text.length === 0 || text.length > 500) return [];
    const t = text
      .toLowerCase()
      .replace(/\b([ap])\.\s?m\.?/g, "$1m")
      .replace(/\s+/g, " ");

    if (REFUSE_RE.test(t)) return [];
    if (new RegExp(`${WD_RE}s?\\s*(-|–|—|to|through|thru)\\s*${WD_RE}`).test(t)) return [];

    const { time, endTime } = parseTimes(t);
    const rules = [];
    const seen = new Set();
    const push = (rule) => {
      const k = `${rule.kind}:${rule.weekday}:${rule.nth ?? rule.every}`;
      if (!seen.has(k)) {
        seen.add(k);
        rules.push(rule);
      }
    };

    // monthly: "1st and 3rd Saturdays", "every third Thursday", "last Friday of the month"
    const monthly = new RegExp(`${ORD_RE}((?:\\s*(?:,|and|&)\\s*(?:and\\s+)?${ORD_RE})*)\\s+${WD_RE}s?\\b`, "g");
    let m;
    let monthlyHit = false;
    while ((m = monthly.exec(t))) {
      monthlyHit = true;
      const ords = [m[1], ...(m[2].match(new RegExp(ORD_RE, "g")) || [])];
      for (const o of ords) {
        push({ kind: "monthly_nth", weekday: WD_VAL[m[4]], nth: ORD_VAL[o], time, endTime });
      }
    }
    if (monthlyHit) return rules.map(validateRule).filter(Boolean);
    // An ordinal we could not pair with a weekday means the phrasing is not understood.
    if (new RegExp(`\\b${ORD_RE}\\b`).test(t)) return [];

    // weekly: "every Tuesday", "every Monday and Thursday", "weekly on Mondays", "on Tuesdays"
    const wdList = `${WD_RE}s?(?:\\s*(?:,|and|&)\\s*(?:and\\s+)?${WD_RE}s?)*`;
    const weekly = new RegExp(`\\b(every|each|weekly(?: on)?|on)\\s+(${wdList})\\b`, "g");
    while ((m = weekly.exec(t))) {
      // A bare "on Thursday" is one date; "on Thursdays" is a pattern.
      if (m[1] === "on" && !new RegExp(`${WD_RE}s\\b`).test(m[2])) continue;
      for (const n of m[2].match(new RegExp(WD_RE, "g")) || []) {
        push({ kind: "weekly", weekday: WD_VAL[n], every: 1, time, endTime });
      }
    }
    return rules.map(validateRule).filter(Boolean);
  } catch (_) {
    return [];
  }
}
