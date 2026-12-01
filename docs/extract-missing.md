# Missing detection for llm-text sources

No schema change. State lives in `nycev_events.fetched_at` and the `extract-plan` job rows.

Each daily `extract-plan` run, after fetching and chunking:

1. `refreshListed`: sets `fetched_at = plan time` and `missing_since = NULL` on unreviewed `llm-text` events whose
   `content_hash` is among the CURRENT chunk hashes (the chunk is still on the page unchanged). Chunk jobs also set
   `fetched_at` when they re-extract an event. Halves of a split chunk write the original chunk's hash
   (`payload.parent`) so they are still recognised as listed.
2. `markMissing` (runs BEFORE this plan queues its own chunk jobs, so it judges the previous runs only):
   - takes the last two completed plan jobs P1 (latest) and P2; both results must carry `"missingTrack":1`
     (plans from before this feature never refreshed `fetched_at`, so they cannot be used), and they must be at
     least 12 h apart;
   - skips if any `extract-chunk` job for the source is `queued`/`running`, or `failed` since P1 started
     (shifted chunk boundaries may still be waiting to be re-extracted);
   - sets `missing_since = now` on unreviewed, upcoming, `llm-text` events with `fetched_at < P2.claimed_at`, i.e.
     neither listed unchanged nor re-extracted in P2 or P1: absent across two consecutive completed runs.
3. Events that come back are cleared by `refreshListed` (unchanged chunk) or by the shared upsert in
   `write-events.js` (`missing_since = NULL` on conflict, also for reviewed rows' seen-bump). Reviewed rows are never
   set missing. Nothing is deleted.

Timing: an event that vanishes is hidden at the start of the second plan run after the first one that lacks it
(about 2 to 3 days). The first hides can happen on the 3rd plan after deploy.
Plan results report `refreshed` and `missing` (`{marked}` or `{skipped: reason}`) in the Admin jobs table.

Known tradeoff: if the model omits an event when re-extracting a changed chunk, it is treated as gone until that chunk
changes again.
