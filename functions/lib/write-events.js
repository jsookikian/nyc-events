// Shared write stage: upsert event rows, replace rule-based categories, and link series.
// Used by both the JSON-LD ingest and the LLM text-extraction job so they behave identically.
// Human-reviewed rows are never overwritten by a re-scrape.

export const COLS = [
  "source_id", "source_event_key", "starts_at", "local_date", "local_time", "all_day", "title", "summary",
  "venue_name", "address", "borough", "borough_confidence", "price_tier", "price_min", "price_max",
  "url", "link_host", "link_external", "status", "extraction_method", "content_hash", "fetched_at", "series_key", "image_url", "ends_at", "lat", "lng",
];
// The database allows at most 250 parameters per statement: 9 rows x 27 columns = 243 (10 rows was 270 and failed).
const MAX_PARAMS = 250;
const CHUNK = Math.floor(MAX_PARAMS / COLS.length);

export async function writeEvents(ctx, src, rows, cats, runStart) {
    // 5. upsert. Human-reviewed rows are never overwritten by a re-scrape.
    const update = COLS.filter((c) => !["source_id", "source_event_key", "starts_at"].includes(c))
      .map((c) => `${c} = excluded.${c}`).join(", ");
    let written = 0;
    const idRows = [];
    for (let i = 0; i < rows.length; i += CHUNK) {
      // Rows from sources that never set ends_at (JSON-LD ingest) are one value short; pad with null.
      const chunk = rows.slice(i, i + CHUNK).map((r) => (r.length < COLS.length ? r.concat(Array(COLS.length - r.length).fill(null)) : r));
      const values = chunk
        .map((_, r) => "(" + COLS.map((_, c) => `$${r * COLS.length + c + 1}`).join(",") + ")")
        .join(",");
      const back = await ctx.db.query(
        `INSERT INTO nycev_events (${COLS.join(",")}) VALUES ${values}
         ON CONFLICT (source_id, source_event_key, starts_at) DO UPDATE SET ${update}, missing_since = NULL
         WHERE nycev_events.reviewed = false
         RETURNING id, source_event_key, starts_at, class_version`,
        chunk.flat(),
      );
      idRows.push(...back);
      written += chunk.length;
    }
    // Reviewed rows are not overwritten above, but they still count as seen this run.
    for (let i = 0; i < rows.length; i += 200) {
      const keys = rows.slice(i, i + 200).map((r) => r[1]);
      await ctx.db.query(
        `UPDATE nycev_events SET fetched_at = $2, missing_since = NULL WHERE source_id = $1 AND reviewed = true
           AND source_event_key IN (${keys.map((_, k) => `$${k + 3}`).join(",")})`,
        [src.id, runStart, ...keys],
      );
    }

    // 6. categories (join table), idempotent; only rows the upsert actually wrote (never reviewed rows)
    // Rule-based categories are only a first pass: events the LLM classifier has already handled
    // (class_version set) keep their categories untouched.
    const ruleRows = idRows.filter((r) => !r.class_version);
    const joins = [];
    for (const r of ruleRows) {
      const k = r.source_event_key + "|" + new Date(r.starts_at).toISOString();
      for (const slugC of cats.get(k) || []) joins.push([r.id, slugC]);
    }
    // Replace (not append to) the categories of every rule-classified event, so a fixed rule drops stale tags.
    for (let i = 0; i < ruleRows.length; i += 40) {
      const ids = ruleRows.slice(i, i + 40).map((r) => r.id);
      await ctx.db.query(
        `DELETE FROM nycev_event_categories WHERE event_id IN (${ids.map((_, k) => `$${k + 1}`).join(",")})`,
        ids,
      );
    }
    for (let i = 0; i < joins.length; i += 40) {
      const chunk = joins.slice(i, i + 40);
      await ctx.db.query(
        `INSERT INTO nycev_event_categories (event_id, category_slug) VALUES ${chunk.map((_, r) => `($${r * 2 + 1},$${r * 2 + 2})`).join(",")}
         ON CONFLICT (event_id, category_slug) DO NOTHING`,
        chunk.flat(),
      );
    }

    // 6b. series: one row per (source, normalized title); events link to it. Grouping is a UI concern,
    // the data stays one row per occurrence so date-range filters remain exact.
    const seriesTitles = new Map();
    for (const r of rows) seriesTitles.set(r[COLS.indexOf("series_key")], r[COLS.indexOf("title")]);
    const seriesList = [...seriesTitles.entries()];
    for (let i = 0; i < seriesList.length; i += 40) {
      const chunk = seriesList.slice(i, i + 40);
      await ctx.db.query(
        `INSERT INTO nycev_series (source_id, series_key, title) VALUES ${chunk.map((_, r) => `($1,$${r * 2 + 2},$${r * 2 + 3})`).join(",")}
         ON CONFLICT (source_id, series_key) DO NOTHING`,
        [src.id, ...chunk.flat()],
      );
    }
    await ctx.db.query(
      `UPDATE nycev_events SET series_id = (SELECT s.id FROM nycev_series s WHERE s.source_id = nycev_events.source_id AND s.series_key = nycev_events.series_key)
       WHERE source_id = $1 AND series_key IS NOT NULL AND series_id IS NULL`,
      [src.id],
    );
  return { written, idRows };
}
