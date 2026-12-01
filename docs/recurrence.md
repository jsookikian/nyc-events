# Recurrence

`functions/lib/recurrence.js` turns a small, validated rule into dated occurrences. It is pure (no `ctx`, no I/O, no imports), so it runs under plain node (`node --test tests/recurrence.test.mjs`). It is deliberately not an RRULE engine.

## Rule shapes

Weekdays are `0`=Sunday .. `6`=Saturday.

```json
{ "kind": "weekly",      "weekday": 2, "every": 1, "time": "18:00", "endTime": null }
{ "kind": "monthly_nth", "weekday": 4, "nth": 3,   "time": "19:00", "endTime": "22:00" }
```

| Field | Rule |
|---|---|
| `kind` | `"weekly"` or `"monthly_nth"` |
| `weekday` | integer 0-6 |
| `every` | weekly only, integer 1-4 (weeks); defaults to 1 |
| `nth` | monthly_nth only: 1, 2, 3, 4 or -1 (last). 5 is not allowed; use -1 |
| `time`, `endTime` | `"HH:MM"` 24h or `null`; `endTime` requires `time` |
| `exceptions` | optional `["YYYY-MM-DD", ...]` skip dates (deduped, sorted, clamped to 60) |
| `until` | optional `"YYYY-MM-DD"`, inclusive last date |
| `anchor` | optional, weekly with `every > 1` only: a date the rule fires on, which fixes the phase (see below) |

`anchor` is an addition beyond the originally requested shape. "Every 2 weeks" is meaningless without knowing which weeks, and the model rarely knows. Without an anchor the phase is counted from a fixed epoch Sunday, which is deterministic (re-runs agree) but may be the wrong parity for the real event. The prompt hint does not ask for `anchor`; the integration may fill it from the event's own dated row (see step 3), which is the one trustworthy phase signal.

Validation is strict: only plain objects, whitelisted keys (anything else, including an own `__proto__` key, rejects the rule), integer types (no numeric strings), real calendar dates. A bad rule returns `null`; nothing throws.

## API

- `validateRule(input)` -> normalized rule or `null`.
- `expandRule(rule, fromDate, toDate, tz?)` -> `[{ localDate, localTime }]`, sorted, both ends inclusive, honoring `exceptions` and `until`. Calendar-only arithmetic (UTC on Y-M-D); `tz` is accepted but unused. The span is capped at 800 days. Invalid rule or dates -> `[]`.
- `ruleKey(rule)` -> `weekly:<weekday>:<every>` (plus `@<anchor>` when anchored) or `monthly_nth:<weekday>:<nth>`. Time is intentionally not part of the key, so a time change keeps the series.
- `describeRule(rule)` -> e.g. `Every 3rd Thursday, 7:00 PM-10:00 PM`.
- `parseRecurrenceFallback(text)` -> array of rules, `[]` when unsure. It refuses "every other", biweekly, "except ...", weekday ranges ("Mon-Fri"), "fifth", daily, weekends, monthly-without-weekday, and anything with an ordinal it cannot pair with a weekday. A bare time without am/pm is left `null` rather than guessed.
- `RECURRENCE_PROMPT_HINT` -> prompt fragment (about 760 chars).

## How it composes with the existing pipeline

`expandRule` yields `localDate` + `localTime`. The existing `parseStart(`${localDate}T${localTime}` | localDate, tz)` in `functions/lib/normalize.js` converts that into the UTC `startsAt` (DST handled there). Everything after that is the existing row building in `runExtractChunkJob` and `writeEvents`. One row per occurrence, so date filters stay exact.

## INTEGRATION PLAN (not implemented here)

All in `functions/lib/extract-run.js` and `functions/lib/text-extract.js`.

### 1. Prompt (`text-extract.js` `extractChunk`)

Import `RECURRENCE_PROMPT_HINT` and append it to the user prompt after the key list, and add `"rule":<object or null>` to the compact key list. Keep `"r"` (free text) as is. In the expansion map add `rule: e.rule`:

```js
{ title: e.t, ..., recurrence_text: e.r, rule: e.rule }
```

The hint tells the model to emit a list for "every Monday and Thursday". `rule` may therefore be an object or an array; the validator below accepts both. Output token cost is small (about 30 tokens per recurring event).

### 2. Validate and expand (`extract-run.js`, inside the `for (const e of out.events)` loop)

After the existing title/date/time/url/price validation of the dated row `e`, before pushing it:

```js
import { validateRule, expandRule, ruleKey, parseRecurrenceFallback } from "./recurrence.js";

const raw = Array.isArray(e.rule) ? e.rule : e.rule ? [e.rule] : [];
let rules = raw.slice(0, 4).map(validateRule).filter(Boolean);
if (!rules.length && e.recurrence_text) rules = parseRecurrenceFallback(e.recurrence_text); // deterministic backstop
```

