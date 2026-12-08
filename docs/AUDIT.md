# NYC Events: app audit, sitemap and target design

Status: decisions agreed 2026-12-08. Nothing in the target design is built yet.

## 1. Summary

The app is one long page. A stack of five filter controls sits above heavy, multi-section event cards, and a full-screen map is bolted on as a second mode. On a phone, the first screen is mostly controls. Each card fills most of a screen. The map shows almost nothing, because few events have coordinates. Some filter state, such as the map radius, changes the list without saying so.

Nothing exists for saving, sharing, calendar export or per-event links, even though the main job is planning the week.

The target is a mobile-first app with four tabs, **Feed · Swipe · Map · Saved**:
- **Feed** is an editorial day list built from compact cards.
- Each event gets its own **detail page**.
- **Swipe** is a deck for fast triage.
- **Saved** is an agenda stored on the device, with calendar export.

The build happens in four phases, and a geocoding backfill comes first.

---

## 2. Current state

### 2.1 Sitemap

```
nyc-events.tryforma.com            (whole space: forma.yaml visibility: private, org sign-in)
│
├── /                     index.html + feed.js + feed.css      ← entry point, single page
│   ├── List view         (default)
│   │   ├── dialog #sheet       "Filters" → Sources checklist only
│   │   └── Skip link → #feed
│   └── #map              full-screen map overlay (#mapapp)
│       ├── dialog #mfilters    "Filters" → When / Free / Boroughs / Interests / Map style
│       │                       └── "Choose which sources…" → opens #sheet
│       ├── marker popups       venue + up to 4 mini-cards + Directions
│       └── bottom sheet        places in view (peek / half / full)
│
├── /admin.html           admin.html + admin.js + app.css     ← no link from the feed, no auth
│
└── /api/*                serverless functions (see 2.8)
```

Every page is wrapped in `partials/header.html` and `partials/footer.html` (via `sss.json`). The header loads **`app.css`, the admin stylesheet, on every page**, including the feed.

### 2.2 List view (`site/index.html:4-51`)

The list view is built from top to bottom as follows:

1. **Header.**
   - A spinning-record logo.
   - The heading "nyc events".
   - `#updated`: "Updated X ago", plus " · may be out of date: …" naming stale sources (`site/feed.js:869-886`).
2. **Controls panel** (`section.f-controls`, `index.html:11`).
   - **When chips:** 7 days / 30 days / 3 months / Custom. Custom shows two date inputs and checks the range inline.
   - **Free only** switch.
   - **More boroughs** switch. Off means "Manhattan, Brooklyn + unknown"; on means all five boroughs.
   - **Filters** button. It opens the Sources sheet only, and its badge counts only hidden sources (`index.html:30`).
   - **Interests:** a hierarchical category chip tree with counts. A parent chip reveals its children, and a "Clear interests" link resets it (`site/feed.js:107-155`).
3. **Tabs:** List / Map, with `role=tablist` (`index.html:40-43`).
4. **Results.**
   - `#summary`: "N dates across M listings · Dec 8 – Dec 14".
   - One `<section class="f-daysec">` per day, each with a sticky day heading and "Today"/"Tomorrow" pills.
   - A truncation note at the end when results were cut off.
5. **Footer** note about sources.

**States**

| State | What appears | Where |
|---|---|---|
| Loading | Four striped skeleton blocks and `aria-busy` | `site/feed.js:784-789` |
| Error | "Couldn't load events" and a Try again button | `site/feed.js:804-812` |
| Empty | "Nothing matches yet", with relaxing actions (clear interests, show paid, all sources, more boroughs, look further out) | `site/feed.js:813-824` |

### 2.3 Map view (`#map`, `#mapapp`, `site/index.html:52-85`)

**Opening and closing the map**
- The List/Map tabs call `setView()` (`site/feed.js:240-266`). Opening the map pushes `#map` onto history; leaving goes back or replaces the entry.
- **Escape** also returns to the list (`site/feed.js:268-270`).
- While the map is open, the page behind it is made `inert` and its scroll is locked.

