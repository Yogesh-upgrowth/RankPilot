# Module 2: test results

Run on 2026-11-18. Results below are what was actually observed.

## Automated

| Check | Result |
|---|---|
| `tsc --noEmit` | clean |
| `eslint` (src and tests) | clean |
| `npm run build` | clean |
| `tests/unit/strategist/engine.test.ts` | 30 tests passed |
| `tests/integration/seo-improvement.test.ts` | 8 tests passed |
| whole suite | **36 files, 810 tests passed** (it was 767 before this module) |

The 15 scenarios in `module-2-test-plan.md` each have at least one test. No test calls a real model; the AI stage was tested with a fake provider that returns canned output (valid, invented quote, URL, statistic, synthetic, failing).

## Live (real sites, real browser)

Setup: a throwaway MongoDB, the real server, Agent 1 auditing the live site, Chrome driven by Playwright.

**Page plan, taxsmartcalculator.com (home page, SEO 99.2).** The "Improvement plan" card appeared under the audit; generating the plan produced 6 recommendations (no critical or high): a server-side-rendering task for the developer (TECH-010, the page is an app shell whose title is in the HTML), five items about sections with little text under their headings and one prose comparison. Approving a card changed its status badge; the Priority filter set to "critical" showed 0 cards; no browser console errors. Two quality problems were found and fixed during this run:

1. Titles built from the audit's advice were long, truncated sentences; they are now the first short sentence or "Resolve: <rule name>".
2. "Section has only N words" was too confident on a landing page whose card text is not in the extracted text; confidence was lowered, the wording says "in the extracted page text", and the item tells the reader to check the live page. See the next point.

**Site plan, taxsmartcalculator.com (6 pages).** First run: 23 recommendations, including a separate item per thin heading, and one page with "Explain 14 sections". That is a layout of cards, not 14 missing explanations, so many thin headings (6 or more) now produce one low-confidence "Check 14 headings that have almost no text beneath them" item that asks for the live page to be checked. Final run: **19 recommendations (9 site-wide): 1 critical, 4 high, 7 medium, 2 low, 5 optional.** Highlights:

* critical, site-wide: three pages (`/calculators`, `/invoicing`, `/expenses`) cannot be indexed as themselves: they redirect through JavaScript to the login page (the same finding Agent 1 reports, now turned into one item listing the three URLs);
* high, site-wide: four pages share one canonical; four pages have thin main content; four pages' important content is not available as text;
* medium, site-wide: five pages share one title; six share one meta description; three share one H1 (reported once each, not once per page);
* per-page items name the page (for example "(/about)"); the roadmap put 4 items in quick wins, 3 in high-impact, 5 in medium-term and the rest later.

Scores by page (unchanged by the plan): `/` 99.2, `/blog` 82, `/calculators` 70, `/invoicing` 70, `/expenses` 70, `/about` 95.3.

## Not done / not verified

* **No real AI call was made.** The AI content-gap stage has only been exercised against a fake provider. Whether a real model produces useful, well-anchored gap suggestions is unmeasured. Enabling it needs your approval and a configured provider (`AUDIT_AI_PROVIDER` / `CONTENT_AI_PROVIDER` and its key).
* **No research provider exists.** Recommendations that depend on current facts are flagged "requires research" and nothing is verified.
* The recommendations' usefulness has been judged by me on two sites. It has not been reviewed by an SEO practitioner and no outcome (indexing, ranking) has been measured.
* The thin-section, comparison-table and process-diagram detectors are keyword and structure heuristics: they can be wrong on layouts that keep text in cards, tabs or images (the plan says so in each item).
* Internal-link suggestions need the topic phrase to appear verbatim in the other page's text; they are precise but find few links, and nothing is suggested for a single audited page.
* Only the pages that were audited can be named; a site sample is not the whole site.
* The UI was exercised in Chrome only, on desktop width; the mobile layout was not re-checked.
* homzrealtor.com was not used (it throttles the scanner).
