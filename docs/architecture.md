# Architecture

This page covers the scraper (Module 1). For the whole system (the closed loop, approvals, the URL inventory, new pages,
content intelligence and the job queue) see [system-overview.md](system-overview.md).

## Goals
- Module 1 is self-contained under `src/modules/scraper`. Future agents become sibling modules (`src/modules/research`, …) that
  depend only on the **output contract** (`types/index.ts`, documented in [future-agents.md](future-agents.md)), never on scraper internals.
- Everything network-facing goes through one hardened HTTP client; everything scoring-related is pure and deterministic.

## Flow

```
API (Express, zod validation)
  |
  |-- POST /crawl/url ---------> crawlOne (sync) ----+
  |-- POST /crawl/domain|sitemap|urls -> startCrawl --+--> CrawlProject + CrawlJob created
                                         |
                              BullMQ queue (or inline)  --> executeCrawlJob(jobId)
                                                              |
                          resolve seeds (url | list | sitemap | domain = root + sitemap discovery)
                                                              |
                                   CrawlEngine  (BFS, dedupe, depth/page limits, robots, delay,
                                                 concurrency, retries/backoff, redirect handling)
                                                              |  per URL
                                   ScrapeService  --> FetchProvider -> extractPage -> quality check
                                                          | (only if needed)
                                                          +-> PlaywrightProvider -> FirecrawlProvider
                                                              |
                                   savePage (upsert by projectId+normalizedUrl, content-hash skip)
                                                              |
                          after crawl: auditProject (duplicate maps once -> scorePage -> SEOAudit upsert)
```

## Key decisions

| Decision | Reason |
|---|---|
| **One BullMQ job per crawl**, not per URL | Per-host politeness (delay, concurrency, robots crawl-delay) is local state in the engine. Per-URL jobs would need distributed rate limiting. Trade-off: a crash mid-crawl restarts the crawl; page upserts are idempotent so no duplicates result. |
| `CrawlEngine` has no BullMQ/Mongo imports (dependencies injected) | Fully unit-testable with fakes; queue is a thin adapter. `QUEUE_MODE=inline` runs the same engine without Redis. |
| `node:http(s)` with a custom `lookup` instead of global `fetch` | SSRF protection must validate the IP that the socket actually connects to (anti DNS-rebinding). `fetch` offers no connect-time hook without adding undici. Redirects are followed manually so each hop is re-validated. |
| Readability + semantic landmark fallback | Readability targets articles. If a `<main>`/`<article>` holds >2.5x more text than Readability returned (homepages, listings), the landmark wins. No site-specific selectors anywhere. |
| Fallbacks are quality-gated and ordered cheap→expensive | fetch → Playwright (free, local compute) → Firecrawl (paid). Paid calls only happen when the free options failed. |
| Scoring is pure `scorePage(page, siteContext, config)` | Same input → same output; cross-page facts (duplicates) are passed in, computed once per project with grouped aggregations. |
| `not_evaluated` instead of guessing | Checks lacking data (no crawl context, AI relevance, off-page) are excluded from the score, never rewarded or penalized. |
| One current `SEOAudit` per page (unique `pageId`) | Re-audits replace; the document is always "latest". History is not a Module 1 requirement. |
| Raw HTML not stored by default | Future agents consume normalized data; `STORE_RAW_HTML=true` opts in. |

## SSRF defences (`utils/ssrf.ts`, `utils/safeHttp.ts`)
1. Protocol allow-list (http/https), no URL credentials, port allow-list (80/443 by default).
2. Blocked hosts: `localhost`, `*.localhost`, `*.local`, `*.internal`; IP literals checked against private/loopback/link-local/CGNAT/multicast/reserved IPv4 and IPv6 ranges, including IPv4-mapped IPv6.
3. DNS is resolved up front (early 400) **and** again at connect time inside the socket `lookup`; a hostname with *any* private answer is refused.
4. Redirects are never followed automatically; each `Location` is re-validated; max 5 hops.
5. Response size cap, total timeout, content-type check for page fetches.
6. Playwright: every browser sub-request is checked against the same policy. **Limitation:** this check is not IP-pinned, so run the worker in a network-isolated environment in production.
7. Firecrawl: the target URL is validated locally before being sent to the third party.

## Adding a future agent
Create `src/modules/<agent>/`, read pages through the stored `ExtractedPage` / `SeoAuditResult` contract
(`GET /pages/:id`, `GET /pages/:id/audit`, or import the types), and register its own router in `app.ts`. No change to Module 1 is needed
unless the contract version bumps.