**Layout**
- Phones (under 900px): full-screen map with a bottom sheet.
- 900px and wider: a 400px sidebar next to the map (`site/feed.css:240-253`).

**Top bar**
- ← List button.
- Address search using NYC Geosearch, which runs in the browser (`site/feed.js:322-337`).
- Filters button. Its badge counts five filter types (`site/feed.js:289-292`).

**Chip row**
- Free.
- Near me (geolocation; sets the radius to 1 mi).
- Radius choices: Any / ½ / 1 / 2 / 5 mi, plus × to clear (`site/feed.js:307-321`).

**Map controls** (`site/feed.js:454-482`)
- ◎ Use my location.
- ⤢ Show all places.
- ⌖ Drop a pin.
- ◐ Change map style.

**Markers**
- Events at the same place are merged into one pill-shaped marker. The pill is colored by price and shows the time or "N events".
- Nearby markers cluster together.
- On devices with a mouse, hovering shows a tooltip.
- Clicking a marker opens a popup with the venue, up to 4 mini-cards, "All N dates" and "Directions ↗" (`site/feed.js:385-398, 618-689`).

**Bottom sheet**
- Lists the places in the current map view, sorted by distance and then by date.
- Three heights: peek 120px, half 48dvh, full 88dvh. A drag handle snaps between them (`site/feed.css:186-191`, `site/feed.js:527-562`).

**Status messages** appear in `#map-note`:
- "Nothing in this part of the map".
- Locating / location denied / no location support.
- Address lookup / address not found.
- How many events lack coordinates.

### 2.4 Dialogs

| Dialog | Title | Contains | Notes |
|---|---|---|---|
| `#mfilters` (`index.html:87-114`) | Filters | When (7/30/90 days only), Free, More boroughs, Interests, Map style, link to Sources | Applies on every tap; "Show events" just closes |
| `#sheet` (`index.html:116-134`) | Filters | Sources checklist: All · None, one checkbox per source with its count | Applies after 150 ms; "Reset" does the same as "All" |

### 2.5 Admin (`site/admin.html`, `site/admin.js`)

The admin page has five parts:
- **"As of" counts:** events by status, plus how many are unclassified.
- **Sources table:** status, last success, row counts, and an **Ingest now** button per source.
- **Needs attention:** pending events and events with external links, each with **Approve** and **Reject** buttons.
- **Jobs:** "Queue classify" and "Retry" buttons, plus the last 25 jobs.
- **Recent ticks:** the last 10 scheduler runs.

Every button POSTs to `api/admin-action` and then reloads the page. There is no authentication.

### 2.6 Event card anatomy (`site/feed.js:990-1035`)

| Zone | Contents |
|---|---|
| Rail (colored by price tier) | Weekday, M/D, time ("7 PM", "All day" or "Time TBA"), price badge, optional 300w thumbnail |
| Title | Links to the source page and opens a new tab |
| Also… line | For events in a series: "Also daily through 12/6", "Also Wednesdays…", or a list of dates that collapses after 5 (`site/feed.js:1037-1099`) |
| Summary | `e.summary` |
| Location block | "LOCATION", venue, address · borough, "Open in Maps ↗" (`site/feed.js:967-988`) |
| Tags | Source chip, plus up to 4 category chips |
| Footer | "Details at {source} ↗", with a warning when the link leaves the source's own site |

Tapping the card itself does nothing. Only the links work, and they all open external pages. **There is no event detail view.**

### 2.7 Filters

All filter state lives in one in-memory object (`site/feed.js:17`). Every change refetches the data. All filtering is done on the server except distance.

| Filter | Default | Where it's applied | Remembered between visits? |
|---|---|---|---|
| Date range | 7 days (today + 6) | `from`/`to` | No |
| Free only | off | `free=1` | No |
| Boroughs | Manhattan, Brooklyn, unknown | `boroughs=` | No |
| Interests | none | `cats=` | No |
| Hidden sources | none | `exclude=` | localStorage `nycev.exclude` (`site/feed.js:24-31`) |
| Near point + radius | none | In the browser, in `visible()` (`site/feed.js:280-286`); **applies to the list too** | No |
| Map style | Streets | Tile CSS filter | localStorage `nycev.base` (`site/feed.js:30, 366`) |
| View | list | `#map` hash | URL only |

