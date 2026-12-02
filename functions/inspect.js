/* {
  "function-description": {
    "title": "Inspect data (read-only)",
    "description": "Aggregates and integrity checks over the events tables. Read-only; remove before launch.",
    "public": true,
    "exported": false
  }
} */

import { route, json } from "../system/serverless";

export default route({
  async GET(request, ctx) {
    const q = (sql, p = []) => ctx.db.query(sql, p);
    const [byStatus, byTier, byBorough, byCat, noCat, dupes, pendingSample, priceDist, local, srcs, nulls] = await Promise.all([
      q(`SELECT status, count(*) AS n FROM nycev_events GROUP BY status`),
      q(`SELECT price_tier, status, count(*) AS n FROM nycev_events GROUP BY price_tier, status`),
      q(`SELECT borough, count(*) AS n FROM nycev_events GROUP BY borough`),
      q(`SELECT category_slug, count(*) AS n FROM nycev_event_categories GROUP BY category_slug ORDER BY n DESC`),
      q(`SELECT count(*) AS n FROM nycev_events e WHERE NOT EXISTS (SELECT 1 FROM nycev_event_categories c WHERE c.event_id = e.id)`),
      q(`SELECT source_event_key, starts_at, count(*) AS n FROM nycev_events GROUP BY source_event_key, starts_at HAVING count(*) > 1`),
      q(`SELECT title, local_date, local_time, price_tier, url FROM nycev_events WHERE status = 'pending' ORDER BY local_date LIMIT 20`),
      q(`SELECT price_min, count(*) AS n FROM nycev_events GROUP BY price_min ORDER BY n DESC LIMIT 12`),
      q(`SELECT local_date, count(*) AS n FROM nycev_events GROUP BY local_date ORDER BY local_date LIMIT 40`),
      q(`SELECT slug, last_fetched_at, last_success_at, last_row_count, stale, last_error FROM nycev_sources`),
      q(`SELECT sum(CASE WHEN summary IS NULL THEN 1 ELSE 0 END) AS no_summary, sum(CASE WHEN venue_name IS NULL THEN 1 ELSE 0 END) AS no_venue,
                sum(CASE WHEN address IS NULL THEN 1 ELSE 0 END) AS no_address, sum(CASE WHEN borough IS NULL THEN 1 ELSE 0 END) AS no_borough,
                sum(CASE WHEN local_time IS NULL THEN 1 ELSE 0 END) AS no_time, count(*) AS total FROM nycev_events`),
    ]);
    const catByEvent = await q(
      `SELECT e.title, group_concat(c.category_slug, ',') AS cats FROM nycev_events e
         JOIN nycev_event_categories c ON c.event_id = e.id GROUP BY e.id, e.title ORDER BY e.title LIMIT 40`,
    );
    const titles = await q(`SELECT title, count(*) AS n, min(price_min) AS pmin, max(price_min) AS pmax FROM nycev_events GROUP BY title ORDER BY n DESC LIMIT 40`);
    const summaries = await q(`SELECT title, summary FROM nycev_events GROUP BY title, summary ORDER BY title LIMIT 14`);
    const external = await q(`SELECT title, link_host, price_tier, status FROM nycev_events WHERE link_external = true GROUP BY title, link_host, price_tier, status ORDER BY title`);
    const catSummary = await q(
      `SELECT e.title, group_concat(DISTINCT c.category_slug) AS cats FROM nycev_events e
         JOIN nycev_event_categories c ON c.event_id = e.id GROUP BY e.title ORDER BY e.title LIMIT 60`,
    );
    const classVersions = await q(`SELECT class_version, count(*) AS n FROM nycev_events GROUP BY class_version`);
    const seriesSizes = await q(
      `SELECT s.title, count(e.id) AS dates, min(e.local_date) AS first_date, max(e.local_date) AS last_date
         FROM nycev_series s JOIN nycev_events e ON e.series_id = s.id GROUP BY s.id, s.title ORDER BY dates DESC LIMIT 15`,
    );
    const seriesTotals = await q(
      `SELECT (SELECT count(*) FROM nycev_series) AS series, (SELECT count(*) FROM nycev_events WHERE series_id IS NULL) AS events_without_series`,
    );
    const otherSources = await q(
      `SELECT s.slug, e.title, e.local_date, e.local_time, e.price_tier, e.borough, e.status, e.link_host, e.url, e.extraction_method
         FROM nycev_events e JOIN nycev_sources s ON s.id = e.source_id WHERE s.slug != 'recess-grove' ORDER BY e.local_date, e.local_time LIMIT 80`,
    );
    const imageStats = await q(
      `SELECT s.slug, count(*) AS events, count(e.image_url) AS with_image FROM nycev_events e JOIN nycev_sources s ON s.id = e.source_id GROUP BY s.slug`,
    );
    const imageSamples = await q(`SELECT title, image_url FROM nycev_events WHERE image_url IS NOT NULL ORDER BY local_date LIMIT 4`);
    return json({ imageStats, imageSamples, otherSources, classVersions, seriesSizes, seriesTotals: seriesTotals[0], summaries, external, catSummary, byStatus, byTier, byBorough, byCat, eventsWithoutCategory: noCat[0], duplicateKeys: dupes, pendingSample, priceDist, nulls: nulls[0], srcs, titles, catByEvent, local });
  },
});
