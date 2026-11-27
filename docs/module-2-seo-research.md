# Module 2: SEO Research Agent

Turns a Module 1 crawl project (pages + audits) into structured, versioned SEO research: keywords, search intent, SERP and
competitor analysis, content gaps, keyword clusters, page-to-keyword mapping and explainable opportunity scores.
It **only reads** Module 1 data and **only produces research**. It never modifies a crawled page or any website.

> **Read this first: data honesty.** The default provider is `mock`: **synthetic, deterministic development data**, always
> labelled `source: "mock"` and flagged in every report's `limitations`. Real search volume, difficulty, SERPs and competitor
> rankings only come from a configured paid provider (DataForSEO adapter, **not yet verified against the live API**, see
> [Known limitations](#known-limitations)). Missing metrics are `null`, never `0`, and never invented.

## Contents
1. [Architecture](#architecture) · 2. [Research workflow](#research-workflow) · 3. [Providers](#providers) · 4. [Environment variables](#environment-variables)
5. [Database schemas](#database-schemas) · 6. [API](#api) · 7. [Output contract](#output-contract-v10) · 8. [Jobs](#job-processing) · 9. [Caching and cost](#caching-and-cost-controls)
10. [Scoring](#opportunity-scoring) · 11. [Gap analysis](#content-gap-analysis) · 12. [Examples](#examples) · 13. [Testing](#testing) · 14. [Known limitations](#known-limitations)

## Architecture

```
src/modules/seo-research/
  types/        versioned contract + shared types (RESEARCH_SCHEMA_VERSION = "1.0")
  utils/        keywordNormalizer (normalize/dedupe/hash), text (tokens, stemming, stopwords/modifiers, domains)
  providers/    interfaces, mock, dataForSeo, searchConsole, http (timeouts+retries), instrument (cache/batching/usage), factory
  analyzers/    intent, serpAnalyzer, siteKeywords, clustering, pageMapping, gapAnalyzer, competitorAnalyzer, opportunityScoring   (pure, unit-tested)
  services/     researchRunner (pipeline + persistence), researchService (start/query/refresh/output)
  queues/       researchQueue (BullMQ or inline)
  models/ validators/ controllers/ routes/
```

Integration with Module 1 (reused, not duplicated): the same Mongo connection and models (`CrawlProject`, `CrawledPage`, `SEOAudit` are
read by reference), the same `config`/`logger`/error classes/`validate`+`asyncHandler`/`errorHandler`, the same Redis connection and
`QUEUE_MODE`, the same SSRF-safe `safeFetch`/`FetchProvider` and `RobotsService` for the optional competitor-page fetch.
Module 1 changes were limited to: config additions, `requireApiKey`/`rateLimit` added to `shared/middleware`, mounting the router in `app.ts`,
starting the research worker in `server.ts`, merging the OpenAPI paths, and `fileParallelism:false` in `vitest.config.ts`. No Module 1 API contract changed.

Deviations from the suggested layout (kept to the project's existing one-`index.ts`-per-folder convention): five Mongo models live in one
`models/index.ts`; controllers/services are grouped instead of one file per endpoint family. Separate "jobs" for keyword discovery,
SERP research, competitor analysis, content gaps and clustering are **steps inside one research job** (each with its own status, detail and error),
because the stages share in-memory state; refresh has its own two job types (see [Jobs](#job-processing)).

## Research workflow

`POST /research` validates input, fails fast on provider misconfiguration, creates a `SeoResearch` + `ResearchJob`, and enqueues it.
The runner then executes these steps; each one is recorded in `job.steps[]` with `status`, `detail` and `error`:

| # | Step | What it does |
|---|---|---|
| 1 | `load_site` | Reads the project's pages/audits (Module 1). Pages that failed extraction or returned 4xx/5xx are excluded from mapping. Detects the site brand (title segment repeated across pages). |
| 2 | `keyword_discovery` | User seeds, Search Console queries (if available), site keywords (non-brand **title segment and H1 only**, never H2s; "about/our/contact" page labels and brand terms skipped), provider suggestions, competitor-ranked keywords. Normalized and de-duplicated; capped at `maxKeywords` in priority order (seeds > owned queries > site content > suggestions > competitor). |
| 3 | `keyword_metrics` | Batched provider call for volume / difficulty / CPC / competition / trend. Anything the provider does not return stays `null`. |
| 4 | `intent` | Rule-based intent (informational / navigational / commercial / transactional / local / **uncertain**) with confidence, explanation and evidence. Optional LLM layer is an interface only (see limitations). |
| 5 | `serp` | SERPs for up to `maxSerpRequests` keywords (seeds first, then by volume). Analysis: dominant intent from ranking formats, content formats, common topics, questions (People Also Ask), domains. SERP intent is combined with the rule intent (agreement raises confidence, conflict lowers it). People Also Ask questions are added as question keywords (without metrics, then batch-fetched). |
| 6 | `clustering` | Deterministic clustering (see below). |
| 7 | `page_mapping` | Matches every keyword to the crawled pages; builds primary/secondary keyword mappings. |
| 8 | `competitors` | Per competitor: ranking pages (from our SERPs + provider data), keyword overlap, unique opportunities, content topics/formats; optional page fetch; keyword x (site, competitors) comparison table. |
| 9 | `content_gaps` | Six gap types (below). |
| 10 | `scoring` | Opportunity score per keyword; each gap inherits its keyword's score and priority. |
| 11 | `report` | Persists everything, builds summary, data sources, usage and limitations. |

A step that throws is marked `failed`, recorded in `failedSteps`, and the run **continues** with what it has (partial results are saved;
research `status` becomes `partial`). Failures inside a step (one competitor domain, some SERPs) are recorded in `failedSteps` without failing the step.
A checkpoint is saved after `intent`, so keywords survive a later crash. Only "no keywords at all" or "project not found" fails the whole job.

**Clustering.** Leader clustering over keywords sorted by volume: a keyword joins the existing cluster it is on average most similar to if that is
>= `clusterSimilarityThreshold` (default **0.7**, configurable 0.1-1), else starts a new cluster. Similarity = Jaccard over *topic tokens* (stopwords and search modifiers such as
"best/buy/cheap/guide/lightweight" removed, light stemming); when both keywords have SERPs, 40% of the similarity is SERP-URL overlap. Different known intent families
(informational vs commercial/transactional vs local vs navigational) are penalised x0.4 unless their SERPs overlap >= 50%. Each cluster has a name (words in >= 60% of members),
primary keyword (highest volume, else shortest), secondary keywords, majority intent, recommended content type, related pages and a confidence (mean similarity to the primary; 0.5 for singletons).

**Page matching.** `matchKeyword` = 0.30 title + 0.25 H1 + 0.15 URL + 0.15 H2+ + 0.15 body *topic-term coverage*, +0.10 for the exact phrase in title/H1, **multiplied by the square of the
share of the keyword's terms found anywhere on the page** (so a page never mentioning "flat feet" cannot match "running shoes for flat feet"). A page "covers" a keyword at
`mappingMinScore` (default 0.35) and "strongly" at `mappingStrongScore` (default 0.7). Ties go to the page whose own topic is closest to the keyword, then the shorter URL. A cluster counts as covered only if its
primary keyword has a page or a strict majority of members do. This measures how much of a keyword a page's *text* covers; it does not know where the page ranks.

## Providers

```ts
interface KeywordProvider    { getKeywordSuggestions(req); getKeywordMetrics(keywords, { target, force? }) }
interface SerpProvider       { getSearchResults({ keyword, target, depth, force? }) }
interface CompetitorProvider { getCompetitorKeywords({ domain, target, limit, force? }) }
interface OwnedSiteProvider  { getOwnedSiteQueries({ siteUrl, target, limit }) }          // Search Console
// each also exposes: name, cacheable, costPerRequestUsd (null = unknown)
```

| Provider | Selected by | Status |
|---|---|---|
| **mock** | `SEO_RESEARCH_PROVIDER=mock` (default) | Synthetic and deterministic; ~1 in 9 keywords deliberately has no metrics; fictional domains use `.example`. For dev/tests only. |
| **DataForSEO** | `SEO_RESEARCH_PROVIDER=dataforseo` + `DATAFORSEO_USERNAME/PASSWORD` | Suggestions, search volume + difficulty, SERP, ranked keywords. **Written from the v3 documentation as understood at implementation time; verified only against mocked HTTP.** Responses are validated with zod; absent fields become `null`; categorical competition ("LOW") is not converted to a number. Without credentials the API call is never made and `POST /research` returns `503` (it does **not** silently fall back to mock). |
| **Google Search Console** | `settings.useSearchConsole=true` + `GOOGLE_CLIENT_ID/SECRET/REFRESH_TOKEN` | Owned-site queries/clicks/impressions/CTR/position only (last 90 days); never used as a competitor database. You complete OAuth consent yourself and supply the refresh token via env; **an in-app consent flow is not implemented**. Verified only against mocked HTTP. |

Every adapter request has a hard timeout (`RESEARCH_PROVIDER_TIMEOUT_MS`) and a bounded retry budget (`RESEARCH_PROVIDER_RETRIES`, exponential backoff on network/429/5xx only); response bodies are never echoed into errors.
Provider responses are treated as untrusted data (schema-validated, never executed).

## Environment variables

See `.env.example`. Module 2 additions:

| Variable | Default | Purpose |
|---|---|---|
| `SEO_RESEARCH_PROVIDER` | `mock` | `mock` or `dataforseo` |
| `DATAFORSEO_USERNAME` / `_PASSWORD` / `_BASE_URL` | empty / empty / api.dataforseo.com | credentials never logged or returned |
| `DATAFORSEO_USD_PER_REQUEST` | unset | your real price/request; unset => cost reported as `null` (unknown) |
| `GOOGLE_CLIENT_ID` / `_SECRET` / `_REDIRECT_URI` / `GOOGLE_REFRESH_TOKEN` | empty | Search Console (owned sites) |
| `RESEARCH_MAX_KEYWORDS` | 200 | server ceiling; a request's `settings.maxKeywords` can only lower it |
| `RESEARCH_MAX_SERP_REQUESTS` | 20 | hard per-run ceiling on *real* SERP requests (cache hits are free) |
| `RESEARCH_PROVIDER_TIMEOUT_MS` / `_RETRIES` | 15000 / 2 | |
| `RESEARCH_CACHE_TTL_DAYS_METRICS` / `_SERP` | 30 / 7 | provider cache lifetime |
| `RESEARCH_FETCH_COMPETITOR_PAGES` / `RESEARCH_MAX_COMPETITOR_PAGES` | false / 10 | optional, robots-aware, SSRF-safe |
| `API_KEYS` | empty | comma-separated; empty = open (Module 1 behaviour) |
| `RATE_LIMIT_WINDOW_MS` / `RATE_LIMIT_MAX` | 60000 / 120 | in-memory per caller; `0` disables |

## Database schemas

All in `models/index.ts`; Module 1 records are referenced by id, never copied.

| Model (collection) | Key fields | Indexes |
|---|---|---|
| `SeoResearch` | projectId, targetDomain, target, seedKeywords, competitors, settings, status (`pending/running/completed/partial/failed`), providers, summary, intentDistribution, dataSources, providerUsage, failedSteps, limitations, comparison, paramsHash, schemaVersion | projectId, status, paramsHash |
| `ResearchJob` | researchId, projectId, type (`full/refresh_keywords/refresh_competitors`), status (`queued/active/completed/failed`), partial, progress, steps[], failedSteps[], providerUsage[], estimatedCostUsd | researchId, projectId, status |
| `ResearchKeyword` | researchId, keyword, normalizedKeyword, sources[], metrics{volume,difficulty,cpc,competition,trend,source,retrievedAt}, searchIntent, intentConfidence, intent{...}, relatedKeywords, clusterId, opportunity, rank, ownedSite, scoreInputs | **unique (researchId, normalizedKeyword)**, intent, cluster, priority, rank, volume |
| `KeywordCluster` | researchId, name, primaryKeyword, secondaryKeywords, searchIntent, relatedPageIds, recommendedContentType, confidence | unique (researchId, primaryKeyword) |
| `ResearchCompetitor` | researchId, domain, rankingPages[], keywordsRanking, keywordOverlap, uniqueKeywordOpportunities, contentTopics, contentFormats, providerData, note | unique (researchId, domain) |
| `ContentOpportunity` | researchId, type, keywordId, keyword, existingPageIds, competitorUrls, priority, score, rank, scoreDetail, recommendedAction, reason, evidence[], confidence, status | (researchId,type), (researchId,priority,score), (researchId,rank) |
| `PageKeywordMapping` | researchId, pageId, url, primary/secondaryKeywords, searchIntent, clusterId, titleRelevance, headingRelevance, missingSubtopics, recommendations, matchScore | unique (researchId, pageId) |
| `ResearchProviderCache` | key, provider, kind, payload, fetchedAt, expiresAt | unique key, **TTL on expiresAt** |

`rank` = priority tier x 1000 + score, so lists sort "high" before "medium" regardless of raw score.

## API

Base `/api/v1/research`. JSON errors use Module 1's shape `{ error: { code, message, details? } }`; added codes `UNAUTHORIZED` 401, `RATE_LIMITED` 429.
Swagger: `/docs`. When `API_KEYS` is set, send `x-api-key: <key>` or `Authorization: Bearer <key>`; auth runs before validation. Module 1 routes and `/health` are unchanged.

| Method & path | Purpose |
|---|---|
| `POST /` | Start a full research job -> **202** `{ researchId, jobId, projectId, status, deduplicated, statusUrl, reportUrl }`. 400 invalid input / nothing to research from; 404 unknown project; 503 provider misconfigured or queue down. |
| `GET /providers` | Selected/configured providers (no secrets). |
| `GET /jobs/:jobId` | status, progress %, per-step state, failures, provider usage, estimated cost. |
| `GET /:researchId` | Report: summary, intent distribution, top opportunities, clusters, gaps, page mappings, competitor comparison, data sources, usage, failed steps, limitations. |
| `GET /:researchId/output?maxKeywords=` | Full versioned `SeoResearchOutput` (below). |
| `GET /:researchId/keywords` | `page, limit<=100, search, intent, priority, clusterId, hasMetrics, sort=opportunity|volume|difficulty|keyword, order`. Search text is regex-escaped. |
| `GET /:researchId/keywords/:keywordId` | Detail with score breakdown, cluster, best page, mapping, opportunities. |
| `GET /:researchId/clusters` | `page, limit, intent` |
| `GET /:researchId/competitors` | competitor docs + `comparison` table (+ an explicit note that authority/backlinks/traffic are not collected) |
| `GET /:researchId/content-gaps` | gaps with `countsByType`; `type, priority`; `unavailableReason` when there are no usable pages |
| `GET /:researchId/opportunities` | the same findings ranked for action; `type, priority, status` |
| `GET /:researchId/page-mapping` | `search` filters by URL |
| `POST /:researchId/keywords/refresh` | re-fetch metrics (bypasses cache) and re-score -> 202 |
| `POST /:researchId/competitors/refresh` | re-fetch competitor/SERP data (bypasses cache) -> 202 |

Starting research needs only `projectId`; everything else has defaults (`target` US/en, seeds derived from the site, `settings` below). `competitors` accept URLs or domains and are normalized.

```jsonc
// settings (all optional; thresholds are validated and clamped)
{ "maxKeywords": 200, "maxSerpRequests": 20, "serpDepth": 10, "includeCompetitors": true, "includeContentGaps": true,
  "includeKeywordClustering": true, "includeSiteKeywords": true, "fetchCompetitorPages": false, "useSearchConsole": false,
  "clusterSimilarityThreshold": 0.7, "mappingMinScore": 0.35, "mappingStrongScore": 0.7 }
```

## Output contract (v1.0)

`GET /:researchId/output` returns `SeoResearchOutput` (`src/modules/seo-research/types/index.ts`): `schemaVersion`, `researchId`, `projectId`, `targetDomain`, `target`,
`keywordResearch[]`, `keywordClusters[]`, `competitorAnalysis[]`, `contentGaps[]`, `pageKeywordMappings[]`, `opportunities[]`, `summary`, `intentDistribution`, `dataSources[]`, `providerUsage[]`, `failedSteps[]`, `limitations[]`, `generatedAt`.
Additive changes keep `1.x`; renames/removals bump the major version; consumers must check `schemaVersion`. Dates are ISO strings. `contentGaps` and `opportunities` currently carry the same ranked findings (kept as two names so
Module 3 can depend on either meaning). Provider metrics are `number | null` plus `source` and `retrievedAt`; consumers must treat `null` as "unknown".

## Job processing

* Same pattern and Redis connection as Module 1 (`QUEUE_MODE=bullmq|inline`) with its own queue `rankpilot-research`, so slow, rate-limited research never competes with crawling. One job = one research run.
* **Duplicate prevention:** an identical request (same project, target, seeds, competitors, settings, provider) while a run is `pending/running` returns that run with `deduplicated: true`.
* **Progress/status:** `progress` = finished steps / total, with per-step `status/detail/error`. **Retries:** per request inside the HTTP helper (bounded). The BullMQ job itself has `attempts: 1`.
* **Refresh jobs:** `refresh_keywords` (steps `keyword_metrics`, `scoring`: bypasses cache, updates stored metrics and re-scores keywords and opportunities using stored score inputs; a failed refresh leaves stored data untouched) and
  `refresh_competitors` (re-fetch competitor/SERP data, rebuild competitor docs and the comparison table; it does **not** recompute content gaps; re-run research for that). Refreshing a running/failed research is a 400.
* **Not implemented:** cancellation (Module 1 has none either).

## Caching and cost controls

* Per-keyword metrics cache (30 d), SERP cache (7 d), suggestions/competitor-keyword cache; keyed by provider, market and normalized input; TTL-indexed in Mongo. The mock never touches the cache. "Provider returned nothing" is not cached.
* Duplicate keywords never reach a provider within a call; batches of 500; in-flight de-duplication; `force` for refresh.
* Hard ceilings: `RESEARCH_MAX_KEYWORDS`, `RESEARCH_MAX_SERP_REQUESTS` (cache hits do not count), timeouts, retry limits. No provider is called per crawled page.
* Every job reports `providerUsage[]` (requests, cache hits, failures per provider/kind) and `estimatedCostUsd`, **computed only from `DATAFORSEO_USD_PER_REQUEST`**; if no price is configured the cost is `null`. Paid providers are opt-in.
* **Request count per full run** (DataForSEO adapter, defaults): suggestions = 1 per seed; metrics = 2 per 500 keywords (volume + difficulty); SERP <= 20; competitor keywords = 1 per competitor domain. For 3 seeds, <= 200 keywords and 2 competitors that is **<= 3 + 2 + 20 + 2 = 27 requests**; multiply by your real per-request price. No dollar figure is claimed: **provider costs have not been measured** and the $10-$20/month platform target has not been validated for research.

## Opportunity scoring

`scoring version: rankpilot_research_v1`. Each factor is normalised to 0-100, **unavailable factors are removed and the remaining weights renormalised (never counted as zero)**, and `dataCompleteness` reports the share of weight backed by real data.

| Factor | Weight | Value |
|---|---|---|
| businessRelevance | 25% | topic-term overlap with your seeds, business description/industry, and the site's own titles/H1/H2 vocabulary |
| searchDemand | 20% | volume percentile among this research's keywords with volume (log scale if fewer than 5) |
| rankingFeasibility | 20% | 100 - provider keyword difficulty |
| searchIntentMatch | 15% | configurable value of the intent for the business (commercial/transactional 1.0, informational 0.75, local 0.7, navigational 0.2) x (0.5 + 0.5 x confidence); `uncertain` is not scored |
| contentGap | 10% | (1 - best page match) x 100 |
| existingContent | 10% | 100 when a page partly covers it (cheapest win), 50 when strongly covered, 0 when no page |

Priority: >= 65 high, >= 40 medium, else low (configurable), **and "high" is capped to "medium" when data completeness < 0.7**. Every score carries per-factor values, effective weights, explanations and the version.
This is a heuristic for prioritising work, **not Google's algorithm and not a ranking or traffic forecast.**

## Content gap analysis

| Type | Meaning | Action |
|---|---|---|
| `missing_keyword` | competitors rank for it (per SERP or provider data) but no crawled page covers the cluster's primary keyword | `create_new_page` |
| `new_content` | no page covers the cluster and **no competitor evidence exists** (lower confidence; says so) | `create_new_page` |
| `under_optimized_page` | closest page only partly covers its primary keyword (between min and strong) | `optimize_existing_page` |
| `missing_subtopic` | topics repeated across the SERP (uni/bi-grams) that the mapped page never mentions | `add_section` |
| `missing_question` | SERP questions whose *distinguishing* terms (beyond the keyword's own) are absent from the page | `add_faq` |
| `cannibalization` | >= 2 pages that (a) serve the cluster's intent, (b) have near-equivalent own topics (Jaccard >= 0.8 on H1/title topic terms, so a generic page and its specific child are not flagged), and (c) each match >= 2 keywords of the cluster strongly; or Search Console shows >= 2 pages with impressions for the same query. Confidence <= 0.7 without ranking data. Reported as a **candidate**, never a confirmed conflict. | `consolidate_pages` |

Every finding has `evidence[]` (`kind`, `detail`, `source`, optional `url`: e.g. `competitor_ranking` / `serp:mock`, `page_match`, `serp_topic`, `people_also_ask`, `keyword_overlap`, `search_console`), a `reason`, and a `confidence`.
With no usable crawled pages, no gap findings are produced and `unavailableReason` says why.

## Examples

Start (only `projectId` is required):

```bash
curl -X POST localhost:3000/api/v1/research -H 'content-type: application/json' -d '{
  "projectId": "6aeaf628fff21ea226bbfb76",
  "target": { "country": "US", "language": "en" },
  "seedKeywords": ["python tutorial", "download python"],
  "competitors": ["realpython.com", "w3schools.com"],
  "businessDescription": "The official Python programming language website",
  "settings": { "maxKeywords": 100, "maxSerpRequests": 10 }
}'
# 202 { "researchId": "...", "jobId": "...", "status": "queued", "deduplicated": false, "statusUrl": "/api/v1/research/jobs/...", "reportUrl": "..." }
```

Real output from a run on 11 live python.org pages crawled by Module 1, with the **mock provider** (so all volumes/competitors are synthetic): 72 keywords, 35 clusters, 27 findings, 9 pages mapped, 0 failed steps.
The mapping and gap results come from the real crawled pages; the metrics, SERPs and competitor rankings do not:

```
page mapping   /downloads/                    -> "download python"            0.95-1.0
               /psf-landing/                  -> "python software foundation" 0.95
               /about/gettingstarted/         -> "python for beginners"       0.95
gap types      under_optimized_page 1, missing_keyword 3, new_content 7, missing_subtopic 8, missing_question 8
```

The three JSON snippets below are **illustrative shapes with mock-style values, abridged by hand; they are not copied from one specific run.** A keyword:

```json
{ "keyword": "download python", "sources": ["user", "site_content", "competitor"],
  "metrics": { "searchVolume": 9860, "keywordDifficulty": 17, "cpc": 2.17, "competition": 0.79, "source": "mock", "retrievedAt": "2026-11-04T09:09:02.540Z" },
  "searchIntent": "transactional", "intentConfidence": 0.9,
  "opportunity": { "score": 80.8, "priority": "high", "dataCompleteness": 1, "scoringVersion": "rankpilot_research_v1",
                   "factors": [ { "factor": "businessRelevance", "weight": 0.25, "effectiveWeight": 0.25, "value": 100, "available": true, "explanation": "..." }, "..." ],
                   "explanation": "Score 80.8 = businessRelevance 100 x 0.25 + ..." } }
```

A keyword with no provider data (the score redistributes weight instead of treating it as zero), illustrative:

```json
{ "keyword": "...", "metrics": { "searchVolume": null, "keywordDifficulty": null, "cpc": null, "competition": null, "trend": [], "source": null, "retrievedAt": null },
  "opportunity": { "dataCompleteness": 0.6, "priority": "medium", "explanation": "... Unavailable (weights redistributed): searchDemand, rankingFeasibility. Priority capped at medium because only 60% of the scoring weight is backed by real data." } }
```

A gap finding, illustrative (mock competitor data):

```json
{ "type": "missing_keyword", "keyword": "running shoes for flat feet", "priority": "high", "score": 74.5, "recommendedAction": "create_new_page",
  "existingPageIds": [], "competitorUrls": ["https://competitor-one.com/guide/running-shoes-for-flat-feet"],
  "reason": "Competitors (competitor-one.com, competitor-two.com) rank for \"...\", but no crawled page matches this topic (best match 0.00 < 0.35).",
  "evidence": [ { "kind": "competitor_ranking", "detail": "competitor-one.com ranks at position 3 ...", "source": "serp:mock", "url": "https://..." },
                { "kind": "no_matching_page", "detail": "6 crawled page(s) compared; none reached the match threshold 0.35", "source": "module1_crawl" } ],
  "confidence": 0.85, "status": "open" }
```

## Testing

```bash
npm test                       # everything: Module 1 (139) + Module 2 (164) = 303 tests; files run one at a time (see below)
npx vitest run tests/unit/research          # Module 2 unit tests (pure logic, providers with mocked HTTP) - no database needed
npx vitest run tests/integration/research.test.ts   # API + pipeline against a real MongoDB
```

No test needs paid credentials or the internet: tests use the mock provider, injected fake providers, and mocked `fetch`. Integration tests start a real `mongod` through `mongodb-memory-server`
(set `MONGOD_PATH` to your mongod binary, as for Module 1). `fileParallelism` is off because two test files starting `mongod` at the same moment intermittently crashed mongod on one machine.

Covered: normalization/dedupe, intent (the five spec examples + uncertain/conflict/SERP/brand), clustering (determinism, thresholds, intent separation, SERP overlap), opportunity scoring (missing metrics, redistribution, completeness cap, configurable weights),
page matching/mapping, all six gap types (including the parent/child and different-intent cannibalisation non-flags), provider selection, mock honesty, caching/batching/budget/cost, HTTP retries/timeouts, the DataForSEO and Search Console adapters (mocked HTTP), competitor-fetch SSRF blocking,
the whole pipeline from a Module 1 project, pagination/filter/sort, invalid ids, 401/429, provider failure and partial completion, deduplication, cache reuse across runs, refresh jobs, and that Module 1 data is never modified.

A live check was also run once: the real server + real MongoDB + a real Module 1 crawl of python.org (11 pages) followed by a research run with the mock provider (numbers above).

## Known limitations

1. **Mock data is not real.** Until a real provider is configured, volumes, difficulty, SERPs and competitor rankings are synthetic. The report says so in `limitations` and `dataSources`.
2. **DataForSEO adapter unverified against the live API.** Endpoints, request bodies and response shapes were written from documentation as understood at implementation time and tested only against hand-built mocked responses. Check them with a real account (and its current docs) before trusting results or cost estimates.
3. **Search Console adapter unverified;** no in-app OAuth consent flow (supply `GOOGLE_REFRESH_TOKEN` yourself); page URLs from Search Console are matched to crawled pages by string.
4. **BullMQ/Redis path not run** (same as Module 1); the research pipeline is tested through `QUEUE_MODE=inline`.
5. **No LLM intent classification and no embedding clustering are implemented.** `IntentLlmClassifier` is a pluggable interface (accepted by the runner) with no provider behind it; clustering is lexical + SERP overlap only. Lexical clustering cannot tell an audience word from a product type ("trail" vs "beginners") without SERP data; the default threshold 0.7 favours splitting over merging.
6. **English-centric text processing.** Stopword, modifier, intent-pattern and stemming lists are English. Other languages are accepted in the request but intent rules, clustering and mapping degrade.
7. **Heuristics, not ground truth:** intent rules, page matching, topic extraction, cannibalisation detection and the scoring weights/thresholds are conventional rules of thumb, configurable but not validated against rankings or traffic. No accuracy percentage is claimed.
8. **Competitor data is limited:** absence from a top-N SERP is reported as `not_in_checked_serp` / `not_checked`, never as "does not rank". Authority, backlinks and traffic are not collected. `refresh_competitors` does not recompute gaps.
9. **Security scope:** auth is a shared API key (no users, roles or per-tenant isolation); the rate limiter is in-memory per process; the research routes do not scope data by caller.
10. **Costs not measured.** Request counts are tracked; dollar costs only appear if you configure a price. The platform's $10-$20/month target is not validated for research.
11. No cancellation endpoint; research results for a given research id are replaced wholesale when a run saves (a refresh updates in place).
