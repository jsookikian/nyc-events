import test from "node:test";
import assert from "node:assert/strict";
import {
  validateRule,
  expandRule,
  ruleKey,
  describeRule,
  parseRecurrenceFallback,
  RECURRENCE_PROMPT_HINT,
} from "../functions/lib/recurrence.js";

const monthly = (weekday, nth, extra = {}) => ({ kind: "monthly_nth", weekday, nth, time: "19:00", endTime: null, ...extra });
const weekly = (weekday, every = 1, extra = {}) => ({ kind: "weekly", weekday, every, time: "18:00", endTime: null, ...extra });
const dates = (occ) => occ.map((o) => o.localDate);

// ---------- monthly_nth ----------

test("each nth Thursday across Dec 2026 - Jan 2027", () => {
  // Thursdays: Dec 3,10,17,24,31 and Jan 7,14,21,28.
  const want = { 1: ["2026-12-03", "2027-01-07"], 2: ["2026-12-10", "2027-01-14"], 3: ["2026-12-17", "2027-01-21"], 4: ["2026-12-24", "2027-01-28"], [-1]: ["2026-12-31", "2027-01-28"] };
  for (const nth of [1, 2, 3, 4, -1]) {
    assert.deepEqual(dates(expandRule(monthly(4, nth), "2026-12-01", "2027-01-31")), want[nth], `nth=${nth}`);
  }
});

test("5th-weekday month: last differs from 4th (Dec 2026 has five Tuesdays)", () => {
  assert.deepEqual(dates(expandRule(monthly(2, 4), "2026-12-01", "2026-12-31")), ["2026-12-22"]);
  assert.deepEqual(dates(expandRule(monthly(2, -1), "2026-12-01", "2026-12-31")), ["2026-12-29"]);
});

test("4-weekday month: 4th equals last (Feb 2027 Sundays)", () => {
  assert.deepEqual(dates(expandRule(monthly(0, 4), "2027-02-01", "2027-02-28")), ["2027-02-28"]);
  assert.deepEqual(dates(expandRule(monthly(0, -1), "2027-02-01", "2027-02-28")), ["2027-02-28"]);
});

test("leap February 2028: last Tuesday is the 29th, none in 2027", () => {
  assert.deepEqual(dates(expandRule(monthly(2, -1), "2028-02-01", "2028-02-29")), ["2028-02-29"]);
  assert.deepEqual(dates(expandRule(monthly(2, -1), "2027-02-01", "2027-02-28")), ["2027-02-23"]);
  assert.deepEqual(dates(expandRule(monthly(2, 4), "2028-02-01", "2028-02-29")), ["2028-02-22"]);
});

test("month ends and Dec to Jan boundary for last Friday", () => {
  assert.deepEqual(dates(expandRule(monthly(5, -1), "2026-11-01", "2027-01-31")), ["2026-11-27", "2026-12-25", "2027-01-29"]);
});

test("localTime is carried through; null when no time", () => {
  assert.deepEqual(expandRule(monthly(4, 3), "2026-12-17", "2026-12-17"), [{ localDate: "2026-12-17", localTime: "19:00" }]);
  const r = { kind: "monthly_nth", weekday: 4, nth: 3, time: null, endTime: null };
  assert.equal(expandRule(r, "2026-12-17", "2026-12-17")[0].localTime, null);
});

test("DST does not shift local dates (Nov 1 2026 fall back, Mar 14 2027 spring forward)", () => {
  assert.deepEqual(dates(expandRule(weekly(0), "2026-10-25", "2026-11-08")), ["2026-10-25", "2026-11-01", "2026-11-08"]);
  assert.deepEqual(dates(expandRule(weekly(0), "2027-03-07", "2027-03-21")), ["2027-03-07", "2027-03-14", "2027-03-21"]);
});

// ---------- weekly ----------

test("weekly every 1", () => {
  assert.deepEqual(dates(expandRule(weekly(2), "2026-12-01", "2026-12-31")), ["2026-12-01", "2026-12-08", "2026-12-15", "2026-12-22", "2026-12-29"]);
});