There is no keyword search and no way to change the sort order. The server sorts by date, then time, then title (`functions/feed-data.js:101`). Responses are capped at 500 rows.

### 2.8 Mobile behavior

**Breakpoints**
- 640px and up: larger header, wider date rail.
- 900px and up: the map gets a sidebar instead of a sheet (`site/feed.css:151, 240`).
- The JavaScript mirrors the 900px breakpoint with `isMobile()` (`site/feed.js:288`).

**Phone-specific behavior**
- Map chips scroll sideways.
- Zoom buttons are hidden on touch screens (`site/feed.css:237`).
- Tooltips only appear on devices that can hover.
- Popups and fit-to-bounds leave extra padding at the bottom for the sheet.
- Safe-area insets are respected.
- The search input is 16px so iOS doesn't zoom in.

**Sticky elements**
- Only the day headings are sticky (`site/feed.css:69`). The controls panel scrolls away with the page.

**Dialogs**
- Docked to the right at `min(380px, 100vw)`, so they fill the width on phones.

### 2.9 Data model and pipeline

**Fields the feed returns** (`functions/feed-data.js`):

`id, title, summary, local_date, local_time, all_day, venue_name, address, borough, price_tier, price_min, price_max, lat, lng, url, link_host, link_external, image_url, series_id, series_title, source_name, cats[]`

Plus the category and source facets, with counts.

**Database tables** (schema v9, `context/schema.json`):

| Table | Holds |
|---|---|
| `nycev_events` | Events, with status pending / published / rejected; `reviewed`; `missing_since` |
| `nycev_sources` | Source settings and health |
| `nycev_series` | Event series |
| `nycev_categories` | Category tree |
| `nycev_event_categories` | Event ↔ category join |
| `nycev_geocache` | Cached geocoding results |
| `nycev_jobs` | Job queue |
| `nycev_tick_log` | Scheduler run history |
| `nycev_chunks_seen` | Page chunks already extracted |

**Sources** (`functions/lib/sources.js`)

| Source | How it's read |
|---|---|
| Recess Grove | Structured page data (JSON-LD) |
| The Skint | RSS + LLM |
| NYC for Free | HTML + LLM |
| Interference Archive | HTML + LLM |
| Brooklyn Brainery | HTML + LLM |
| Textile Arts Center | HTML + LLM |
| Littlefield | HTML + LLM |
| Pioneer Works | HTML + LLM |
| Fixers Collective | Disabled |

**Pipeline**
1. `tick` runs every 15 minutes.
2. It queues ingest or extract jobs for each source about once a day, and classify jobs when needed.
3. The classifier assigns up to 3 categories per event.
4. Events are kept 90 days ahead.
5. Events that disappear from their source are soft-hidden with `missing_since`.
6. Recurring events are expanded into one row per date (`docs/recurrence.md`).

**Coordinates:** geocoding uses NYC Geosearch with a small per-run budget (5 per structured-data run, 4 per chunk). Low-confidence matches lose their coordinates (`functions/lib/extract-run.js:262-279`, `functions/lib/ingest-run.js:101,115`). At last check, **only about 7 of 163 events had coordinates**.

### 2.10 API endpoints (`functions/*.js` → `api/<name>`)

| Endpoint | Method | Public | Purpose |
|---|---|---|---|
| `feed-data` | GET | yes | Feed query |
| `admin-data` | GET | yes | Admin dashboard data |
| `admin-action` | POST | **yes** | Enqueue jobs, retry, approve/reject |
| `inspect` | GET | **yes** | Debug aggregates ("remove before launch", `functions/inspect.js:4`) |
| `extract-preview` | GET | **yes** | Run one LLM extraction chunk without saving |
| `classify` | GET | **yes** | Run one classify batch |
| `ingest` | GET | **yes** | Run a structured-data (JSON-LD) ingest |
| `schedule` | GET | **yes** | Start, stop or check the 15-minute schedule |
| `tick` | POST | no | Scheduler callback |

