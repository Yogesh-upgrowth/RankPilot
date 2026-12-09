# API documentation

Base path `/api/v1`. Interactive docs: `/docs` (Swagger UI), machine-readable: `/openapi.json`.
Errors: `{ "error": { "code", "message", "details?" } }` - codes: `VALIDATION_ERROR` 400, `INVALID_JSON` 400, `UNSAFE_URL` 400,
`NOT_FOUND` 404, `ROUTE_NOT_FOUND` 404, `CRAWL_FAILED` 502, `SERVICE_UNAVAILABLE` 503, `INTERNAL_ERROR` 500.

## Crawl options (all optional, every crawl endpoint)
```json
{ "maxPages": 1000, "maxDepth": 5, "concurrency": 3, "requestTimeoutMs": 15000, "retryAttempts": 2, "retryBaseDelayMs": 500,
  "minDelayMs": 250, "respectRobots": true, "includeSubdomains": false, "excludePatterns": ["/tag/", "\\?replytocom="] }
```
Values are validated and `maxPages` cannot exceed the server's `CRAWL_MAX_PAGES`.

## Endpoints

### POST /crawl/url  - crawl one URL (synchronous)
Body `{ "url": "https://example.com/page", "options"?: {...} }` → **201**
`{ projectId, jobId, pageId, provider, extractionStatus, page: ExtractedPage, audit }`. **502 `CRAWL_FAILED`** (with job failures) when the page cannot be fetched.
4xx/5xx target responses are *stored* (status 201) and flagged in the audit.

### POST /crawl/domain  - start a domain crawl (async)
Body `{ "domain": "example.com" | "https://example.com/start", "projectName"?, "options"? }` → **202** `{ projectId, jobId, status, statusUrl }`.
Seeds: the root URL + the first working sitemap (robots.txt `Sitemap:`, `/sitemap.xml`, `/sitemap_index.xml`), then internal links.

### POST /crawl/sitemap  - sitemap-based crawl (async)
Body `{ "sitemapUrl", "projectName"?, "followLinks"?: false, "options"? }` → **202**. Sitemap indexes and nested sitemaps are expanded. The job fails with a clear error if no URLs are found.

### POST /crawl/urls  - explicit list (async)
Body `{ "urls": ["https://…", …] (1-1000), "projectName"?, "options"? }` → **202**.

### GET /crawl/jobs/:jobId
`{ status: queued|active|completed|failed, progress, totalDiscovered, totalProcessed, successfulUrls, failedUrls, skippedUrls, unchangedUrls, retryCount, providerUsage:{fetch,playwright,firecrawl} (pages fetched, by winning provider, incl. skipped ones), storedByProvider:{fetch,playwright,firecrawl} (pages stored), skippedDetails:[{url,reason: robots_blocked|redirect_to_crawled_page|redirect_off_site,finalUrl?,provider?}] (max 500), estimatedCredits, estimatedCostUsd, failures:[{url,error}] (max 200), error, queuedAt, startedAt, finishedAt }`.

### GET /crawl/projects/:projectId/pages?page=1&limit=20&status=good|thin|failed
Paginated summaries: `{ items:[{_id, requestedUrl, finalUrl, httpStatus, depth, provider, extractionStatus, contentHash, crawledAt, seo:{title,metaDescription}, mainContent:{wordCount}}], total, page, limit, totalPages }` (`limit` ≤ 100).

### GET /pages/:pageId
`{ id, projectId, provider, extractionStatus, qualityReasons, providerTrail, crawledAt, page: ExtractedPage }` - the normalized contract, see [future-agents.md](future-agents.md).

### GET /pages/:pageId/audit
Latest stored audit (`totalScore`, `categoryScores`, `checks`, `issues`, `recommendations`, `offPage`, `semanticAnalysis`, `auditedAt`). 404 if never audited.

### POST /pages/:pageId/audit
Re-runs scoring on the stored page (no re-crawl), with current crawl-wide duplicate context, replaces the audit and returns it.

### GET /crawl/projects/:projectId/report
Project roll-up: page/status/provider counts, on-page score average/min/max/distribution, category averages, top issues by affected pages, extraction coverage per element, lowest-scoring pages, job usage/cost. `offPageScore` is `{available:false}`.

## Authentication
None in Module 1 (no users yet). Put it behind a gateway/VPN before exposing; CORS is open by default.

## Agent 2: SEO Improvement Strategist (`/api/v1/seo-improvement-plans`)

Same API-key protection and rate limit as the audit routes. Full schema: `docs/seo/module-2-recommendation-schema.md`.

