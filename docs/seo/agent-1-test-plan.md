# Agent 1 test plan

Goal: show that Agent 1's *evidence* and *verdicts* are correct on real pages, find where they are not, fix what can be fixed
and document what cannot. A professional-looking report proves nothing; accuracy is checked against independently observed facts.

## 1. Layers of testing

| Layer | What | Where |
|---|---|---|
| Unit | one behaviour per test: every evaluator (including the "do not penalise myths" cases), scoring maths, URL/SSRF validation, knowledge-base loader, decoding | `tests/unit/auditor/`, `tests/unit/decodeBody.test.ts`, `tests/unit/ssrf.test.ts` |
| Integration | the HTTP API with MongoDB and a local site: workflow, stage progress, errors, auth, load control, AI paths (fake providers), UI files | `tests/integration/seo-audit.test.ts` |
| **Real-site validation** | audits of 19 real public pages, each compared with independently fetched facts and reviewed by hand | `docs/seo/agent-1-test-urls.json`, `scripts/audit-urls.ts`, `scripts/validate-extraction.ts`, results in `agent-1-test-results.md` |
| Scoring validation | do scores order pages sensibly, react to real defects, and avoid penalising what Google says does not matter | `agent-1-scoring-validation.md` |

`npm test` needs no paid credentials. AI-assisted checks are tested with fake providers; no live LLM was called.

## 2. How the 19 real URLs were chosen

The brief lists page types to cover. I did **not** assume any site has a trait: a candidate pool of about 45 public URLs was
audited or probed (plain fetch, counting `<img>` without `alt`, reading `rel=canonical`, checking status), and a URL was assigned to
a category only after the trait was **observed on the real page**. Pages that were unreachable or unsuitable were replaced.

Categories requested in the brief and the URL that actually shows each:

| Brief | URL(s) in the test set |
|---|---|
| well-optimized website | T01 Google's own SEO Starter Guide |
| missing metadata | T02 `httpbin.org/html` (no title, no description) |
| poor heading structure | T03 `berkshirehathaway.com` (no headings, legacy markup) |
| content-heavy blog article | T04 martinfowler.com |
| commercial landing page | T05 shopify.com |
| JavaScript-heavy React site | T06 astrokundli.app |
| structured data | T07 Wikipedia article (JSON-LD) |
| broken internal links | T08 w3.org History (broken links **verified by hand**, see results for internal vs external) |
| indexing restrictions | T09 Wikipedia history page (noindex **and** robots.txt disallow) |
| weak or thin content | T10 example.com |
| canonical configuration | T11 docs.python.org/3.8 (canonical to /3/), T19 mozilla.org (canonical on another domain) |
| redirect | T12 `http://` Wikipedia → HTTPS |
| missing image alt text | T13 espn.com (29 of 93 images without `alt`) |
| strong content structure | T07, T14 web.dev |
| checks that cannot be verified | T15 Glassdoor (HTTP 403), T16 Reddit (bot challenge), T17 IRS PDF (not HTML) |

Added after the first runs exposed bugs, as regression cases: T18 GitHub login (short page wrongly flagged as JS-dependent).

### Candidates replaced or dropped, and why

| Candidate | Outcome |
|---|---|
| bbcgoodfood.com recipe | fetch timed out (30 s) from this network: replaced |
| nytimes.com | fetch timed out: replaced |
| news.ycombinator.com | unreachable by plain HTTP from this network (Node `fetch` also times out connecting); the browser fallback reached it after 30 s. It also exposed a false positive (SPM-001 on repeated list labels, since fixed). Not kept |
| martinfowler.com | first run rejected as "private address" (NAT64 DNS answer): a real Module 1 SSRF-guard bug, fixed; kept |
| linkedin.com, craigslist.org, python.org, zillow.com, stripe/others | audited fine but did not fit an uncovered category; not needed |
| indeed.com, lingscars.com | HTTP 403 like Glassdoor; one example of the category is enough |
| en.m.wikipedia.org | **not** a canonical case: the mobile host redirects server-side to desktop |
| python.org `?utm_source=…`, web.dev `?hl=fr` | canonical is the clean URL (correct; no finding) |

## 3. Validation protocol for every URL

1. Run Agent 1 with defaults (link checks on, no AI, no PageSpeed, no target keyword unless stated).
2. **Independent extraction check** (`scripts/validate-extraction.ts`): re-fetch by a different route and parser (Node `fetch` + jsdom,
   or Chrome's DOM for pages that needed rendering; the scanner uses an SSRF-safe fetch + Cheerio) and compare HTTP status,
   redirect hops, final URL, title, description, canonical, robots meta, `X-Robots-Tag`, `lang`, H1/H2 counts, anchor, image and
   alt counts, JSON-LD blocks and types.
3. **Manual review** of the non-passing rules and a sample of passing ones: open the real page or its source, and confirm each
   claim (for example read `robots.txt`, count the images missing `alt`, request the broken link).
4. Classify every disagreement: Agent 1 bug, heuristic limitation, page changed between requests, or reviewer error.
5. Fix bugs, add a regression test, re-run.
6. Record: tested URL, page type, observations, expected result, agent result, false positives, false negatives, scoring concerns, fix.

## 4. Pass criteria

* Extracted facts match the independent facts, or each difference is explained.
* No `failed` verdict is wrong. `warning` verdicts may be debatable only where the rule says it is a heuristic, and must say so.
* Nothing unverifiable is reported as passed; a page the scanner could not read gets no score.
* The score responds to real defects (noindex, missing title, blocked robots) and not to things Google says do not matter.

A URL is not marked as passed unless it was manually verified.

## 5. Not covered (stated up front)

Live OpenAI/Anthropic calls (no keys), PageSpeed Insights against the live API for the whole set (only a spot check; see results),
sites that require login, very large pages, and non-English content beyond what the extractors handle.
