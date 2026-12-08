# Source notes (sources-v1)

Fetched 2026-12-01 with UA `nyc-events-personal-aggregator/0.1 (personal project; link-back only)`, one GET per page, 1 s apart, robots.txt read once. Every site returned 200; no bot walls or challenges seen. Text stats come from running the repo's own `htmlToText` / `feedToText` / `chunkText` offline (llm import stubbed in a temp copy; `functions/lib/text-extract.js` untouched).

Correction to the brief: the real `CHUNK_CHARS` in `text-extract.js` is **4500**, not ~1,400. Chunk counts below are at 4500. At ~$0.0003 per call every source here costs well under a cent per day.

All new entries are `enabled: false`.

## Summary

| Source | Scrape URL | Text chars | Chunks | Dates/times/links survive | Verdict |
|---|---|---|---|---|---|
| The Skint (feed) | /feed/ , max_items 6 | 24.5k (6 posts) | 9 first run, ~1-5 per new post | yes: weekday + mm/dd headers, times, price, link | ready |
| NYC for Free | /events (not homepage) | 56.9k | 14 | dates + ranges + address + link; no price, no times for some | usable, noisy |
| Brooklyn Brainery | /courses | 10.1k | 3 | first session date + time + link; no price/location | ready with caveats |
| Fixers Collective | /events/ | 4.7k | 2 | n/a: archive frozen at Nov 2014 | stale, do not enable |
| Textile Arts Center | /adult-classes/class-calendar/ | 9.4k | 3 | date + link only; time/price in JS app | usable, thin |
| Littlefield | homepage | 5.8k | 2 | date, doors/show time, link; no price; "Load More" hides later | ready, ~9 day window |
| Pioneer Works | /programs | 3.6k | 1 | date or range + link; no time/price | ready |

## The Skint

- robots.txt: allows everything except wp-admin and wpforms uploads. Feed 101 KB, 10 items.
- Gotcha: the newest 3 feed items are all `(SPONSORED)` single-event blurbs. The real daily roundups are items 5, 7, 10 (titles like `TUES-TUES, 11/24-12/1: THANKSGIVING WEEK`), ~15-19k chars each (4-5 chunks). `max_items: 3` would have missed them, so the entry uses 6 (covers newest roundup plus sponsored posts). Chunking is per post, so a new post does not shift older chunk boundaries.
- Roundup text keeps `tuesday, 12/1` headers, `tues 7pm:` times, `$15` prices and `>>` links. Time words are lowercase and abbreviated; year is absent (the prompt handles next-occurrence).
- Skint skips days (post says it is off Thanksgiving week), so some days the feed has nothing new.
- Link hosts are very varied (eventbrite, luma, partiful, instagram, venue sites); `allowed_link_hosts` only drives the "external" flag, so the list is a starter set.
- Waste: sponsored posts are ads; trailing "support us" line. Minor.
- Sponsored posts carry a price/venue block in prose ("FREE ADMISSION", "Warburg Lounge").

Ground truth (from the feed today):
1. 92NY Ceramics Studio Annual Sale: Sat Dec 5 12-7:30 PM, Sun Dec 6 11 AM-5 PM, Mon Dec 7 10 AM-2 PM, free admission, Warburg Lounge, 92nd Street Y. https://www.92ny.org/culture-arts/school-of-the-arts/art-center/ceramics/m/ceramics-annual-sale
2. Louis Vuitton First Fridays at the Frick: Fri Dec 4, 5:30-9:00 PM, free (timed tickets encouraged), 1 East 70th St. https://www.frick.org/programs/first_fridays
3. Wallabout Wonderland Holiday Market: Sat Dec 5, 12-8 PM, "FREE (with add-ons)", Duggal Greenhouse, Building 362, Brooklyn Navy Yard. https://bit.ly/4zF88uk
4. Roundup 12/1: Lincoln Square magical lights ceremony, Tue 4:30 PM, Dante Park, no price. https://www.lincolnsquarebid.org/holidays/
5. Roundup 12/1: PEN America "Writers in the Age of AI", Tue 7 PM, Goethe-Institut New York (Gramercy), $15.

Risk: the 12/1 roundup links `bryantpark.org/.../2024-12-03` (stale URL in the source), so link correctness is only as good as Skint's.

## NYC for Free

