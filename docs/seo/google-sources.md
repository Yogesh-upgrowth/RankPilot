# Google sources and the knowledge base

Agent 1 judges pages against **official Google Search Central documentation**, not against general SEO opinion. This file
explains how that documentation is represented, how it was verified, and how it is kept current.

## What is stored

```
docs/seo/
  knowledge-base.json     version, changelog, which rule files make up the knowledge base
  sources.json            every cited Google page: id, URL, Google's own "last updated" date, last time we verified it
  structured-data-types.json  Google's Required/Recommended property tables for 31 feature pages (generated: npm run script:ingest-sd)
  google-doc-index.json   all 163 Google Search documentation pages found on 2026-11-16
  coverage-map.md/.json   what the auditor does with each of those 163 pages (generated: npm run script:coverage-map)
  scoring-config.json     category weights, severity weights, score caps, thresholds (versioned with the rules)
  rules/
    technical-seo.json  on-page-seo.json  content-quality.json  search-intent.json
    internal-linking.json  structured-data.json  aio-readiness.json  spam-policies.json
```

Every rule records: an id, a name, its category, a **severity** (critical, high, medium, low, informational), a **rule type**
(requirement, recommendation, conditional requirement, quality guidance, search-feature eligibility, prohibited practice,
informational guidance), a **validation type** (automated, AI-assisted, external-data-dependent, manual, not reliably
verifiable), when it applies, which scores it feeds, **the official source and section**, a paraphrase of **what Google says**,
the rule's **limitations**, an `enabled` flag, an optional weight override, and the date it was last verified.

Rules are loaded once at start-up and validated (see `src/modules/seo-auditor/knowledge`): an unknown source, a duplicate id,
a source that is not an official Google URL, or a scored "informational" rule stops the loader. A rule can be disabled, or its
severity or weight changed, by editing JSON; no code change is needed. Audits never download Google documentation: they use
the stored rules, and every audit records the knowledge-base and scoring versions it used.

## The sources

The nine pages named in the project brief are **primary** sources. The **supporting** pages are the more specific Google
pages those primary pages point to; rules cite them when they need Google's exact wording (for example the robots meta tag
specification or the structured-data property tables).

| Tier | Source | Google's date | Used for |
|---|---|---|---|
| primary | [Search Central docs](https://developers.google.com/search/docs) | 2025-02-04 | overview |
| primary | [Search Essentials](https://developers.google.com/search/docs/essentials) | 2025-12-10 | keywords in prominent places, crawlable links |
| primary | [SEO Starter Guide](https://developers.google.com/search/docs/fundamentals/seo-starter-guide) | 2025-12-10 | titles, snippets, URLs, alt text, headings, paragraphs, "things not to focus on" |
| primary | [Creating helpful, reliable, people-first content](https://developers.google.com/search/docs/fundamentals/creating-helpful-content) | 2026-10-05 | content quality, authorship (Who/How/Why), accuracy |
| primary | [Spam policies](https://developers.google.com/search/docs/essentials/spam-policies) | 2026-08-28 | keyword stuffing, hidden text, sneaky redirects, cloaking |
| primary | [JavaScript SEO basics](https://developers.google.com/search/docs/crawling-indexing/javascript/javascript-seo-basics) | 2026-03-04 | rendering, soft 404s, canonical via JS |
| primary | [Intro to structured data](https://developers.google.com/search/docs/appearance/structured-data/intro-structured-data) | 2025-12-10 | formats, required properties, no guarantee of rich results |
| primary | [AI features and your website](https://developers.google.com/search/docs/appearance/ai-features) | 2025-12-10 | eligibility for AI Overviews / AI Mode |
| primary | [Optimizing for generative AI features](https://developers.google.com/search/docs/fundamentals/ai-optimization-guide) | 2026-07-10 | AIO assessment; what you do **not** need |
| supporting | robots meta tag, robots.txt intro, HTTP status codes, canonical, title links, snippets, link best practices, image SEO, lazy loading, sitemaps, Core Web Vitals, page experience, general structured data guidelines, Article / Breadcrumb / Organization / LocalBusiness / Product markup | see `sources.json` | exact behaviour |

## Verification log (2026-11-16)

All primary and supporting pages were fetched and read on 2026-11-16. Findings that changed the design:

* **The FAQPage structured-data page no longer exists** (the URL now shows the "documentation updates" list), so no FAQ rule
  is shipped. It is recorded under `retired` in `sources.json`.
* **The "secure your site with HTTPS" page returns 404.** The HTTPS rule cites the *page experience* page, which still asks
  whether pages are "served in a secure fashion".
* **The HTTP status codes page moved** from `/search/docs/crawling-indexing/http-network-errors` to
  `/crawling/docs/troubleshooting/http-status-codes`. The URL was updated. This was caught by `npm run script:verify-sources`
  (a plain page fetch follows the redirect and looks fine).
* **The viewport meta tag is not mentioned** in any of the verified pages, so there is no Google-sourced viewport rule. The
  tag is recorded as evidence only.
* Google's AI guidance says explicitly that you do **not** need llms.txt, content "chunking", rewriting content for AI,
  seeking inauthentic mentions, or special structured data. Agent 1 checks none of these.
* Google says heading **order** and the **number** of headings do not matter for Search, that there is **no ideal word
  count**, and that duplicate content is **not** a spam violation. No rule enforces any of these.

## Keeping the knowledge base current

```
npm run script:verify-sources            # does every source still resolve at the same address? has Google updated it?
npm run script:verify-sources -- --write # also refresh lastVerifiedAt / googleLastUpdated
```

When the script reports a page as `CHANGED`, a person should re-read it, update the rules that cite it
(`sourceId` in `docs/seo/rules/*.json`), add a line to `knowledge-base.json` → `changelog`, and bump `version`. Audits
store the version they used, so old reports stay interpretable.

## What is deliberately not a rule

Some Google guidance cannot be turned into a reliable pass/fail check. These appear in reports as **not verifiable** with
the reason, never as passed: factual accuracy (CQ-012), distracting ads (CQ-011), cloaking (SPM-004), scaled content abuse
and scraping (SPM-005), rich-result eligibility and appearance (SD-007), inclusion in generative-AI features in Search
Console (AIO-006), originality / helpfulness / writing quality / intent match without the optional AI review (CQ-007–010,
SI-004), and Core Web Vitals without field data (TECH-012).