---

## 3. UX audit findings

### 3.1 Information density
- **The first screen is all controls.** On a phone, the header plus the When / Free / Boroughs / Filters / Interests panel (`site/index.html:11-38`) pushes the first event below the fold. There is nothing sticky to get the filters back once they've scrolled away.
- **The cards are too tall.** A single card has 7 zones: rail, title, Also…, summary, location block, tags and footer (`site/feed.js:990-1035`). On a 390px screen, roughly 1 to 1.5 events fit, so scanning a week takes dozens of swipes.
- **Source plumbing is shown to users.** There are source chips, "Details at {source}", warnings about external links, and stale-source notices in the header (`site/feed.js:869-886`). People care what and where an event is, not which site it was scraped from.

### 3.2 Too many filters, inconsistently presented
- There are two dialogs, both titled "Filters", with different contents (`site/index.html:90, 119`). The list's Filters button only shows Sources.
- The two Filters badges count different things: hidden sources only on the list (`site/feed.js:727-731`), five filter types on the map (`site/feed.js:289-292`).
- The date presets (7/30/90 days) don't match how people plan. There is no Today, Tonight or Weekend option.
- Filters other than hidden sources reset on every visit.

### 3.3 Hidden state
- **A radius set on the map silently filters the list.** `visible()` applies it to both (`site/feed.js:280-286`). The list summary leaves out `nearText()` when there are results (`site/feed.js:844-845`) and shows it only when there are none (`site/feed.js:840`). The empty state has no "clear location" action (`site/feed.js:813-824`).
- Address search and dropped pins leave the radius at "Any". Only Near me defaults to 1 mi, so the same action behaves differently depending on how the point was set.
- When the Custom range is active, no When chip is highlighted in the map's filters dialog (`site/feed.js:167`).

### 3.4 No detail, save or share
- There is no event page and no link to a single event. Sharing an event means sharing the source's URL.
- Nothing can be saved, exported to a calendar, or shortlisted, so the main job (planning the week) has no support after browsing.
- Every link opens an external tab. On a phone this pulls people out of the app constantly.

### 3.5 Map coverage
- With roughly 4% of events geocoded, the map is close to empty, and the note "N without a known location" dominates the sheet.
- Geocoding only runs when a row is written or rewritten. Existing rows never get filled in.

### 3.6 Consistency and craft
- There are four time formats: "7 pm", "7 PM", "7p" and "7pm" (`site/feed.js:56, 378, 950, 956`).
- There are two kinds of Google Maps link: a text search on cards and lat/lng directions on popups (`site/feed.js:960-965` vs `:446`).
- The sources list has no styles at all (`.f-srclist`, `.f-src-row` have no CSS).
- Admin CSS leaks into the feed through `app.css` (`partials/header.html`).
- The map has no loading or error state of its own. Errors render into the hidden list behind it (`site/feed.js:804-812`).

---

## 4. Target design

### 4.1 Audience, jobs and feel

**Audience:** it goes public eventually. For now it stays behind the org gate, and it must work for one person with no sign-up.

**Jobs, in priority order:**
1. **Plan my week or weekend.** Browse ahead and shortlist.
2. **What's on tonight near me?**
3. Discovery and targeted lookup, as extras.

**Feel:** an editorial digest as the base (calm, text-forward, short lists by day), plus a swipe deck for fast triage, with the map as a mode. Keep the current identity (record logo, clay / mustard / green price colors) and tighten it up. The redesign is about structure, not style.

### 4.2 Information architecture

```
Mobile (< 900px)                         Desktop (≥ 900px)
┌───────────────────────────┐            ┌──────────────────┬───────────────────────┐
│ nyc events     [Filters]  │            │ Feed │ Swipe │ Map │ Saved     (top nav)  │
│ [Today][Tonight][Weekend] │ sticky     ├──────────────────┼───────────────────────┤
│ [Week][📅] [Free]         │ bar        │ list             │ detail  or  map       │
├───────────────────────────┤            │ (compact cards)  │ (right pane)          │
│  …tab content…            │            │                  │                       │
├───────────────────────────┤            └──────────────────┴───────────────────────┘
│ Feed · Swipe · Map · Saved│ tab bar
└───────────────────────────┘
Event detail: /e/<slug> (full-height sheet on mobile; Back closes it)
```

