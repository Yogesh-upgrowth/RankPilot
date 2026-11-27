# Database schema (MongoDB / Mongoose, `src/modules/scraper/models`)

## CrawlProject
`name, rootDomain (idx), rootUrl, sitemapUrl, inputType (url|domain|sitemap|urls), seedUrls[], config (crawl limits + followLinks), status (pending|running|completed|failed, idx), createdAt (idx)`

## CrawledPage
| Field | Notes |
|---|---|
| `projectId`, `requestedUrl`, `normalizedUrl`, `finalUrl`, `httpStatus`, `depth` | **unique index `(projectId, normalizedUrl)`** prevents duplicate page records |
| `seo, headings, mainContent, pageContent, images[], links, structuredData, technical, coverage` | the extracted data (Mixed; shape = `ExtractedPage` in `types/index.ts`). `technical.structure` stores content section stats |
| `provider` (fetch|playwright|firecrawl), `extractionStatus` (good|thin|failed), `qualityReasons[]`, `providerTrail[]` | which provider won and why |
| `contentHash` | whole-extraction hash; equal hash on re-crawl → only `crawledAt` updated |
| `textHash`, `titleKey`, `descriptionKey` | normalized keys for duplicate detection; indexed with `projectId` |
| `rawHtml` | only when `STORE_RAW_HTML=true` |
| `crawledAt`, `lastChangedAt` | |

Indexes: `(projectId,normalizedUrl)` unique · `(projectId,titleKey)` · `(projectId,descriptionKey)` · `(projectId,textHash)` · `(projectId,extractionStatus)`.

## SEOAudit
`projectId, pageId (unique - one current audit per page), pageContentHash, schemaVersion, scoreType, totalScore (0-100), categoryScores[], checks[], issues[], recommendations[], offPage, semanticAnalysis, auditedAt`. Index `(projectId,totalScore)`.

## CrawlJob
`projectId (idx), queueJobId, status (queued|active|completed|failed, idx), totalDiscovered, totalProcessed, successfulUrls, failedUrls, skippedUrls, unchangedUrls, retryCount, providerUsage{fetch,playwright,firecrawl} (fetched), storedByProvider{...} (stored), skippedDetails[{url,reason,finalUrl,provider}] (≤500), estimatedCredits, estimatedCostUsd, progress 0-100, failures[{url,error}] (≤200), error, queuedAt, startedAt, finishedAt`.

## Notes
- Extracted blobs are `Mixed` on purpose: the contract is versioned (`schemaVersion`) and enforced in TypeScript; Mongoose-level sub-schemas would duplicate it and slow evolution.
- Per-page storage is dominated by `links` and `mainContent.paragraphs`. Paragraphs are capped at 300, list items at 50 per list. Measure on your own sites before capacity planning.
- Deleting a project: `deleteProjectData(projectId)` in `crawlService.ts` (not exposed via API).
