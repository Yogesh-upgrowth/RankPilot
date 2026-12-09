# Known limitations & cost estimate

## Known limitations
1. **Not verified against Redis/BullMQ.** No Redis was available in the development environment. The queue code (`queues/crawlQueue.ts`, worker in `server.ts`) typechecks and the crawl logic it wraps is fully tested via `QUEUE_MODE=inline`, but the BullMQ path has **not been executed**. Run it once with `docker compose up -d redis` before relying on it.
2. **Firecrawl is verified only against a mocked HTTP layer** (request shape, auth header, response mapping, error mapping). The real API was not called (no key, no spend). The response mapping follows Firecrawl's v1 `/scrape` `rawHtml` format as understood at implementation time; confirm against their current docs.
3. **Playwright was verified with a locally installed Chrome** on a JS-rendered fixture and on the live React site astrokundli.app (28 URLs). Not tested in Docker/Linux, with `playwright install chromium`, or at scale. Browser sub-request SSRF checks are not IP-pinned (see architecture.md).
4. **Extraction accuracy is not claimed.** Fixture coverage (`docs/test-results.md`) shows the extractor finds elements that exist in synthetic fixtures; a smoke run on 5 real sites behaved sensibly. That is *not* a representative study. Measuring accuracy needs a labelled sample of real sites (suggested: 50-100 across CMS/SPAs/e-commerce/news) and per-element ground truth.
5. **Readability is article-oriented.** Homepages/listing pages can be under-extracted; a `<main>`/`<article>` landmark heuristic mitigates this (python.org: 61 → 397 words) but pages without semantic landmarks may still under-report main content.
6. **Broken links are candidates only** (malformed/placeholder hrefs). Link targets are not requested, so 404 targets are not detected.
7. **Heuristic scoring.** Thresholds (title 30-60, thin <300 words, …) are conventional rules of thumb, not validated against rankings. No semantic relevance/intent analysis (AI integration point reserved). Off-page: interface only, no providers.
8. **Change detection still fetches the page** (no ETag/If-Modified-Since); only storage/downstream work is skipped on equal content hashes.
9. **Crawl job is a single BullMQ job**: a worker crash restarts the crawl from the seeds (idempotent upserts, but repeated fetches). Pause/cancel/resume endpoints are not implemented (the engine supports an AbortSignal; no API wires it).
10. **No authentication/rate limiting on the API**, and no per-user quotas. CORS is open. Add a gateway before exposing it.
11. **JSON-LD/Open Graph parsed, not validated** against schema.org or required-property rules.
12. **International/hreflang** is extracted but not validated (reciprocity etc.).
13. `maxDepth` counts link hops from seeds (sitemap URLs are depth 0). Very large sitemaps are truncated to `maxPages`.
14. Scoring `images` format check infers format from the URL only.

## Estimated scraping cost per 1,000 pages
Only the numbers marked *measured* come from this project; the rest are formulas/assumptions to be replaced with your real prices.

| Component | Estimate |
|---|---|
| **Default path** (fetch + Cheerio + Readability) | **$0 in API fees.** Compute only. *Measured:* 20 pages of react.dev took 8.8 s end-to-end with concurrency 3 and 250 ms per-host spacing (≈2.3 pages/s) → **~7-8 min per 1,000 pages for a single host**, dominated by politeness delays, not CPU. |
| **Playwright fallback** | $0 API fees; ~1-3 s and a few hundred MB RAM per rendered page (assumption, not measured). Only pages flagged `js_dependent`/`empty_body`. |
| **Firecrawl fallback** | `credits = pages_sent × FIRECRAWL_CREDITS_PER_PAGE` (default **1 credit/page - an assumption**). USD = credits × your plan's price per credit (`FIRECRAWL_USD_PER_CREDIT` default 0.001 is a **placeholder, not a quoted price**). Examples per 1,000 crawled pages: 0% fallback = 0 credits; 5% = 50 credits; every page = 1,000 credits. With Playwright enabled, Firecrawl is only reached when Playwright also fails. |
| **MongoDB storage** | *Measured JSON size per extracted page* (no raw HTML): 85 KB (react.dev/learn), 161 KB (bbc.com/news), 329 KB (long Wikipedia article). Rough planning range **0.1-0.3 MB/page → ~100-300 MB per 1,000 pages**, plus ~30 KB per audit. |
| **Redis** | negligible (one job per crawl). |

Per-job actuals are recorded: `CrawlJob.providerUsage`, `estimatedCredits`, `estimatedCostUsd`.

## Competitor analysis (`/analyze`)
| Component | Estimate |
|---|---|
| **Google results** | One search per analysed page (a site sample: one per page, at most `COMPETITOR_MAX_PAGES`). Cached for 7 days, so the same keyword again is free. From the free search chain ($0: Serper's 2,500 searches once, SerpAPI's 250 a month, shared with research runs) unless DataForSEO is chosen; then the cost DataForSEO reports (or `DATAFORSEO_USD_PER_REQUEST`) is stored with the run. The DataForSEO adapter has **not yet been run against the live API from this project** (`npm run check:dataforseo`). |
| **Reading competitor pages** | $0 in API fees: up to 5 plain fetches per page (plus pasted URLs), cached 72 hours. Firecrawl only if `COMPETITOR_USE_FIRECRAWL=true`. |
| **AI competitor pass** | Only with "Use AI": one extra model call per page the AI stage covers (at most 3 in a site plan). Tokens and cost are in the plan's `ai` block. |

Limitations: rankings are checked once for a whole country (or `COMPETITOR_LOCATION`), not per city, device or day; only
the top 10 are parsed and the top 5 read; portals that refuse automated reading are compared on their Google title only;
backlinks and authority are not measured. See `docs/competitor-benchmark.md`.

## Remaining work (not part of Module 1 scope or deferred)
BullMQ run against real Redis · cancel/pause endpoints · API auth · real-site accuracy study · link-target verification ·
conditional requests · off-page provider implementations · AI semantic analyzer · event emission for downstream agents.
