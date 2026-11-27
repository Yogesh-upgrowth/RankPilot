# Search gap scan

Wider coverage than the autopilot: instead of the top few pages, it looks at every page with at least `minImpressions` in Search Console (up to `maxPages`) and checks whether searchers' repeated words are answered on the page but missing from its meta description (and, when the strategist engine supports it, the title or an answer block).

- `POST /api/v1/search-gaps` body `{siteUrl, days=90, minImpressions=15, maxPages=60}` returns `202 {id}`.
- `GET /api/v1/search-gaps/:id` returns `{id, status, progress{done,total}, snapshotId, pages[], summary{scanned,gaps,unreachable}, error}`.
- Each page: `status` is `gap`, `no_gap`, `unreachable` or `pending`; `gaps[]` has `{kind, term, proposed, basis}`.

It is light on the site: one page fetch each (the same fetcher Agent 1 uses), no 8-stage audit, no robots/sitemap lookups, 2 at a time with a pause of about 300 ms. A page that times out is retried once at the end of the run, then listed as `unreachable` with the error; it is never dropped or guessed. Nothing is changed on any website. Interrupted scans are marked failed on restart (`recoverInterruptedScans`).
