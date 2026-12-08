// Category registry added after the bootstrap seed (context/schema.bootstrap.json holds the original 19).
// syncCategories() upserts these into nycev_categories on every tick, like sources.js. Additive only: rows
// not listed here are never touched. The LLM classifier reads the table, so new slugs are used on its next run.
// Sort: top-level in tens, children right after their parent; must not collide with the seed (10-99).
export const CATEGORIES = [
  { slug: "holiday", label: "Holiday & seasonal", sort: 5 },

  { slug: "arts/exhibitions", parent_slug: "arts", label: "Exhibitions", sort: 23 },
  { slug: "arts/film", parent_slug: "arts", label: "Film & screenings", sort: 24 },
  { slug: "arts/theater-dance", parent_slug: "arts", label: "Theater & dance", sort: 25 },

  { slug: "learning/tour", parent_slug: "learning", label: "Tours & walks", sort: 53 },

  { slug: "community/volunteer", parent_slug: "community", label: "Volunteering & civic", sort: 72 },

  { slug: "food", label: "Food & drink", sort: 75 },
  { slug: "food/markets", parent_slug: "food", label: "Markets & fairs", sort: 76 },

  { slug: "shopping", label: "Shopping & pop-ups", sort: 80 },

  { slug: "outdoors", label: "Outdoors & nature", sort: 82 },
  { slug: "outdoors/sports", parent_slug: "outdoors", label: "Sports & fitness", sort: 83 },

  { slug: "family", label: "Kids & family", sort: 85 },

  { slug: "nightlife", label: "Nightlife & parties", sort: 87 },

  { slug: "wellness", label: "Health & wellness", sort: 89 },
];

export async function syncCategories(ctx) {
  const vals = [];
  const params = [];
  for (const c of CATEGORIES) {
    const b = params.length;
    vals.push(`($${b + 1}, $${b + 2}, $${b + 3}, $${b + 4})`);
    params.push(c.slug, c.parent_slug || null, c.label, c.sort);
  }
  // Parents are listed before their children, so one multi-row insert satisfies the parent_slug reference.
  await ctx.db.query(
    `INSERT INTO nycev_categories (slug, parent_slug, label, sort) VALUES ${vals.join(", ")}
     ON CONFLICT (slug) DO UPDATE SET parent_slug = excluded.parent_slug, label = excluded.label, sort = excluded.sort`,
    params,
  );
}