**Routes**

| Route | Content |
|---|---|
| `/` | Feed (home) |
| `#swipe` | Swipe deck |
| `#map` | Map |
| `#saved` | Saved agenda |
| `/e/<slug>` | Event detail |

Note: check whether Forma can serve a path route or rewrite for `/e/<slug>`. If it can't, use `/?e=<slug>` on the index page and render the detail page in the browser. Link previews then need a server-rendered `functions/e.js` to supply OG tags.

`<slug>` is the event id, or `id-title-kebab`. It must survive a rescrape, so key it on the stable `(source, source_event_key, starts_at)` identity.

### 4.3 Global filter bar (sticky on Feed, Swipe and Map)

- **When presets:**
  - **Today:** the rest of today.
  - **Tonight:** today from 5 pm. Events marked All day or Time TBA count as tonight too.
  - **Weekend:** Friday 5 pm through Sunday.
  - **Week:** the next 7 days. This is the default.
  - **Pick a date:** a single day or a range.
- **Free** toggle.
- A **Filters** button opens **one** sheet with:
  - Interests (the chip tree).
  - Boroughs.
  - Sources (advanced section).
  - **Hidden events** (with un-hide).
  - Clear all.
- The Filters button's badge counts every active filter.
- **Active location and radius appear as a removable chip in the bar**, so the near filter is never hidden.
- All filters are remembered between visits in localStorage.

### 4.4 Feed

- Day sections with sticky headings, as today. Today and Tomorrow are labelled.
- **Compact card:**
  - Time (hanging, left).
  - Title, up to 2 lines.
  - Venue · neighborhood/borough.
  - Price badge.
  - A **bookmark button** on the right (44px target).
  - An optional small thumbnail.
  - Series show as "+N dates".
- **Tapping the card opens the detail page.** Tapping the bookmark saves it with no confirmation, and toasts "Saved · Undo".
- States:
  - Skeleton while loading.
  - Error with a Retry button.
  - Empty, with relaxing actions that include **Clear location**.
- No source chips on cards.

### 4.5 Event detail (`/e/<slug>`)

**Contents, top to bottom:**
1. Title.
2. When, with the full list of dates for a series.
3. Price.
4. Venue and address, with a map snippet when coordinates exist.
5. Summary.
6. Categories.
7. "via {source}" with the source link.
8. External-link warning, if the link leaves the source's site.

**Actions:**
- **Save**.
- **Add to calendar** (.ics or Google Calendar).
- **Share**: copies the link, or uses the native share sheet where available.
- **Directions**.
- **Hide**.

**Presentation:**
- Mobile: a full-height sheet that updates the URL. Back closes it.
- Desktop: the right-hand pane.

**Unknown or removed event:** show "This event is no longer listed" and keep any saved snapshot.

### 4.6 Swipe

**Stacks**
- The stacks are the When presets: Tonight, This weekend, Week, and so on.
- They respect the active filters.
- Saved and hidden events are excluded.

**The card**
- A larger version of the compact card, image-led when an image exists.

**Gestures**

| Gesture | Effect |
|---|---|
| Swipe right | Save |
| Swipe left | Skip (the card may reappear in later sessions) |
| Tap | Open detail |
| Swipe up | Nothing |

**Buttons:** visible **Skip / Save / Hide** buttons, for accessibility and for people who don't swipe. Hide is never a gesture.

**End of stack:** "You're through Tonight", with a button to the next stack, such as "Try This weekend".

**Signals:** skips and saves are stored on the device for later personalization.

### 4.7 Map

**Prerequisite:** the geocoding backfill (Phase 1).

**What stays the same**
- The bottom sheet with peek / half / full heights.
- Near me with a radius.
- Address search.
- Price-colored pills and clustering.