| Endpoint | Purpose |
|---|---|
| `POST /seo-improvement-plans` | Body: exactly one of `auditId` / `siteAuditId`; optional `regenerate`, `gscSnapshotId`, `competitorBenchmarkId`, `userContext`, `options: { useAi, research }`. **201** new plan, **200** `{reused: true}` when one exists for the audit with the same snapshot and competitor analysis (or neither). **409** if the audit is not completed or the competitor analysis is still running; **400** `BENCHMARK_MISMATCH` for an analysis of another audit |
| `GET /seo-improvement-plans` | List plans (no reports); `?url=` |
| `GET /seo-improvement-plans/:id` | The plan; filter recommendations with `?priority=&category=&status=&pageUrl=` |
| `GET /seo-improvement-plans/:id/report` | `?format=json` or `markdown` (sections A to K) |
| `GET /seo-improvement-plans/audit/:auditId` | All plans for one audit |
| `PATCH /seo-improvement-plans/:id/recommendations/:recommendationId` | `{status: pending\|approved\|rejected, note?}`; `implemented` / `verified` are reserved for a future module |
| `GET /seo-improvement-plans/providers` | AI and research provider status, no secrets |

## Competitor analysis (`/api/v1/competitor-benchmarks`)

Same protection as the audit routes. Details: `docs/competitor-benchmark.md`.

| Endpoint | Purpose |
|---|---|
| `GET /competitor-benchmarks/providers` | Whether Google results are available and from which service (free chain or DataForSEO), the default market and limits; no secrets |
| `POST /competitor-benchmarks/keyword-suggestion` | `{url, gscSnapshotId?}` → `{keyword, source: search_console\|title\|h1, basis, alternatives, searchConsole}` |
| `POST /competitor-benchmarks` | Exactly one of `auditId` / `siteAuditId`; optional `keyword`, `keywords: [{url, keyword}]`, `competitorUrls` (single page only, SSRF-checked), `contentType`, `market {country, language, location?}`, `gscSnapshotId`, `refresh`. **202** started, **200** `{reused: true}` for an identical recent run |
| `GET /competitor-benchmarks/:id` | Status, progress and per page: keyword, Google results, your page and the competitors read (headings, counts, markup), the differences with citations, limitations |

## Agent 1: Google SEO & AIO Auditor (`/api/v1/seo-audits`)

Audits one public page against Google's documented SEO and AI-feature guidance. Full guide: [seo/google-sources.md](seo/google-sources.md),
[seo/scoring-methodology.md](seo/scoring-methodology.md), [seo/audit-limitations.md](seo/audit-limitations.md),
[seo/agent-1-report-contract.md](seo/agent-1-report-contract.md). Swagger: `/docs`. UI: `/audit`. Same API-key and rate-limit middleware as Modules 2-4.

| Method and path | Purpose |
|---|---|
| `POST /seo-audits` | Start an audit. Body: `{ url, targetKeyword?, targetAudience?, contentType?, options?: { aiAssist?, linkCheck?, pageSpeed? } }`. Only `url` is required. **202** with the audit id; invalid or unsafe URLs are rejected with 4xx before anything is stored |
| `GET /seo-audits/:id` | Status, **real stage progress** (8 stages with timestamps), summary scores, counts, error if it failed. `?includeReport=true` embeds the report |
| `GET /seo-audits/:id/report` | The complete `SeoAuditReport` v1.0 JSON, or `?format=markdown`. **409** while running or when the audit failed |
| `GET /seo-audits` | History, newest first. `page`, `limit`, `url` (contains), `status` |
| `GET /seo-audits/knowledge-base` | Knowledge-base version, scoring weights and every rule with its classification, Google source and limitations |
| `GET /seo-audits/providers` | Which AI provider, PageSpeed and link-check settings audits will use (no secrets) |

Audit lifecycle: `queued → running → completed | failed`. Stages: validating URL, fetching webpage, extracting content, analyzing
technical SEO, retrieving Google rules, evaluating rules, calculating scores, generating report. A stage is marked done only when it has finished.
Failure codes: `UNSAFE_URL`, `VALIDATION_ERROR`, `FETCH_TIMEOUT`, `FETCH_NETWORK`, `FETCH_TOO_LARGE`, `FETCH_REDIRECT`, `INTERRUPTED` (server restarted), `AUDIT_FAILED`.

### Site-sample audits (`/api/v1/seo-audits/site`)

| Method and path | Purpose |
|---|---|
| `POST /seo-audits/site` | **One `url`**: pages of that site are chosen from its sitemap (default 5, `pages` 1-10), the starting URL always included. **Or `urls`** (at most 10): audited as given. 202 |
| `GET /seo-audits/site/:id` | Per-page progress (each page is an ordinary audit with its own `auditId`), how the pages were chosen, and the combined `summary` when every page has finished |
| `GET /seo-audits/sites` | Site audit history |

