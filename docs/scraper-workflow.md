# Scraper workflow

## 1. Fetch (provider 1: native HTTP)
`FetchProvider` → `safeFetch`: SSRF-checked GET, manual redirects (chain recorded), gzip/deflate/brotli, charset detection, 5 MB cap,
timeout. Non-HTML content types are rejected (non-retryable). `X-Robots-Tag` is captured.

## 2. Extract (`extractors/`) - generic, no site selectors
| Area | Source |
|---|---|
| Basics | `<title>`, `meta[name=description]`, `link[rel=canonical]`, `html[lang]`, `meta[robots|googlebot]` + `X-Robots-Tag`, viewport, charset, `<base href>` |
| Headings | `h1-h6` in document order, counts, empty, duplicates, skipped levels |
| Content | Mozilla Readability → `content.article`; whole-body block stats → `content.page` (kept separately); semantic fallback (`main`, `[role=main]`, `article`, body minus landmarks) when Readability fails or under-extracts |
| Images | `img` (+ `picture>source`), `src`/`data-src`/`data-lazy-src`/`data-original`, `srcset`, alt (missing vs empty-decorative), dimensions, `loading`, format from extension |
| Links | `a[href]` resolved to absolute; internal/external, anchor text (falls back to img alt / aria-label), target, rel, nofollow, broken *candidates* (`#`, `javascript:`, malformed) - not HTTP-verified |
| Structured data | JSON-LD (incl. `@graph`, parse-error count), schema types, Open Graph, Twitter card |
| Technical | status, redirect chain, HTTPS, hreflang, sitemap `<link>` refs, content hash |

Missing elements are `null`/`[]`/`false`; extraction never throws on absent fields. `coverage` flags which elements were found.

## 3. Quality check (`analyzers/extractionQuality.ts`)
| Reason | Trigger |
|---|---|
| `empty_body` | no visible text |
| `js_dependent` | main text < `EXTRACTION_MIN_WORDS` **and** (noscript asks for JS **or** ≥2 `<script>` tags) |
| `low_text` | main text < `EXTRACTION_MIN_WORDS` |
| `missing_expected_content` | low text and no title and no headings |
| `http_<code>` | 4xx/5xx (only 403/429 may use a fallback - bot blocking) |

Status: `good` / `thin` (some text) / `failed` (no text or HTTP error). Fallbacks run only for `empty_body` or `js_dependent` (or fetch failure).
A genuinely short static page (e.g. Contact) is `thin` and costs nothing extra. A `<noscript>` notice on a fully rendered page is ignored.

## 4. Fallbacks
`fetch` → `playwright` (on by default, `ENABLE_PLAYWRIGHT_FALLBACK`; uses Playwright's Chromium, else an installed Chrome/Edge, else `PLAYWRIGHT_EXECUTABLE_PATH`; a failed launch is cached for 60 s and logged once) → `firecrawl` (needs `FIRECRAWL_API_KEY`). The best candidate
(good > thin > failed, then most words) is kept. `providerTrail` lists all three providers with `attempted/success/reason`; the stored
page records the winning `provider`. Firecrawl credits (`FIRECRAWL_CREDITS_PER_PAGE`) and an estimated USD cost are accumulated per job.

## 5. Crawl (`services/crawlEngine.ts`)
- Seeds: `url` (1), `urls` (list), `sitemap` (index + nested + `.xml.gz`, deduped), `domain` (root URL + first working sitemap from robots.txt `Sitemap:` / `/sitemap.xml` / `/sitemap_index.xml`, then link discovery).
- URL normalization for dedupe: no fragment, lowercase host, default ports dropped, tracking params (`utm_*`, `gclid`, `fbclid`, …) removed, params sorted, trailing slash trimmed.
- Scope: same site (`www.` ignored; subdomains opt-in), no non-HTML extensions, `excludePatterns`, `maxDepth`, `maxPages`.
- Politeness: robots.txt Allow/Disallow (cached per origin; 5xx robots = treat site as disallowed; missing = allow), per-host request spacing = max(`minDelayMs`, `Crawl-delay`), bounded concurrency.
- Respects page-level `noindex,nofollow` for *link following* (nofollow pages and `rel=nofollow` links are not followed). Pages are still stored.
- Failures: retryable network errors and HTTP 5xx/429 retried with exponential backoff (`base * 2^n` + jitter), non-retryable errors (unsafe URL, content type) are not. 4xx pages are stored and counted as failed URLs.
- Redirects: target already visited → not stored twice; off-site target → skipped.
- After the crawl, `auditProject` scores every page with crawl-wide duplicate context.

## 6. Change detection
`savePage` upserts on `(projectId, normalizedUrl)`. If the stored `contentHash` equals the new one, only `crawledAt` is refreshed
(`unchangedUrls` counter). Note: the page is still fetched; conditional requests (ETag/If-Modified-Since) are not implemented.