**What changes**
- Uses the shared filter bar instead of its own Filters dialog.
- Tapping a pin shows a compact card in a peek sheet. Tapping that card opens the detail page.
- The location chip (point + radius) is shared with Feed.

### 4.8 Saved

- **An agenda of saved events, grouped by day.**
  - Past events drop off automatically. They move to a collapsed "Past" section.
  - Events that are no longer listed show from their snapshot with a "no longer listed" tag.
- **Add all to calendar** downloads one .ics file with every upcoming saved event.
- Each row has Unsave and Add to calendar.
- Empty state: "Nothing saved yet". Its buttons go to Swipe ("Swipe Tonight") and to Feed.
- **Later:** conflict hints when two saved events overlap.

### 4.9 Calendar export

**Per event:**
- A `.ics` file, built in the browser, with `DTSTART` and `DTEND` in `America/New_York`.
- If the event has no end time, the end is the start plus 2 hours. All-day events are written as all-day `VALUE=DATE` entries.
- A Google Calendar "render" link.

**Add all:** one `.ics` file with a `VEVENT` per event.

**Not planned:** a live subscription URL, because saves live only on the device.

### 4.10 Local storage model

All keys are prefixed `nycev.`. Every read is wrapped in try/catch, and the app falls back gracefully when storage is unavailable.

| Key | Shape | Notes |
|---|---|---|
| `nycev.saved` | `{ v:1, items: { [slug]: { savedAt, snap } } }` | `snap` = `{ title, local_date, local_time, all_day, venue_name, address, borough, price_tier, price_min, price_max, url, lat, lng }` so the save survives a rescrape or removal |
| `nycev.hidden` | `{ v:1, slugs: [...] }` | Un-hide from the Filters sheet |
| `nycev.swipe` | `{ v:1, seen: { [slug]: "skip"\|"save" }, at }` | Feeds personalization later; trimmed to the last 90 days |
| `nycev.filters` | `{ v:1, when, free, cats, boroughs, near? }` | Remembered between visits. `near` holds the label and radius only, not precise coordinates, unless the user chose a point |
| `nycev.exclude` | existing | Keep the key so current users' settings still load |
| `nycev.base` | existing | Map style |

### 4.11 Personalization

Deferred. v1 is strictly chronological and filtered. The swipe and save signals in `nycev.swipe` exist so that light "more like this" ranking can be added later, on the device, without a redesign.

### 4.12 Defaults assumed

- Saved events keep a snapshot of their fields (above).
- Hidden events can be un-hidden from the Filters sheet.
- No onboarding screens.

---

## 5. Phased build plan

### Phase 1: foundations (coverage, cards, detail, filter bar)

**Scope**
1. **Geocoding backfill job.** A queued job kind that geocodes published upcoming events with null lat/lng, using `nycev_geocache` and a per-tick budget. Add a "Geocode backfill" button in admin.
2. **Compact Feed card** to replace the current card.
3. **Event detail view** at `/e/<slug>`, or the `?e=` fallback (see 4.2).
4. **Sticky filter bar** with the When presets and Free, plus one unified Filters sheet that includes Sources.
5. **Location chip** shared by List and Map.
6. Filters remembered in `nycev.filters`.
7. One time formatter and one maps-link helper.

**Files touched**
- `site/index.html`
- `site/feed.js`, likely split into modules: `feed.js`, `detail.js`, `filters.js`
- `site/feed.css`
- `functions/feed-data.js`: Tonight/Weekend time bounds; an `id`/slug lookup for detail
- New `functions/event.js`, if server-rendered detail is needed
- `functions/lib/queue.js` and new `functions/lib/geocode-backfill.js`
- `functions/admin-action.js`
- `site/admin.js`

**Acceptance criteria**
- At least 60% of upcoming events with an address or venue have coordinates.
- At 390px wide, the first screen shows the filter bar and at least 4 events.
- Tapping a card opens detail, and Back returns to the same scroll position.
- An active radius is visible as a chip in the Feed and can be removed there.
- A single "Filters" dialog. Its badge counts every active filter.

### Phase 2: saving and calendar