test("weekly every 2 with anchor fixes the phase", () => {
  const r = weekly(2, 2, { anchor: "2026-12-08" });
  assert.deepEqual(dates(expandRule(r, "2026-12-01", "2027-01-12")), ["2026-12-08", "2026-12-22", "2027-01-05"]);
  // Dates before the anchor follow the same phase.
  assert.deepEqual(dates(expandRule(r, "2026-11-20", "2026-12-01")), ["2026-11-24"]);
});

test("weekly every 2 without anchor is stable regardless of the window start", () => {
  const r = weekly(4, 2);
  const a = dates(expandRule(r, "2026-12-01", "2027-02-28"));
  const b = dates(expandRule(r, "2026-12-20", "2027-02-28"));
  assert.ok(a.length >= 5);
  assert.deepEqual(a.filter((d) => d >= "2026-12-20"), b);
  for (let i = 1; i < a.length; i++) {
    assert.equal((Date.parse(a[i]) - Date.parse(a[i - 1])) / 86400000, 14);
  }
});

test("weekly every 4 across the year boundary", () => {
  const r = weekly(1, 4, { anchor: "2026-12-07" });
  assert.deepEqual(dates(expandRule(r, "2026-12-01", "2027-02-28")), ["2026-12-07", "2027-01-04", "2027-02-01", "2027-03-01"].filter((d) => d <= "2027-02-28"));
});

// ---------- exceptions / until / inclusive edges ----------

test("exceptions are skipped", () => {
  const r = monthly(4, 3, { exceptions: ["2026-12-17"] });
  assert.deepEqual(dates(expandRule(r, "2026-12-01", "2027-01-31")), ["2027-01-21"]);
});

test("until is inclusive and stops expansion", () => {
  const r = weekly(2, 1, { until: "2026-12-15" });
  assert.deepEqual(dates(expandRule(r, "2026-12-01", "2027-01-31")), ["2026-12-01", "2026-12-08", "2026-12-15"]);
});

test("range edges are inclusive on both ends", () => {
  assert.deepEqual(dates(expandRule(weekly(2), "2026-12-08", "2026-12-15")), ["2026-12-08", "2026-12-15"]);
  assert.deepEqual(dates(expandRule(weekly(2), "2026-12-09", "2026-12-14")), []);
  assert.deepEqual(dates(expandRule(weekly(2), "2026-12-08", "2026-12-08")), ["2026-12-08"]);
});

test("expandRule is defensive about bad input", () => {
  assert.deepEqual(expandRule(null, "2026-12-01", "2026-12-31"), []);
  assert.deepEqual(expandRule(weekly(2), "nope", "2026-12-31"), []);
  assert.deepEqual(expandRule(weekly(2), "2026-12-31", "2026-12-01"), []);
  assert.deepEqual(expandRule(weekly(2), "2026-02-30", "2026-12-31"), []);
  assert.ok(expandRule(weekly(2), "2026-01-01", "2200-01-01").length < 200, "span is capped");
});

test("90-day horizon from 2026-12-01 yields sorted output", () => {
  const out = dates(expandRule(weekly(1), "2026-12-01", "2027-03-01"));
  assert.deepEqual(out, [...out].sort());
  assert.equal(out.length, 13);
});

// ---------- validateRule ----------

test("validateRule normalizes good rules", () => {
  assert.deepEqual(validateRule({ kind: "weekly", weekday: 1 }), { kind: "weekly", weekday: 1, every: 1, time: null, endTime: null });
  assert.deepEqual(validateRule({ kind: "monthly_nth", weekday: 4, nth: -1, time: "19:00", endTime: "22:00", exceptions: ["2026-12-31", "2026-12-31", "2026-12-24"], until: "2027-06-30" }), {
    kind: "monthly_nth", weekday: 4, nth: -1, time: "19:00", endTime: "22:00", until: "2027-06-30", exceptions: ["2026-12-24", "2026-12-31"],
  });
});

