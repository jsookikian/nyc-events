// Sync the repo's source registry (lib/sources.js) into nycev_sources. The config file is the authority:
// name, type, url, extractor, categories, link hosts and enabled are overwritten from it. Entries without a
// url (e.g. recess-grove, which the bootstrap data seeds) are left to ingest's own lighter sync.
import SOURCES from "./sources.js";

export async function syncSources(ctx) {
  for (const s of SOURCES) {
    if (!s.url) continue;
    await ctx.db.query(
      `INSERT INTO nycev_sources (slug, name, source_type, ingestion_method, url, extractor, default_categories, allowed_link_hosts, enabled)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       ON CONFLICT (slug) DO UPDATE SET name = excluded.name, source_type = excluded.source_type,
         ingestion_method = excluded.ingestion_method, url = excluded.url, extractor = excluded.extractor,
         default_categories = excluded.default_categories, allowed_link_hosts = excluded.allowed_link_hosts,
         enabled = excluded.enabled`,
      [
        s.slug, s.name, s.source_type || "venue", s.ingestion_method || "web_calendar", s.url, s.extractor || "html-llm",
        s.default_categories || null, JSON.stringify(s.allowed_link_hosts || []), s.enabled !== false,
      ],
    );
  }
}
