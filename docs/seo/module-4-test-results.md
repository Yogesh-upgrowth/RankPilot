# Module 4: draft re-audit, test results

Run on 2026-11-20. Results below are what was observed.

## How it works

1. Read the stored draft and the plan it came from. Take the changes the user accepted (or also the proposed ones if asked).
2. Fetch the page once (same fetcher as Agent 1, same URL safety checks), and run Agent 1's scan once for the technical evidence (robots.txt, sitemap, status).
3. Build the page's content evidence twice from the same HTML: unchanged, and with the changes applied (`engine/applyChanges.ts`: title, meta description, H1, heading rename, new section or table after a named section, link on words already in a sentence).
4. Run Agent 1's rules and scoring on both. Compare rule by rule (`engine/compare.ts`). Each recommendation is judged by the audit rules it was raised from.
5. Store the report in `seo_draft_audits`. Nothing upstream is changed.

## Automated

| Check | Result |
|---|---|
| `tsc --noEmit`, eslint on the new code | clean |
| `tests/unit/draft-reauditor` | 14 passed (HTML edits per change type, Markdown conversion, unsafe links dropped, rule diff, verdicts, still-needs-work order) |
| `tests/integration/draft-reaudit.test.ts` | 5 passed (real local test site: a missing meta description is added and rule ONP-005 moves from warning to passed; unapplied changes reported with reasons; plan and draft byte-identical afterwards; 409/404/400; a failing fetch is reported per page; history, Markdown, API key) |
| whole suite | **42 files, 868 tests passed** |

Test-suite finding fixed on the way: the tests read the developer's `.env`, so once `CONTENT_AI_PROVIDER=groq` was set, two Module 3 tests failed and the content tests could reach Groq. `vitest.config.ts` now forces `CONTENT_AI_PROVIDER` and `AUDIT_AI_PROVIDER` to `mock` for tests. Two full test runs happened with the Groq settings in `.env` before this fix, so a small number of real Groq requests may have been made by the content tests; they were not counted.

## Live

The saved homepage draft of https://www.homzrealtor.com/ (Groq-written section CHG-001 and heading rename CHG-003 accepted) was re-audited from the real page: both changes applied (section placed exactly after the named heading); SEO 100 to 100, AIO 100 to 100, words 750 to 776; no rule improved or got worse. REC-004 (heading) reported "no change: the rules already passed"; REC-002 (new section) "not measurable: the audit has no rule for it". The report listed the two approved recommendations that were not drafted and that 3 editorial rules were not run. This page already scored 100, so the run shows the pipeline works on a real page but not a measured improvement.

## Not done / not verified

* No real draft has yet produced a measured score improvement on a live page; the only measured improvement is the controlled test page (missing meta description).
* The new button and panel in `/analyze` were not driven in a browser (script syntax and page load checked only).
* Editorial (language model) rules are not run; links are not checked for broken destinations; PageSpeed is not run.
* The changed copy is built from the fetched HTML. A person or developer still has to build the changes into the site, and the real page can render differently.
* Visual specifications, developer tasks and alt text for existing images cannot be applied by a program and are reported as not applied.

## Editorial checks

The re-audit can optionally run the model-judged editorial rules (`aiAssist: true`, first 2 pages only, original then changed copy, one call each). Those rules are reported in a separate `editorial` list per page with before/after statuses and are not counted as improved or regressed, nor used in recommendation verdicts; the report states they are a second opinion. A synthetic (mock) provider or a failed call falls back to rule-based checks with a note in `ai.note`. Covered by tests/unit/draft-reauditor/editorial.test.ts and tests/integration/draft-reaudit-ai.test.ts (fake providers only; no live model call was made).