**Choosing pages.** Sitemaps are read from robots.txt `Sitemap:` lines, then `/sitemap.xml` and `/sitemap_index.xml` (sitemap indexes followed, bounded by
`AUDIT_SITE_SITEMAP_MAX_URLS`/`_FILES`), through the SSRF-protected fetcher. With no usable sitemap the starting page's own links are used, and with nothing at all
only the starting page is audited; `selection.note` always says which happened and when fewer pages were found than requested. The sample is deterministic and
spread across the site's sections (first path segment, shallowest page of each section in turn). Pages from another host, files (pdf, images, xml), and utility
pages (login, cart, admin, feeds, search) are never chosen.

**Summary.** `averageSeoScore` and `averageAioScore` are plain means of the pages that were scored (a blocked page, a PDF or a failed audit is left out and
explained, never counted as 0); `lowest`, `highest`, `spread` and `weakest` keep one weak page visible; `repeatedIssues` lists scored rules that fail or warn on two or
more pages; `crossPage` lists duplicate titles, meta descriptions and main headings, a canonical shared by different pages, and pages whose body text largely repeats (`near_duplicate_content`); `opportunities` is the site-level to-do list (indexing blockers, near-duplicates, shared canonicals, duplicate titles, thin pages, broken links, pages no other audited page links to, optional markup gaps, Search Console), each with its pages, impact and `kind`. Cross-page findings never change a page's
score. A sample is not the whole site: the summary says so.

Limits: at most `AUDIT_SITE_MAX_PAGES` (10) pages per request, validated before anything is stored; pages run through the shared audit queue (`AUDIT_MAX_CONCURRENT`).
CLI: `npx tsx scripts/audit-site.ts <url> --pages 5` or `--urls "u1,u2"`.

## Backlinks (`/api/v1/backlinks`)

Same API-key protection and rate limit as the other routes. Free sources only; how they fit together:
`docs/free-stack.md` section 5.

| Method and path | Purpose |
|---|---|
| `GET /backlinks/status` | Each source (Bing, Search Console CSV, other CSV, Common Crawl, our re-check): set up or not, schedule, last run; what is held |
| `GET /backlinks/settings` | `{ours, competitors}`. `ours` defaults to the closed loop's sites until set |
| `PUT /backlinks/settings` | `{ours?, competitors?}`: domains or URLs, cleaned to registrable domains, at most 25 each |
| `GET /backlinks/summary?domain=` | Linking sites (total and by source), links by check status, Common Crawl authority (0-100, place, release) |
| `GET /backlinks/gap` | Sites linking to at least `min` competitors (default 2) and not to us, best first. `?competitors=a.com,b.com&min=&limit=&platforms=true`. Search engines, app stores, hosting and social networks are left out unless `platforms=true`, and named in `platformsSkipped` |
| `GET /backlinks/links?target=&status=` | Linking pages, with anchor, `rel` and check status (`unverified`, `live`, `gone`, `error`) |
| `POST /backlinks/sync/bing` | `{siteUrl}`: read Bing Webmaster Tools now (needs `BING_WEBMASTER_API_KEY`; also runs weekly) |
| `POST /backlinks/import/csv` | `{target, source: gsc\|csv, csv}`: comma or tab separated, columns matched by name, at most 50,000 rows |
| `POST /backlinks/import/commoncrawl` | `{release, totalDomains, finalize?, targets: [{domain, rank?, refDomains: [{domain, harmonicPos, ...}]}]}`. Sent in parts; `finalize` on the last part removes the previous release |
| `POST /backlinks/verify` | `{target?, max?}`: re-check linking pages now (also runs daily) |

The monthly GitHub Action (`.github/workflows/backlinks-commoncrawl.yml`) uses `/api/v1/backlinks/workflow/settings`
and `/api/v1/backlinks/workflow/import/commoncrawl`. Those two accept either an API key or a GitHub OIDC token from
that workflow, in this repository, on its production branch.

## Keyword volumes and ideas (`/api/v1/research`)

Free sources, best first, each figure stored with its source and date; how they fit together: `docs/free-stack.md`
section 3. Country and language default to `IN` and `en`.