- robots.txt: explicitly disallows GPTBot, ClaudeBot, Google-Extended, Applebot-Extended, Meta-ExternalAgent, CCBot, Bytespider, AI2Bot; `User-agent: *` is `Allow: /`. Our UA is not one of the named bots, but the intent is clear; user decided (Q44) to include it.
- Homepage (234 KB) gives only emoji + title + link, **no dates**: unusable. `/events` (693 KB) has ~113 event cards in one static list: category, title, blurb, street address, start date, end date, optional `YYYY-MM-DD|HH:MM|HH:MM,...` per-day schedule, hours, link. The calendar view is JS, but the list view is server-rendered. No pagination seen.
- Mostly brand pop-ups, tree lightings and holiday markets, i.e. low overlap with the DIY/repair/learning focus. Most are multi-week ranges (Nov 9 - Jan 3); the extractor prompt asks for each separate date, so range cards may produce one event at the start date only. Needs a decision on how to model ranges.
- Waste: some cards embed raw JSON blobs (`{"version":1,"locations":...}`) and long blurbs; 14 chunks every day even though little changes.
- Cards have no price text (everything listed is free by premise).

Ground truth (from /events):
1. Holiday Under the Stars: Columbus Circle 2026, Nov 9 2026 - Jan 3 2027, 10 AM-8 PM, 10 Columbus Circle. https://www.nycforfree.co/events/holiday-under-the-stars-columbus-circle-2026
2. Broadway Under The Stars, Thursdays Nov 12 - Dec 17, 5-6 PM, 10 Columbus Cir. https://www.nycforfree.co/events/broadway-under-the-stars
3. Harry Potter Shop Celebrates the Holiday Season (free Sweater Cookies Dec 4), 935 Broadway, 10 AM-8 PM. https://www.nycforfree.co/events/harry-potter-shop-celebrates-the-holiday-season
4. 2026 Chinatown Holiday Market, Nov 20 - Dec 24, 12-8 PM, 115 Bowery. https://www.nycforfree.co/events/2026-chinatown-holiday-market
5. Z100 All Access Lounge 2026, Dec 11, 12-5 PM, 311 W 34th St. https://www.nycforfree.co/events/z100-all-access-lounge-2026

## Brooklyn Brainery

- robots.txt disallows only `/courses/oko-farms-aquaponics-101`.
- Addresses verified on the site's location pages: Prospect Heights Brainery 190 Underhill Ave, Brooklyn 11238 (B/Q 7th Ave, 2/3 Grand Army Plaza); Park Slope Brainery 1110 8th Ave, Brooklyn (ZIP not stated on page). The Gemini registry address for Prospect Heights is right; Park Slope is a second location, and some courses are online. The listing does not say which location a class is at, so `venue_hint` is only a default.
- Listing: three lines per course (empty-label link, title link, `Tue. December 1, 6pm` link), so URLs are tripled in the text (waste, but small). Only the first session date shows; `+ more` means later sessions are on the course page. No price.
- Pseudo-events to drop: "Brainery Annual Membership" and "Gift Certificates" (dated Dec 7, 12am). The list also has an out-of-order tail (Dec 8, 10, 12 after January items).
- No pagination or load-more; "past course listings" are a separate page.

Ground truth:
1. Introduction to Gouache Painting, Tue Dec 1, 6 PM. https://brooklynbrainery.com/courses/introduction-to-gouache-painting
2. Watercolor Fundamentals: The Very Basics, Wed Dec 2, 6 PM (+ more sessions). https://brooklynbrainery.com/courses/watercolor-fundamentals-the-very-basics
3. Teeny Tiny Screen Print Project, Thu Dec 3, 6:30 PM (+ more). https://brooklynbrainery.com/courses/teeny-tiny-screen-print-project
4. Hand Embroidered Felt Holiday Ornaments, Sat Dec 5, 11 AM. https://brooklynbrainery.com/courses/hand-embroidered-felt-holiday-ornaments
5. Collage Greeting Cards, Sat Dec 5, 1:30 PM. https://brooklynbrainery.com/courses/collage-greeting-cards

## Fixers Collective (stale)

- robots.txt only blocks wp-admin. But `/events/` and the homepage are the same WordPress archive; newest post is "Session - 11/20", published November 13, **2014** (Proteus Gowanus, 543 Union St). No current schedule is published. The "every third Thursday" sentence is inside that 2014 post, so it is unreliable.
- Entry stays disabled with a STALE note. The recurrence-rule design is moot for this site until a live source (newsletter, calendar, social) is identified; I did not look beyond the site itself.
- No ground-truth upcoming events exist on the page.

## Textile Arts Center (extra)

- robots.txt blocks wp-admin only. Address from the footer: TAC Brooklyn, 505 Carroll St, Brooklyn, NY 11215.
- Homepage and `/adult-classes/class-calendar/` carry the same class list (title, `December 5-6, Sunday & Saturday`, registration link). Start time and price are only in the ActiveNet app (`campscui.active.com`), so events publish with null time and unlisted price. Entry points at the calendar page (3 chunks); homepage is 2 chunks but includes fundraising copy.
- Class types: After Workshop, Weekend Intensive, One Day Intensive, 4-5 Week series (date range plus weekday).