**Scope**
- Bookmark on cards and on detail, with an Undo toast.
- The Saved tab with its agenda.
- Snapshots of saved events.
- Per-event `.ics` file and Google Calendar link.
- Add all `.ics`.
- Share / copy link on detail.
- The bottom tab bar on mobile and the top nav on desktop.

**Files touched**
- `site/index.html`
- `site/feed.js` (plus new `saved.js` and `ics.js`)
- `site/feed.css`

**Acceptance criteria**
- Saves survive a reload and a rescrape.
- An event removed from its source still shows in Saved, tagged "no longer listed".
- The `.ics` file imports correctly into Apple Calendar and Google Calendar with the right local time.
- The Saved empty state links to Swipe and to Feed.

### Phase 3: swipe deck

**Scope**
- Swipe tab with the preset stacks.
- Pointer-event swipe gestures with reduced-motion fallbacks.
- Skip / Save / Hide buttons.
- End-of-stack handoff to the next stack.
- `nycev.swipe` signals.
- Hidden list with un-hide in the Filters sheet.

**Files touched**
- `site/index.html`
- New `site/swipe.js`
- `site/feed.css`

**Acceptance criteria**
- Saving with a right swipe shows up in Saved immediately.
- Hidden events never appear in Feed, Swipe or Map.
- Everything works with the keyboard (arrow keys + buttons) and with a screen reader (buttons).
- Swiping holds 60 fps on a mid-range phone.

### Phase 4: personalization and public launch

**Scope**
- Light on-device ranking boosts based on saves and skips (category, venue, price).
- Everything in the pre-launch checklist (section 7).
- Turn off the org gate.
- OG / link-preview tags for `/e/<slug>`.

**Files touched**
- `site/feed.js`
- `functions/*.js` (auth)
- `forma.yaml`
- `README.md`

**Acceptance criteria**
- Every item in the checklist is done.
- A shared `/e/<slug>` link shows a preview card and opens without a sign-in.

---

## 6. Known issues (ranked)

P0 = security or blocks going public · P1 = wrong behavior users hit · P2 = inconsistency or polish · P3 = code hygiene.

