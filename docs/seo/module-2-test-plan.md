# Module 2: test plan

Tests use real Agent 1 reports: `tests/strategist-helpers.ts` builds a report from an HTML fixture with the same evaluators, scoring and `buildReport` that the audit service uses (no network). The AI stage is tested with an in-test fake provider; **no real or paid model call is made by any test.** Integration tests run against an in-memory MongoDB.

| File | Covers |
|---|---|
| `tests/unit/strategist/engine.test.ts` | the engine, per scenario below |
| `tests/integration/seo-improvement.test.ts` | API, persistence, idempotency, filters, status changes, Markdown, auth, site plans |

## The 15 scenarios from the specification

| # | Scenario | How it is tested | What must hold |
|---|---|---|---|
| 1 | Excellent page | `articleHtml()` fixture with a target keyword | no critical or high items; strengths listed; intent labelled an inference |
| 2 | Missing content sections | headings with almost no text under them | names the exact heading, quotes it, category `content_addition`; several thin sections become one item |
| 3 | Weak metadata | no title and no description | drafts only from the page's H1 / opening text, labelled as drafts; no draft when the page offers nothing; no item at all for adequate metadata |
| 4 | Outdated information | "will open in 2022", "latest as of 2021" | demonstrably outdated vs possibly outdated are separate; both `requiresResearch` with `research: []`; a page with no date is not called outdated |
| 5 | No relevant images | step-by-step text with no image | diagram or screenshot with location, caption, alt text; no image asked for on a page that needs none |
| 6 | Excessive or irrelevant images | 18 images for a few lines; "image" as alt | alt-text item and an images-vs-text item |
| 7 | Poor heading organisation | generic "Overview" / "Details" headings | specific rename item quoting the headings |
| 8 | Insufficient internal links | three pages with each other's topic phrases in their text | suggestions only between audited pages; anchor is the page's own wording; context contains it; none for a single page; an unaudited URL is dropped |
| 9 | Technical problems | noindex | critical, `technical_seo`, `developerAction`, cites TECH-003 |
| 10 | JavaScript-heavy page | empty raw HTML, rendered content | TECH-010 item, developer work, server-side rendering advice |
| 11 | Duplicate content across pages | three pages with identical body text | one site-wide item asking for each page's intent first; says not to merge only because topics are similar |
| 12 | Repeated titles | four pages, one title | exactly one site-wide item listing all four; no per-page copies |
| 13 | Many pages, similar topics | (as 11) | no automatic consolidation advice |
| 14 | Unsupported claims | AI stage, fake provider | accepted only with a verbatim quote and a real section; rejected: invented quote, URL, statistic, mock output |
| 15 | Insufficient evidence | access-blocked page | `notAssessed` filled in; no content or visual items invented |

## Cross-cutting checks

* every recommendation is schema-valid, `pending`, has a priority reason, evidence and a verification step; ids are unique
* no generic advice titles
* priorities are not all critical; each recommendation is in exactly one roadmap group
* a rule repeated across pages is reported once, site-wide, and the notes say so
* page-level items in a site plan carry the page path in the title
* many near-empty headings produce a "check the live page" item, not many missing-content claims
* the AI stage is off unless requested; a failing provider leaves the deterministic plan intact
* API: 201 / 200 reuse / regenerate keeps history; 400 for bad ids, both ids, unknown priority, status `implemented`; 404 unknown audit or recommendation; 409 audit not completed; 401 without the API key when keys are configured; the audit document is byte-identical after planning

## Live checks (manual, recorded in module-2-test-results.md)

A real audit of a real site, a plan from it in a real browser (Chrome via Playwright), approve and filter, and a site-sample plan. Real AI and research are **not** exercised (no provider approved or configured).