Ground truth:
1. After Workshop Tapestry Weaving, Tue Dec 1.
2. Weekend Intensive Machine Knitting 101, Dec 5-6 (Sat & Sun).
3. One Day Intensive Darning, Sat Dec 5.
4. One Day Intensive Block Printing, Sun Dec 6.
5. After Workshop Embroidery, Tue Dec 8. All link to `https://campscui.active.com/orgs/TextileArtsCenter#/selectSessions/3833437/filter/session=...`. Also: AIR 18 Open Studios, Dec 13, 12-3 PM (homepage announcement only).
The site is closed Nov 23-29 per its banner.

## Littlefield (extra)

- robots.txt allows all. Address from the footer: 635 Sackett St, Brooklyn, NY 11217 (between 3rd and 4th Aves).
- Homepage lists 27 shows through Dec 9, each with weekday, `December 1, 2026, 7:00 pm - 10:00 pm`, `Doors:`/`Show:` times, `Min. Age`, blurb and a `GET TICKETS` link. A JS "Load More..." button hides everything after; with a daily run you only ever see the next ~9 days (acceptable). No prices. The same show can appear as two sets.
- Link host is littlefieldnyc.com (`/event/?wfea_eb_id=...`, Eventbrite-backed).

Ground truth:
1. Jeff Scheen Special Taping featuring Jeff Arcuri, Tue Dec 1, 7 PM and 9:30 PM sets, 21+.
2. REAL-ASIAN-SHIPS: The Dating Show For Asian Americans, Wed Dec 2, 8 PM (doors 7), 21+.
3. Dear Kiko: The Musical Advice Show, Thu Dec 3, 7:30 PM (doors 7), 21+.
4. AFROBEATS & FRIENDS, Fri Dec 4, 11 PM (to 4 AM Dec 5), 21+.
Links follow the pattern `https://littlefieldnyc.com/event/?wfea_eb_id=<id>`.

## Pioneer Works (extra)

- robots.txt allows `*` except `/_dev/ /_internal/ /drafts/ /api/`. Address from /visit: 159 Pioneer Street, Red Hook, Brooklyn (ZIP 11231 not on the page).
- Homepage shows only ~6 curated highlights; `/programs` (1.3 MB HTML but 3.6k text, 1 chunk) lists upcoming plus a "Past Programs" section. Cards carry a type word (`class`/`program`), a date or range, title and link. No times, no prices. Many are exhibitions with long ranges.

Ground truth (/programs):
1. Energy Build (class), Sat Dec 5. https://pioneerworks.org/classes/energy-build-dec-5
2. ASL Tour of There's no me without you, Sun Dec 6. https://pioneerworks.org/programs/ASL-tour-of-there-s-no-me-without-you
3. Press Play 2026 (books, records, art fair), Dec 12-13. https://pioneerworks.org/programs/press-play-2026
4. Supper Club with Chama Mama, Wed Dec 16. https://pioneerworks.org/programs/supper-club-with-chama-mama
5. Son Lux with Samora Pinderhughes et al., Dec 18-19. https://pioneerworks.org/programs/son-lux

## Cross-cutting risks

- Time-less listings (Textile Arts Center, Pioneer Works, Brooklyn Brainery partly) will publish events with null time; check the UI handles it.
- Range events (NYC for Free, Pioneer Works exhibitions, TAC multi-week courses) depend on how the extractor/validator treats start/end ranges.
- No prices on most listing pages; events will show "Price not listed".
- The worktree was cut from the scaffold commit and lacked `functions/lib/*`; `sources-v1` was branched from `main` (e467869) instead.

# Sources v2 research (2026-12-08)

Probed 49 candidate pages (libraries, parks, museums, gardens, music/comedy venues, bookstores, markets, listing sites)
with the project UA, ~1 s apart: robots.txt for `*`, AI-crawler groups named in robots.txt, schema.org events in
JSON-LD on the listing page, The Events Calendar REST API (`/wp-json/tribe/events/v1/events`), Squarespace
`?format=json`, RSS/iCal links, and whether the page text carries event dates and times. Nothing enabled yet.

## Findings

- **JSON-LD on listing pages is rare.** 1 of 49 (Prospect Park Alliance). Most sites put it on event detail pages only.
- **~12 sites block plain HTTP clients** (403/429 or a bot challenge): Brooklyn Museum, The Met, MoMA, Hudson River
  Park, Joe's Pub, Brooklyn Bowl, The Bell House, Caveat, Books Are Magic, McNally Jackson, Greenlight, Brooklyn Flea,
  Brooklyn Public Library. NYC Parks (nycgovparks.org/events) returned 403 too.