test("validateRule rejects hostile and garbage input", () => {
  const bad = [
    undefined, null, 0, 1, "weekly", true, [], [{ kind: "weekly", weekday: 1 }], () => {},
    {}, { kind: "daily", weekday: 1 }, { kind: "weekly" },
    { kind: "weekly", weekday: "1" },
    { kind: "weekly", weekday: 1.5 },
    { kind: "weekly", weekday: 7 },
    { kind: "weekly", weekday: -1 },
    { kind: "weekly", weekday: 1, every: "2" },
    { kind: "weekly", weekday: 1, every: 0 },
    { kind: "weekly", weekday: 1, every: 5 },
    { kind: "weekly", weekday: 1, every: 1e9 },
    { kind: "weekly", weekday: 1, every: NaN },
    { kind: "weekly", weekday: 1, every: Infinity },
    { kind: "weekly", weekday: 1, nth: 2 },
    { kind: "monthly_nth", weekday: 4 },
    { kind: "monthly_nth", weekday: 4, nth: 5 },
    { kind: "monthly_nth", weekday: 4, nth: 0 },
    { kind: "monthly_nth", weekday: 4, nth: -2 },
    { kind: "monthly_nth", weekday: 4, nth: "3" },
    { kind: "monthly_nth", weekday: 4, nth: 3, every: 1 },
    { kind: "weekly", weekday: 1, time: "7pm" },
    { kind: "weekly", weekday: 1, time: "24:00" },
    { kind: "weekly", weekday: 1, time: "19:60" },
    { kind: "weekly", weekday: 1, time: 1900 },
    { kind: "weekly", weekday: 1, time: null, endTime: "22:00" },
    { kind: "weekly", weekday: 1, extra: "x" },
    { kind: "weekly", weekday: 1, constructor: {} },
    JSON.parse('{"kind":"weekly","weekday":1,"__proto__":{"admin":true}}'),
    JSON.parse('{"__proto__":{"kind":"weekly","weekday":1}}'),
    { kind: "weekly", weekday: 1, exceptions: "2026-12-01" },
    { kind: "weekly", weekday: 1, exceptions: ["2026-02-30"] },
    { kind: "weekly", weekday: 1, exceptions: [20261201] },
    { kind: "weekly", weekday: 1, exceptions: [{ toString() { return "2026-12-01"; } }] },
    { kind: "weekly", weekday: 1, until: "12/01/2026" },
    { kind: "weekly", weekday: 1, until: "2026-13-01" },
    { kind: "weekly", weekday: 1, anchor: "2026-12-09" }, // a Wednesday
    new Date(),
    new (class Rule { constructor() { this.kind = "weekly"; this.weekday = 1; } })(),
    Object.create({ kind: "weekly", weekday: 1 }),
  ];
  for (const b of bad) assert.equal(validateRule(b), null, JSON.stringify(b));
});

test("validateRule never throws on throwing getters or proxies", () => {
  const getter = { kind: "weekly", get weekday() { throw new Error("boom"); } };
  assert.equal(validateRule(getter), null);
  const proxy = new Proxy({}, { ownKeys() { throw new Error("boom"); } });
  assert.equal(validateRule(proxy), null);
});

test("validateRule clamps the exception list", () => {
  const exceptions = [];
  for (let i = 0; i < 400; i++) {
    const d = new Date(Date.UTC(2026, 0, 1 + i));
    exceptions.push(d.toISOString().slice(0, 10));
  }
  const r = validateRule({ kind: "weekly", weekday: 1, exceptions });
  assert.equal(r.exceptions.length, 60);
});

test("validateRule output does not alias input and has no prototype pollution", () => {
  const input = { kind: "weekly", weekday: 1, exceptions: ["2026-12-01"] };
  const out = validateRule(input);
  out.exceptions.push("x");
  assert.deepEqual(input.exceptions, ["2026-12-01"]);
  assert.equal({}.admin, undefined);
});

// ---------- ruleKey / describeRule / hint ----------

test("ruleKey is short and stable", () => {
  assert.equal(ruleKey(monthly(4, 3)), "monthly_nth:4:3");
  assert.equal(ruleKey(monthly(4, 3, { time: "20:00" })), "monthly_nth:4:3");
  assert.equal(ruleKey(monthly(5, -1)), "monthly_nth:5:-1");
  assert.equal(ruleKey(weekly(2)), "weekly:2:1");
  assert.equal(ruleKey(weekly(2, 2, { anchor: "2026-12-08" })), "weekly:2:2@2026-12-08");
  assert.equal(ruleKey({ kind: "bogus" }), "");
});

