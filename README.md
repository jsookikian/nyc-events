# nyc-events

A small site listing events around New York (free and paid), filterable by interest, date and price. Built as a Forma managed space (`functions/` + Database), deployed from this repo.

Status: gate-check spike. `functions/spike.js` fetches one source's JSON-LD events, geocodes one address and writes rows, logging timings, to confirm the approach works on hosted Forma before building more.

Events are shown as metadata plus a link back to the source.