If `rules.length`:

1. Window: `from = todayInTz(tz)` (already exported by `text-extract.js`), `to = from + HORIZON_DAYS` as a local `YYYY-MM-DD` (add days with the same UTC date arithmetic; any DST slop is covered by the existing `far`/`past` filters below).
2. Anchor (optional, weekly `every > 1` only): if the model gave no anchor and the dated row `e.date` falls on the rule's weekday, set `anchor = e.date`.
3. For each rule, for each `{localDate, localTime}` from `expandRule(rule, from, to, tz)`, run `parseStart(localTime ? `${localDate}T${localTime}` : localDate, tz)` and the same `past`/`far` drops, then build the row exactly like the single-date path with these differences:
   - `source_event_key = `${url}#${seriesKey(title)}#rec:${ruleKey(rule)}`` (the existing key plus a suffix). The unique index is `(source_id, source_event_key, starts_at)`, so re-running upserts the same rows and changes nothing.
   - `series_key = seriesKey(title)` unchanged, so all occurrences (and both weekday rules) share one `nycev_series` row via the existing step 6b.
   - `recurrence_text`: `describeRule(rule)` (cleaner than the model's wording), falling back to `e.recurrence_text`.
   - `extraction_method = "llm-rule"` (free text column, no schema change; lets the cleanup in step 4 target only generated rows and lets the admin UI show provenance).
   - Local time: `rule.time ?? time`. `rule.endTime` is dropped for now (see "Not covered").
4. Skip the model's own dated row when it lands on one of the expanded dates (it is the same occurrence and would otherwise create a second row with a different `source_event_key`). Keep it when it does not (a one-off special date mentioned alongside the pattern).
5. Add a per-event cap (e.g. 30 rows) and per-chunk cap (e.g. 120); weekly rules are the only way to approach them.

If no rule validated, the event follows the existing single-date path untouched, so behavior for non-recurring events is unchanged.

### 3. Replace stale generated rows (rule change, time change, rule removed)

The text-extraction path has no `missing_since` sweep (only `ingest-run.js` does one), and a changed rule or time produces a different `source_event_key` or `starts_at`, so old generated rows would linger. After `writeEvents(...)` in `runExtractChunkJob`, for each recurring base key written in this chunk:

```sql
UPDATE nycev_events SET missing_since = $2
WHERE source_id = $1 AND extraction_method = 'llm-rule'
  AND source_event_key LIKE $3          -- `${url}#${seriesKey}#rec:%` (escape % and _ in the base)
  AND starts_at >= $2 AND fetched_at < $2 AND missing_since IS NULL AND reviewed = false
```

with `$2 = runStart`. Rows touched this run have `fetched_at = runStart` (the upsert sets it), so only generated rows that this extraction no longer produces get hidden. `writeEvents` already clears `missing_since` when a row comes back, and never touches `reviewed = true` rows. Hidden rather than deleted matches the existing convention.

### 4. Horizon refresh (the one real gap)

Chunks are deduped by content hash (`nycev_chunks_seen`), so an unchanged page is never re-extracted and its 90-day window would shrink to nothing. Two options, both without touching event rows:

- No schema change: in `runExtractPlan`, ignore `seenSet` membership for chunks whose `seen_at` is older than N days AND whose previous run produced a rule. That needs to remember "produced a rule", which today is not stored.
- Recommended, additive: `ALTER TABLE nycev_chunks_seen ADD COLUMN has_rule boolean NOT NULL DEFAULT false` (schema.json column, nullable-safe default so existing rows are valid). `runExtractChunkJob` sets it on the `INSERT ... ON CONFLICT` (change `DO NOTHING` to `DO UPDATE SET seen_at = excluded.seen_at, has_rule = excluded.has_rule`). `runExtractPlan` then re-queues seen chunks where `has_rule AND seen_at < now() - interval '21 days'`. A refresh every ~3 weeks keeps at least ~69 of the 90 days populated. The cost is one model call per recurring-bearing chunk per three weeks.

If a schema change is not wanted, the fallback is to accept that recurring series on unchanged pages stop extending until the page text changes, and to run the plan with a manual "force re-extract" admin action.

### 5. Other places

- `functions/extract-preview.js`: surface `rules` and the first few expanded dates in the dry-run output, so a source can be eyeballed before enabling.
- Tests for the integration should call `runExtractChunkJob` with a stubbed `extractChunk` and assert idempotency (run twice, same row count) and replacement (change `time`, old rows get `missing_since`).

## Not covered / decisions for the parent

- `endTime`: `nycev_events` has `ends_at` but `COLS` in `write-events.js` does not write it. Wiring it is a separate, additive change.
- `exceptions` and `until` only come from the model (the fallback never produces them).
- No timezone logic lives here by design; `tz` on `expandRule` is unused.
- Phase of `every > 1` weekly rules is a guess without an anchor (see above).
