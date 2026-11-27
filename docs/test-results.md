# Test results

Run: `npm test` → **8 files, 137 tests, 137 passed, 0 failed** (~8 s). `npm run typecheck` and `npm run build` clean.
Environment: Windows 11, Node 22, local MongoDB 8.2 (via mongodb-memory-server using the system binary), local Chrome (for the Playwright test).

| File | Tests | What it covers |
|---|---|---|
| `unit/extraction.test.ts` | 14 | Extraction over the fixtures (below), hash stability, malformed/unclosed HTML, coverage matrix |
| `unit/scoring.test.ts` | 18 | Weights = 100, determinism, bounds, severity/evidence/recommendation, multi-H1 = review, alt text, thresholds-not-bonuses, duplicates need context, N/A categories, off-page unavailable ≠ 0, configurable rules |
| `unit/ssrf.test.ts` | 51 | Private/loopback/metadata/IPv4-mapped IPv6 blocking, protocols/ports/credentials, DNS-answer check, connect-time rebinding check, redirects, loops, timeout, size cap, closed port |
| `unit/redirectPolicy.test.ts` | 1 | A redirect to `169.254.169.254` is refused and never connected to (real policy applied to non-local hops) |
| `unit/scrapeService.test.ts` | 12 | Fallback ordering (fetch → Playwright → Firecrawl), no paid call when avoidable, trail/credits/cost, no-fallback behaviour, 404 not retried by fallbacks, `<noscript>` notice ignored, Firecrawl request/response/error mapping (mocked HTTP) |
| `unit/crawlEngine.test.ts` | 16 | Dedupe, tracking params, depth/page limits, domain/subdomain scope, excludes, robots Disallow + Crawl-delay spacing, exponential backoff values, retry policy, 5xx/404 handling, concurrency bound, redirects, provider usage/credits, abort |
| `integration/api.test.ts` | 24 | All 9 required endpoints (+ `/crawl/urls`) against real MongoDB and a local multi-behaviour test site: validation, SSRF 400s, 404s, single-page crawl, redirects, 404 pages, flaky 503 retries, timeouts, non-HTML, JS shell without fallback, domain crawl (sitemap discovery + links + robots + dedupe), pagination, sitemap index crawl, URL list + duplicate detection, content-hash skip, project report |
| `integration/playwright.test.ts` | 1 | Real browser renders a client-side-rendered page that `fetch` sees as an empty shell; provider recorded as `playwright` (skipped automatically if no browser is installed) |

## Required scenarios

| # | Scenario | Where |
|---|---|---|
| 1 | Standard page | `standard.html` |
| 2 | Different ids/classes | `different-ids-classes.html` - same generic code, no selectors |
| 3 | Missing meta description | `no-meta-description.html` |
| 4 | Multiple H1 | `multiple-h1.html` |
| 5 | Missing image alt | `missing-alt.html` (missing vs empty alt, lazy `data-src`, `srcset`, `picture`) |
| 6 | Relative internal links | `relative-links.html` |
| 7 | JSON-LD | `jsonld.html` (`@graph`, multi-type, one malformed block) |
| 8 | Empty content | `empty-content.html` |
| 9 | JavaScript-dependent | `js-dependent.html` (+ real `/spa` rendered with Chrome) |
| 10 | Redirects | `/redirect-a → /redirect-b → /standard` (test site) |
| 11 | Malformed HTML | `malformed.html` + unclosed `<title>` case |
| 12 | Failed URL / timeout | closed port, `/slow` timeout, 503 retries, loop |

## Extraction coverage on the 10 HTML fixtures
Share of fixtures where an element was extracted. **Fixtures intentionally omit elements, so these are not accuracy percentages**;
the assertion is that every element that *is* present in a fixture is extracted (verified individually in the tests above).

| title | description | headings | images | links | main content | structured data |
|---|---|---|---|---|---|---|
| 90% | 70% | 80% | 30% | 40% | 80% | 20% |

(The misses are the empty page, the JS shell, and fixtures that deliberately lack that element.)

## Real-world smoke checks (not a representative study)
Ran `scripts/test-scraper.ts` on bbc.com/news, Wikipedia (SEO article), news.ycombinator.com, python.org, react.dev, example.com and a live
20-page domain crawl of react.dev through the running server (inline queue, real MongoDB): 20/20 pages `good`, 0 failures, 8.8 s, all audited.
Manual spot-check of one finding (react.dev subpages "missing description") against raw HTML confirmed the finding was correct
(only `og:description` present). Smoke checks found and fixed two bugs (Readability under-extraction on homepages; heading sections skipped inside Readability output).
**No extraction-accuracy percentage is claimed.** See `limitations-and-cost.md` for what is unverified.

## Not exercised
BullMQ with real Redis · real Firecrawl API · Playwright on Linux/Docker · load beyond 20 live pages / the 1,000-page limit (limits are unit-tested with fakes) ·
internet-scale robots.txt/sitemap variety.