- **Client-rendered (no text without JS):** NYPL, Bowery Presents, 92NY, Union Pool, Baby's All Right, Madison Square
  Park, Brokelyn (its `?ical=1` export is empty).
- **robots.txt names AI crawlers** (like NYC for Free, Q44): Bryant Park, Union Square, New Museum, Union Pool, Baby's
  All Right, Brooklyn Flea, Gothamist, Joe's Pub, Central Park Conservancy, BPL. Our UA is not named; `*` is allowed.
- **Events RSS feeds are post feeds**: NYBG `/event/feed/` and Brooklyn Bridge Park `/events/feed/` carry publish
  dates, not event dates. Not usable as-is.
- Our JSON-LD extractor accepts only `@type: "Event"` exactly; `MusicEvent`/`ComedyEvent`/arrays are dropped. Worth
  widening before adding any JSON-LD venue (no candidate here needed it).

## Recommended

| Source | How | Volume | Notes |
|---|---|---|---|
| **Prospect Park Alliance** | The Events Calendar REST API, `https://www.prospectpark.org/wp-json/tribe/events/v1/events?start_date=<today>&per_page=50`, paged (`next_rest_url`) | 511 upcoming (11 pages); ~2-5/day in December | No model calls. Start/end time, `cost` ("Free"), image, categories, tz. `venue` empty (all in Prospect Park, Brooklyn). robots.txt `Disallow:` (empty). Recurring items (Skate with Santa x8, greenmarkets) map to series. Needs a new `tribe-api` extractor. Listing page JSON-LD has only 12. |
| Elsewhere | html-llm, `https://www.elsewhere.club/events` | ~36 dated shows (Dec) | "Tue, Dec 8 / artists / room / 7:00 PM / Buy Tickets"; clean. Venue 599 Johnson Ave, Brooklyn. |
| Whitney | html-llm, `https://whitney.org/events` | ~19 | Full dates + times (tours, talks). Mostly paid admission. |
| Bronx Museum | html-llm, `https://bronxmuseum.org/events/` | ~30 | Dates + times; Bronx coverage (currently ~0). |
| Wave Hill | html-llm, `https://www.wavehill.org/calendar` | ~17 | Bronx; dates + times. |
| Brooklyn Bridge Park | html-llm, `https://brooklynbridgepark.org/events/` | ~20 | Free nature/family programs; page also has a weather/tide widget with dates (noise). |
| Museum of the City of NY | html-llm, `https://www.mcny.org/events` | ~8 | Small but clean. |

Not recommended now: Brooklyn Botanic Garden (`/visit/calendar` is a day grid, events load per day), Central Park
Conservancy and NYBG (no dates in page text), Bryant Park (shows today only), Secret NYC (editorial listicles),
Comedy Cellar (no dates in text), Lincoln Center (calendar URL redirects home), BAM / Queens Museum / Public Records
(URLs 404; find the current calendar URL first).

The html-llm sources each add ~1-3 chunks a day to a queue that currently runs ~1 model call per 15-minute tick, so
fix tick throughput before enabling several of them.

## Sources v3 (2026-12-08): more structured sources from the manifesto + a wider probe

Re-probed the manifesto registry and ~140 NYC org sites for structured calendars (JSON-LD, The Events Calendar REST API, RSS/iCal).

- **Added, tribe-api (no model calls):** green-wood, queens-botanical, queens-farm, fort-tryon, randalls-island, riverside-park, flatiron-nomad, van-cortlandt-house, staten-island-museum, louis-armstrong-house, wyckoff, poets-house, mocada, city-parks-foundation. ~290 events in 90 days at probe time.
- **Added, jsonld:** luma-nyc (registry source; city page is an ItemList of 20 Events). The JSON-LD extractor now accepts Event subtypes and ItemList/@graph nesting.
- **Skipped:** LES Ecology Center (tribe, but 67 rows are compost drop-off sites titled by location); TodayTix (TheaterEvent startDate is the run's opening date, so long runs would look like one-night events); NYC Open Data permitted events (no links, mostly street closures); NYC Parks events (403 to our UA, and the Open Data listing stopped in 2019).
- **Blocked to our honest UA (Q44: stay out):** Screen Slate (403 now), nycgovparks.org, Hudson River Park, MoMA, AMNH, Met (429), Brooklyn Museum (429), Strand / McNally Jackson / Greenlight / Book Culture / WORD (403), Tenement Museum, NY Historical.
- **Still html-llm candidates:** Whitney, Bronx Museum, Wave Hill, MCNY, Elsewhere, Brooklyn Bridge Park, Issue Project Room, Lincoln Center, BRIC, National Sawdust, NY Society Library (AI-ban, allowed per Q44), Salmagundi. Hold until the chained ticks are proven live.