| Method and path | Purpose |
|---|---|
| `POST /research/keyword-ideas` | `{seeds: [up to 10], limit?, volumes?: true}`: ideas from Google Ads, Bing and autocomplete, each with `kind` (seed, question, long_tail, related), `tail` (short, medium, long), `searchVolume` and `volume` (how it was arrived at) |
| `POST /research/volumes/lookup` | `{keywords: [up to 500], fetch?: false}`: stored figures; with `fetch: true` the free services are asked for keywords without a fresh Google figure (spends their free allowance) |
| `POST /research/volumes/import` | `{csv, tool?: keyword_planner\|semrush\|ahrefs\|..., country?, language?}`: a keyword export as text (Keyword Planner's tab-separated file included), at most 900 KB a call; the UI sends a bigger file in parts |
| `GET /research/volumes/status` | The sources in order (set up, resting, today's use), what is stored per source, and the Bing-to-Google ratio in use |

`volume` is `{kind: measured|range|estimate|none, low, high, agreement: agree|single|disagree|estimate_only|none,
detail, observations: [{source, value, low, high, measuredAt}]}`. A figure two sources disagree on keeps both
observations; it is never averaged.

## Checks (`/api/v1/checks`)

What RankPilot checked about its own data and output, one row per subject and check (`pass`, `warn`, `fail`,
`unverified`), with the reason and the evidence; what is checked: `docs/free-stack.md` section 4.

| Method and path | Purpose |
|---|---|
| `GET /checks/summary` | Counts per area (`keyword_volume`, `serp`, `page`, `change`) and status, and the 30 latest failures and warnings |
| `GET /checks?subjectType=&status=&subject=&handoffId=&page=&limit=` | The rows, newest first |
| `POST /checks/handoff` | `{handoffId}`: check every change of a change pack and its pages now; returns the changes that would be held back (`blocked`) and why |
| `POST /checks/keywords` | `{keywords, country?, language?}`: check stored volumes now |

The closed loop runs the change-pack check itself before every pull request and leaves out every change in `blocked`.


## Campaigns (`/api/v1/campaigns`)

A campaign takes a group of pages through five steps: choose the pages, see who ranks above them, pick the kinds of
change, check the drafts, publish. The Home and Campaigns screens of `/analyze/` use these routes. Same API-key
protection and rate limit as the other routes; publishing also needs a GitHub sign-in.

| Method and path | Purpose |
|---|---|
| `GET /campaigns/home?siteUrl=` | Search Console totals against the period before (`kpis`, null before the first sync), what Google has per URL group (`coverage`), approvals waiting, the latest campaigns |
| `GET /campaigns/categories?siteUrl=` | URL groups of the inventory with pages in Google, not in Google and not checked yet |
| `POST /campaigns/candidates` | `{siteUrl, source: template\|gsc\|paste, template?, urls?, filter?: all\|in\|out\|unchecked\|p2\|few\|falling, page?, limit?}`: the pages of a source, best chance first (positions 4-20 with views, then other pages Google shows), with Search Console figures where there are any. `gsc` is Google's page 2: positions 8-20 with 50 or more views |
| `GET /campaigns/fix-types` | The kinds of change, grouped as step 3 shows them |
| `GET /campaigns?siteUrl=` | Campaigns, newest first, each with `step` (1-5) and a one-line `line` |
| `POST /campaigns` | `{siteUrl, source, template?, urls?, allExcept?, name?, useAi?}`: `allExcept` takes every page of the source except those. At most 1,000 pages |
| `GET /campaigns/:id` | The campaign. Moves a finished run of drafts on (checks, then the next run) before answering |
| `PATCH /campaigns/:id` | `{name?, urls?, fixes?, ideas?, submit?, useAi?, stage?}`. Pages, changes and ideas are locked once drafting starts (409 `CAMPAIGN_LOCKED`) |
| `DELETE /campaigns/:id` | Deletes it (not while drafts are being made). Pull requests already opened stay |
| `POST /campaigns/:id/competitors` | Step 2: Google's top 10 (India, English) for the main search of the 5 most-viewed pages, from the same source as the competitor analysis (the free search chain, or DataForSEO if chosen; never sample data); reads our page and up to 3 competitor pages (one per site) and lists what they have that ours does not (`ideas`), who holds the top 3 (`share`) and sites linking to them and not to us (`gap`). Without a search service it says so in `notes` |
| `POST /campaigns/:id/drafts` | Step 3's button: drafts the pages in runs of `AI_MAX_PAGES` (5) with AI, 20 without, one run after another. Each finished run is turned into a change pack, sensitive text is held for approval, and every change is checked |
| `GET /campaigns/:id/review` | Step 4: every change per page with `status` (`ready`, `waits` for approval, `held` by a check or a person, `worse`, `off`), the counts, and the approvals waiting |
| `POST /campaigns/:id/publish` | Step 5: `{installationId, repo, base?, submit?}`. One pull request per run of drafts (branch `rankpilot/campaign-<id>-<n>`), leaving out unapproved and held changes; then, as switched on: resubmit the sitemaps (needs `SEARCH_CONSOLE_WRITE`), IndexNow (needs `INDEXNOW_KEY`), move the pages to the front of the URL Inspection list, and track clicks for 28 days. Each step reports `done`, `skipped` or `failed` with the reason. Publishing again only opens pull requests for runs that have none |