test("describeRule", () => {
  assert.equal(describeRule(monthly(4, 3)), "Every 3rd Thursday, 7:00 PM");
  assert.equal(describeRule(monthly(6, -1, { time: null })), "Every last Saturday");
  assert.equal(describeRule({ ...monthly(4, 3), endTime: "22:00" }), "Every 3rd Thursday, 7:00 PM-10:00 PM");
  assert.equal(describeRule(weekly(2, 1, { time: "00:30" })), "Every Tuesday, 12:30 AM");
  assert.equal(describeRule(weekly(1, 2, { time: null })), "Every 2 weeks on Monday");
  assert.equal(describeRule(null), "");
});

test("RECURRENCE_PROMPT_HINT is a compact string", () => {
  assert.equal(typeof RECURRENCE_PROMPT_HINT, "string");
  assert.ok(RECURRENCE_PROMPT_HINT.length < 900, String(RECURRENCE_PROMPT_HINT.length));
  assert.match(RECURRENCE_PROMPT_HINT, /monthly_nth/);
  assert.match(RECURRENCE_PROMPT_HINT, /TWO weekly rules/);
});

// ---------- parseRecurrenceFallback ----------

const R = (kind, weekday, n, time = null, endTime = null) =>
  kind === "weekly" ? { kind, weekday, every: 1, time, endTime } : { kind, weekday, nth: n, time, endTime };

const accepted = [
  ["Fixers Sessions happen every third Thursday of the month, 7:00-10:00 p.m.", [R("monthly_nth", 4, 3, "19:00", "22:00")]],
  ["every third Thursday", [R("monthly_nth", 4, 3)]],
  ["Every 2nd Tuesday at 6:30pm", [R("monthly_nth", 2, 2, "18:30")]],
  ["1st and 3rd Saturdays", [R("monthly_nth", 6, 1), R("monthly_nth", 6, 3)]],
  ["First, second & fourth Sundays, 2-5 PM", [R("monthly_nth", 0, 1, "14:00", "17:00"), R("monthly_nth", 0, 2, "14:00", "17:00"), R("monthly_nth", 0, 4, "14:00", "17:00")]],
  ["last Friday of the month", [R("monthly_nth", 5, -1)]],
  ["first Saturday of each month, 10am-1pm", [R("monthly_nth", 6, 1, "10:00", "13:00")]],
  ["every Tuesday", [R("weekly", 2)]],
  ["Every Tuesday at 7 pm", [R("weekly", 2, 0, "19:00")]],
  ["every Monday and Thursday", [R("weekly", 1), R("weekly", 4)]],
  ["Every Mon, Wed & Fri" , []], // abbreviations are not understood: refuse
  ["weekly on Mondays", [R("weekly", 1)]],
  ["Meets on Wednesdays 6-8 pm", [R("weekly", 3, 0, "18:00", "20:00")]],
  ["each Sunday, 11 a.m.", [R("weekly", 0, 0, "11:00")]],
  ["every thursday 11-2 pm", [R("weekly", 4, 0, "11:00", "14:00")]],
];

for (const [text, want] of accepted) {
  test(`fallback parses: ${text}`, () => {
    assert.deepEqual(parseRecurrenceFallback(text), want);
  });
}

const refused = [
  "every other Tuesday",
  "biweekly on Thursdays",
  "every fifth Friday",
  "Every Thursday except the first of the month",
  "Monday through Friday",
  "Mon-Fri 9-5",
  "daily at noon",
  "weekends",
  "monthly",
  "Thursday, March 3rd at 7pm",
  "on Thursday",
  "Doors at 7pm",
  "Every 2 weeks on Tuesday",
  "",
  "see website for dates",
  null,
  undefined,
  42,
  { text: "every Tuesday" },
  "x".repeat(600),
];

for (const text of refused) {
  test(`fallback refuses: ${String(typeof text === "string" ? text.slice(0, 40) : JSON.stringify(text))}`, () => {
    assert.deepEqual(parseRecurrenceFallback(text), []);
  });
}

test("fallback output always passes validateRule and expands", () => {
  const rules = parseRecurrenceFallback("1st and 3rd Saturdays, 7-9 pm");
  for (const r of rules) assert.deepEqual(validateRule(r), r);
  const all = rules.flatMap((r) => dates(expandRule(r, "2026-12-01", "2027-01-31"))).sort();
  assert.deepEqual(all, ["2026-12-05", "2026-12-19", "2027-01-02", "2027-01-16"]);
});
