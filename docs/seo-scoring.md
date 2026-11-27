# SEO scoring (`rankpilot_on_page_v1`)

Deterministic, rule-based, configurable (`scorers/scoringConfig.ts`). **Not Google's ranking score.** Same input and config → same output.

## Mechanics
- Category score = `weight × earned / possible`, using only *evaluated* checks. `not_evaluated` checks (no crawl context, AI-only, N/A) are excluded.
- A category with no evaluable checks (e.g. a page without images) is `applicable: false`; its weight leaves the denominator of the total, so the total stays 0-100 and is not inflated or deflated.
- Each check returns: `id, category, title, status (pass|warn|fail|review|not_evaluated), severity (critical|high|medium|low|info), pointsPossible, pointsAwarded, evidence, explanation, recommendation`.
- `issues` and `recommendations` are derived from non-passing checks, sorted by severity.

## Categories and checks (points)
| Category (max) | Checks |
|---|---|
| **Title & Meta (15)** | title present (3) · title length 30-60 (4; 20-70 half) · description present (3) · description length 70-160 (3; 50-180 half) · unique title/description within project (2, needs crawl context) |
| **Headings (15)** | H1 present (6) · single H1 (3; multiple = `review`, 2/3 points, never a hard fail) · hierarchy without skipped levels / starts with H1 (3) · no empty headings (1) · no duplicate headings (2) |
| **Content (25)** | main content identified (5; Readability full, semantic/body fallback 60%) · not thin (7; ≥300 words full, 100-299 partial, <100 fail) · paragraph structure (4) · heading-to-content coverage (4; ≤600 words/section) · unique content within project (5, exact `textHash` match) · semantic relevance (`not_evaluated`, reserved for AI) |
| **Links (15)** | internal links present (4) · descriptive anchors (4) · no broken-link *candidates* (3) · internal links not mass-nofollow (2) · ≤300 links (2) |
| **Images (10)** | alt attribute present, `alt=""` counts as decorative (5) · lazy loading beyond first 2 (2) · width/height set (2) · modern format hint (1) |
| **Technical (15)** | HTTP 2xx (4) · HTTPS (3) · canonical (2; a canonical pointing elsewhere is `review`) · indexable/no noindex (3) · viewport (1) · lang (1) · ≤1 redirect (1) |
| **Structured data (5)** | valid JSON-LD (3) · Open Graph title+image (1) · Twitter card (1) |

## Principles
- Length is a *threshold*, never a bonus: 5,000 words earns exactly what 300 does (tested).
- Duplicate checks run only with crawl context. A single-URL project passes none, so they stay `not_evaluated`.
- Broken links are *candidates* (malformed/placeholder hrefs). No HTTP verification of targets in Module 1.
- Semantic relevance / search intent is intentionally unevaluated; see `SemanticAnalyzer` in `scorers/offPage.ts`.

## Off-page (kept separate)
`OffPageProvider` defines backlink count, referring domains, domain authority, brand mentions, competitor backlinks. Return type is
`Availability<T> = {available:true,data,...} | {available:false,reason}` so "unavailable" is never confused with zero. `NullOffPageProvider`
is the default. `combineScores(onPage, offPage|null, weight)` returns `combined: null` until an off-page score exists. No paid API is called.

## Tuning
Pass overrides to `scorePage(page, site, overrides)` (thresholds, weights, generic anchors). Weights that do not sum to 100 are
allowed; totals are normalized by the weights of applicable categories.
