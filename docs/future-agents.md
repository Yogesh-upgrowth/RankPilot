# Future agents & the Module 1 output contract

RankPilot will have five agents. **Only Agent 1 exists.** Later agents must consume the normalized, versioned JSON below, never raw HTML.

| # | Agent | Module 1 data it consumes |
|---|---|---|
| 1 | Website Scraper & SEO Auditor | *(this module; produces the contract)* |
| 2 | SEO Research Agent | `ExtractedPage` (topic, headings, entities from `content.article`, structured data) + `SeoAuditResult` gaps |
| 3 | Content Generation Agent | `content.article`, `headings`, `seo`, audit `recommendations`, research output |
| 4 | SEO Validation Agent | re-crawl results + `SeoAuditResult` before/after (`scoreType` constant → comparable) |
| 5 | Page Optimization / Injection Agent | audit `issues` + target selectors it derives itself. **Module 1 never modifies or injects into any site.** |

## Contract v1.0 (`schemaVersion: "1.0"`)
Source of truth: `src/modules/scraper/types/index.ts`. Rules: additive changes keep `1.x`; renames/removals/semantic changes bump the major version;
consumers must check `schemaVersion`.

### ExtractedPage (`GET /api/v1/pages/:id` → `.page`)
```
schemaVersion, requestedUrl, finalUrl, statusCode, fetchedAt
seo        { title|null, metaDescription|null, canonical|null, lang|null, robots{raw,noindex,nofollow,headerRaw},
             viewport, charset, isHttps, hreflang[{lang,href}], sitemapRefs[] }
headings   { items[{level,text,order}], counts{h1..h6}, emptyCount, duplicates[], skippedLevels[], startsWithH1 }
content    { article{ method: readability|semantic|body|none, title, byline, excerpt, text, wordCount, textLength,
                        paragraphs[], paragraphCount, lists[{type,items[]}], tables[{rows,columns,hasHeader,caption}] },
             page{ …same block stats for the whole body… },
             structure{ headingCount, sections[{heading,level,wordCount}], wordsPerHeading } }
images[]   { src, alt|null, hasAltAttribute, title, width, height, loading, format, dataSrc, srcset[{url,descriptor}], inPicture }
links      { items[{href,anchorText,isInternal,target,rel[],isNofollow,brokenCandidate,brokenReason}],
             internalCount, externalCount, nofollowCount, brokenCandidateCount }
structuredData { jsonLd[], jsonLdParseErrors, schemaTypes[], openGraph{}, twitterCard{} }
technical  { statusCode, redirectChain[{url,status,location}], contentType, htmlBytes }
contentHash, textHash, coverage{ title, description, headings, images, links, mainContent, structuredData }
```
The endpoint adds `provider`, `extractionStatus`, `qualityReasons`, `providerTrail`, `crawledAt`.
Absent data is `null`/`[]`/`false`, never fabricated. `article.method === "none"` means no main content was found.

### SeoAuditResult (`GET /api/v1/pages/:id/audit`)
```
schemaVersion, scoreType: "rankpilot_on_page_v1", totalScore 0-100,
categoryScores[{category,label,maxPoints,score,applicable,checks[]}],
checks[{id,category,title,status,severity,pointsPossible,pointsAwarded,evidence,explanation,recommendation}],
issues[{checkId,category,severity,message,evidence}], recommendations[{checkId,severity,action}],
offPage { available:false, reason } | { available:true, data },     // never zero-filled
semanticAnalysis { available:false, reason },                       // reserved for AI relevance
reliability { reliable, reasons[] },                                // reliable:false => page was unreadable (e.g. JS shell); totalScore describes the empty HTML, do not trust it
auditedAt
```
Stable check ids (e.g. `title-length`, `h1-present`, `image-alt`, `content-unique`) can be used as keys by later agents.

## Module 2 output
The SEO Research Agent (Module 2) now exists. Its versioned `SeoResearchOutput` contract (`GET /api/v1/research/:id/output`) is documented in [module-2-seo-research.md](module-2-seo-research.md#output-contract-v10).

## Integration paths
1. **HTTP**: call the endpoints above.
2. **In-process**: `import type { ExtractedPage, SeoAuditResult } from '../scraper/types'` and `scorePage` from `scorers/engine` (pure function, usable by the Validation Agent on freshly fetched pages).
3. **Events (future)**: emit `crawl.completed { projectId }` from `executeCrawlJob` (not implemented; the job document already carries the state).

## Extension points already in place
- `OffPageProvider` (Ahrefs / Moz / DataForSEO) and `combineScores` - `scorers/offPage.ts`.
- `SemanticAnalyzer` interface for AI relevance/intent - same file; the content category already reserves the `semantic-relevance` check.
- `PageProvider` interface for new scraping providers - `providers/types.ts`.
- `scorePage(page, site, overrides)` for per-project scoring rules.

## Competitor benchmark contract v1.0

`GET /api/v1/competitor-benchmarks/:id` (source of truth: `src/modules/competitor-benchmark/types/index.ts`). Per page:
`keyword` and where it came from, `serp` (organic results, own position, People also ask, result formats), `own` and
`competitors[]` (each with `fetch.status` and a `profile` of headings, counts and markup types, or `null` when it could not
be read), `gaps[]` (each with `strength`, `coverage {count, of, includesTop1}` and `citations[]` naming the pages and what
was seen on them) and `limitations`. Competitor body text is never stored. Agent 2 copies the citations into
`evidence.competitors` of its recommendations (engine 1.1.0). Additive changes keep `1.x`.

## Agent 1 (Google SEO & AIO auditor) and Agent 2

Agent 1 (`src/modules/seo-auditor`) is implemented. It produces `SeoAuditReport` v1.0 (see [seo/agent-1-report-contract.md](seo/agent-1-report-contract.md)),
a self-contained object with every rule result, its evidence and official Google source, scores with methodology, coverage,
ranked recommendations and the audit's limitations. **Agent 2 (the improvement agent) is not implemented and nothing in Agent 1
applies a recommendation.** Agent 2 should consume `ruleResults` and `recommendations`, treat `not_verifiable` as unknown,
honour `ruleType` (do not present a recommendation as a Google requirement), and apply only human-approved changes.
