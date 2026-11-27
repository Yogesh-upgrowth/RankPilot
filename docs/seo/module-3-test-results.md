# Module 3: test results

Run on 2026-11-19. Results below are what was actually observed.

## Automated

| Check | Result |
|---|---|
| `tsc --noEmit`, `eslint` (src and tests) | clean |
| `tests/unit/page-draft/draft.test.ts` | 17 tests passed (rules-based drafting, AI validation, AI runner, preview) |
| `tests/integration/page-drafts.test.ts` | 6 tests passed (API, approval gate, persistence, status changes, Markdown, auth) |
| whole suite | **40 files, 849 tests passed** (826 before this module) |

What the tests cover: only approved recommendations are drafted (409 when none are approved, 400 for a non-approved id, 404 for unknown ids); each change cites its recommendation id and page; the plan and the audit are byte-identical after drafting and recommendations stay `approved` (never `implemented`); internal links are inserted only into a sentence that exists on the source page using words already there; developer work becomes a ticket; outdated-information and alt-text items are refused with a reason; a hostile model gets nowhere (invented quote, URL, a figure not on the page, a study claim, a heading that does not exist, a type the recommendation does not allow, an over-long section); synthetic (mock) output and a failing provider write nothing and leave the rules-based drafts intact; secrets are redacted from failure notes; accept and reject are stored and the preview is rebuilt without rejected changes; history is kept.

## Live (real browser, real server)

`/analyze` driven in Chrome: URL audited (taxsmartcalculator.com/about, score 95.3), plan with 5 recommendations, four approved with the buttons, "Generate drafts" produced 4 changes (all developer tickets, because that page's findings are technical), one accepted (status badge changed), no console errors. The Search Console flow (previous section of the work) was run against a real property.

## Not done / not verified

* **No real language model has written a draft.** The AI path has only run against a fake provider. Groq is wired in (`CONTENT_AI_PROVIDER=groq`, `GROQ_API_KEY`, `GROQ_MODEL`) but `GROQ_MODEL` was not set when this was written and no request to Groq has been made. Whether a real model produces useful, grounded text, and how often the quality gate refuses it, is unmeasured.
* JSON mode: the provider layer asks for a JSON object response; whether the chosen Groq model supports it was not checked.
* Draft quality on real pages with content recommendations (new sections, headings, tables) has not been judged by anyone; the live run above only produced developer tickets.
* The draft preview is built from the extracted text of the page, not its HTML. It shows what would change; it is not a page ready to publish, and Module 4 does not yet re-audit it.
* Alt text for existing images is not drafted (the module cannot see images). Outdated-information items are not drafted until a research source exists.
* Site-wide items (shared titles, duplicate content) are not drafted automatically: they need a decision per page.
* The mobile layout of the new UI sections was not checked.