| # | Pri | Issue | Where |
|---|---|---|---|
| 1 | P0 | Admin endpoints have no auth: `admin-action` approve/reject/enqueue/retry are open POSTs | `functions/admin-action.js`, `functions/admin-data.js` (`"public": true`) |
| 2 | P0 | Debug and ops endpoints are public: `inspect`, `extract-preview`, `classify`, `ingest`, `schedule` | `functions/*.js`; `functions/inspect.js:4` says "remove before launch" |
| 3 | P1 | A map radius silently filters the list; the summary omits it when there are results, and the empty state has no "clear location" action | `site/feed.js:280-286, 840, 844-845, 813-824` |
| 4 | P1 | The map has no loading or error state; `showError()` renders into the hidden list and focuses an element inside the inert page | `site/feed.js:804-812` |
| 5 | P1 | Address search and dropped pins keep radius "Any"; only Near me defaults to 1 mi | `site/feed.js:316, 334, 636` |
| 6 | P1 | Admin action errors aren't shown; `{ok:false}` is treated as success | `site/admin.js:112` |
| 7 | P1 | Admin "upcoming" and "missing" counts use the UTC date | `functions/admin-data.js:20` |
| 8 | P1 | Free-tier mismatch: the client counts `free_w_purchase` as free (`site/feed.js:78, 376`), but the server filter doesn't (`functions/feed-data.js:16`). The rail colors any tier that isn't paid or unlisted as free | `site/feed.js:993` |
| 9 | P2 | Both dialogs are titled "Filters"; the list's Filters button shows only Sources | `site/index.html:90, 119` |
| 10 | P2 | The two Filters badges count different things | `site/feed.js:289-292` vs `:727-731` |
| 11 | P2 | Custom range is missing from the map filters dialog, and no chip is pressed when it's active | `site/feed.js:167` |
| 12 | P2 | Range lengths are inconsistent (7→+6, 30→+29, 90→+90); the server default is +7 | `site/feed.js:9-14`, `functions/feed-data.js:75` |
| 13 | P2 | `#map-note` messages are overwritten by the coverage note on every render | `site/feed.js:627` |
| 14 | P2 | A deep link to `#map` shows nothing until data loads, and has no pushed history entry | `site/feed.js:833` |
| 15 | P2 | "No interests to filter by" shows before the first load | `site/feed.js:141, 1103` |
| 16 | P2 | Four time formatters with different output | `site/feed.js:56, 378, 950, 956` |
| 17 | P2 | Two different Google Maps links (text search vs directions) | `site/feed.js:960-965` vs `:446` |
| 18 | P2 | The sources list has no CSS (`.f-srclist`, `.f-src-row`, `.nm`, `.n`) | `site/index.html:127`, `site/feed.js:710-722` |
| 19 | P2 | `app.css` (admin) loads on the feed and leaks global button, link and heading styles | `partials/header.html` |
| 20 | P2 | Tabs lack `role=tabpanel` and arrow-key handling; `aria-controls="mapapp"` points to a region | `site/index.html:40-43` |
| 21 | P2 | "Choose which sources…" fakes a click on a button inside the inert page; focus may return to an inert element | `site/feed.js:344` |
| 22 | P2 | Category chips on cards don't show their parent category | `site/feed.js:916-924` |
| 23 | P3 | "Reset" and "All" in the Sources sheet do the same thing | `site/feed.js:743, 745` |
| 24 | P3 | `admin-data` never returns `ok:true` | `functions/admin-data.js:33` |
| 25 | P3 | The Escape handler reads Leaflet's private `map._popup` | `site/feed.js:269` |
| 26 | P3 | `tap: true` map option is likely a no-op in Leaflet 1.9 (unconfirmed) | `site/feed.js:631` |
| 27 | P3 | Dead check: `locationBlock()` always returns a node | `site/feed.js:1011-1012` |
| 28 | P3 | Duplicate screen-reader classes `.sr` / `.f-sr` | `site/feed.css:103, 166` |
| 29 | P3 | `.f-tags` margin defined twice | `site/feed.css:94, 107` |
| 30 | P3 | `.f-pin` is referenced but unused; `.f-daysec`, `.f-src`, `.ln` have no CSS | `site/feed.css:254`, `site/feed.js:853, 1019, 423` |
| 31 | P3 | Duplicate `<meta charset>` | `site/index.html:1` + `partials/header.html` |
| 32 | P3 | The `free_w_purchase` tier is never produced by ingest | `functions/lib/normalize.js:50-59`, `functions/lib/extract-run.js:149-159` |
| 33 | P3 | README is outdated: "gate-check spike", `functions/spike.js` | `README.md` |
| 34 | P3 | `inspect` hardcodes the `recess-grove` slug | `functions/inspect.js:51` |

---

## 7. Pre-launch checklist (before removing the org gate)

**Security**
- [ ] Put auth on `admin-data` and `admin-action`: make them private and add an admin token or Forma role check. Gate `admin.html` too.
- [ ] Remove or make private `inspect`, `extract-preview`, `classify`, `ingest` and `schedule`.
- [ ] Rate-limit or cache-protect `feed-data` (it already has `s-maxage=300`; check the costs of the uncached path).

**Correctness**
- [ ] Fix the Free-tier mismatch (#8) and the admin date (#7).
- [ ] Stop loading `app.css` on the feed: split the header partial or scope the admin styles.

**Sharing and privacy**
- [ ] OG/Twitter meta on `/` and `/e/<slug>`; a real `<title>` per page.
- [ ] Privacy note: location stays on the device, saves stay on the device, external links leave the site.
- [ ] Check OSM tile usage policy and attribution for public traffic; consider a tile provider with a key.
- [ ] Check Leaflet's SRI hashes and pin them.

**Docs and data**
- [ ] Rewrite `README.md` (architecture, deploy, tests, sources).
- [ ] Review each source's terms and robots rules (`docs/source-notes.md`); make sure source attribution and links stay on the detail page.
- [ ] Decide whether to remove Fixers Collective from `functions/lib/sources.js` or keep it disabled.
