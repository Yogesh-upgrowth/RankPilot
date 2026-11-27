# Agent 1 scoring validation

Does the score behave sensibly on real pages? Methodology: [scoring-methodology.md](scoring-methodology.md). Data: the 20 real audits in
[agent-1-test-results.md](agent-1-test-results.md). The scores are internal and are not claimed to predict rankings; the question here
is whether they are **explainable, reproducible, ordered sensibly and free of penalties for things Google says do not matter**.

## What was checked and what I found

| Question | Evidence | Result |
|---|---|---|
| Reproducible? | unit test: identical results give identical scores; all scoring is a pure function of stored rule results | yes |
| Responds to real defects? | noindex + robots block (T09) = 40 SEO / 30 AIO via documented caps; robots block (T11) = 40; missing title (T02) 77; thin page without description/H1 (T10) 77; healthy sites 93–100 | yes |
| Refuses to score without evidence? | T15 (HTTP 403), T16 (challenge page), T17 (PDF): no score, reasons stated | yes, after three fixes (a PDF first scored 100 from four checks, a challenge page was scored as content, a refused request was judged) |
| Penalises myths? | tests for multiple H1, out-of-order headings, no word count, no keyword density, no llms.txt/FAQ requirement | no |
| Penalises missing optional inputs? | no keyword: search-intent not applicable, category left out; no structured data: category left out | no |
| Unverifiable counted as pass? | coverage and effective weight fall instead; manual-review checks never counted | no |
| **Discriminates among healthy pages?** | 11 of 17 scored pages sit between 93 and 100 | **weakly** (see below) |

## Concerns, stated plainly

1. **Compression at the top.** Established sites (Google docs, Wikipedia, Shopify, web.dev, Mozilla, astrokundli, ESPN, W3C) all land at 93–100. The
   score separates *broken, blocked, thin or metadata-poor* pages from *healthy* ones; it does not rank healthy pages by quality. The
   reason is structural: the checks that would tell good content from adequate content (originality, helpfulness, intent match, writing)
   need the optional AI review, and without it the Content-quality category runs at 33–53 % coverage and counts for less. Expect the
   score to be read as a **technical and on-page health indicator**, not a content-quality grade.
2. **Eligibility checks carry little information once they pass.** Almost every reachable page passes status, noindex and robots, so
   they raise nothing, while failing them triggers caps. Removing their points changes scores by at most 1.5 (below), so this is
   cosmetic, but it means the headline number is slightly flattered for healthy pages.
3. **Warnings are worth half a pass.** That is a judgement, not a measurement. It matters only on weak pages (T10 example.com moves between 65 and 88).
4. **Several checks are heuristics** (title descriptiveness, keyword placement, stuffing, hidden text, readability). Real-site testing
   removed 12 false positives and 3 false negatives (see the defect table), and the remaining known ones are listed in the results.
5. **The weights are mine, not Google's.** They follow the proposal in the brief and are configurable in `scoring-config.json`.

## Sensitivity: is the *order* of pages robust to the weights?

Every saved report was re-scored under alternative configurations (`scripts/scoring-sensitivity.ts`; no re-fetching). Columns are the
overall SEO score. `n/a` = no score was produced.

| report | baseline | warning=0.25 | warning=0.75 | no gate pts | equal cat wts | flat severity | full trust 1.0 |
|---|---|---|---|---|---|---|---|
| T01 | 96.0 | 94.0 | 98.0 | 96.0 | 96.9 | 96.6 | 96.5 |
| T02 | 77.2 | 71.2 | 83.2 | 75.8 | 71.4 | 78.7 | 75.7 |
| T03 | 88.1 | 82.2 | 94.1 | 87.0 | 90.0 | 88.0 | 89.5 |
| T04 | 94.8 | 94.0 | 95.6 | 93.8 | 95.0 | 94.0 | 94.3 |
| T05 | 100.0 | 100.0 | 100.0 | 100.0 | 100.0 | 100.0 | 100.0 |
| T06 | 99.0 | 98.4 | 99.5 | 97.9 | 99.3 | 98.6 | 98.9 |
| T07 | 96.9 | 95.3 | 98.4 | 96.9 | 96.6 | 96.1 | 96.6 |
| T08 | 96.3 | 94.5 | 98.2 | 95.2 | 94.7 | 95.2 | 96.0 |
| T09 | 40.0 | 40.0 | 40.0 | 40.0 | 40.0 | 40.0 | 40.0 |
| T10 | 76.7 | 65.1 | 88.4 | 75.2 | 71.8 | 76.7 | 77.2 |
| T11 | 40.0 | 40.0 | 40.0 | 40.0 | 40.0 | 40.0 | 40.0 |
| T12 | 96.9 | 95.3 | 98.4 | 96.9 | 96.6 | 96.1 | 96.6 |
| T13 | 95.6 | 93.3 | 97.8 | 94.5 | 96.4 | 96.0 | 95.3 |
| T14 | 96.2 | 94.3 | 98.1 | 96.2 | 96.6 | 95.5 | 96.7 |
| T15 | n/a | n/a | n/a | n/a | n/a | n/a | n/a |
| T16 | n/a | n/a | n/a | n/a | n/a | n/a | n/a |
| T17 | n/a | n/a | n/a | n/a | n/a | n/a | n/a |
| T18 | 91.1 | 86.6 | 95.6 | 91.1 | 90.5 | 93.0 | 92.5 |
| T19 | 98.3 | 97.4 | 99.1 | 98.3 | 98.8 | 96.4 | 98.7 |
| T20 | 93.6 | 90.5 | 96.8 | 93.1 | 95.6 | 94.1 | 95.1 |

```
Spearman rank correlation with baseline over 17 scored reports:
  warning=0.25     rho=0.993   max change 11.6 points
  warning=0.75     rho=0.990   max change 11.7 points
  no gate pts      rho=0.990   max change 1.5 points
  equal cat wts    rho=0.926   max change 5.8 points
  flat severity    rho=0.946   max change 1.9 points
  full trust 1.0   rho=0.975   max change 1.5 points
```

Variants: `warning=0.25/0.75` change the credit for a warning (baseline 0.5); `no gate pts` gives status/noindex/robots checks no points
(they still cap); `equal cat wts` uses equal category weights; `flat severity` gives every rule the same weight; `full trust 1.0`
requires 100 % coverage before a category counts fully.

**Reading it.** Page order is stable (Spearman ρ 0.93–0.99 against the baseline). Absolute values move most with the credit given to a
warning, and mostly on weak pages (up to about 12 points). Healthy pages stay above 90 under every variant. Which design choices
matter, in order: warning credit, category weights, then severity weighting; gates and coverage trust change little.

## Corrections made because of this validation

* A minimum of six evaluated scored rules before any score is produced (a PDF scored 100).
* Challenge/interstitial pages and refused requests are "could not be read", never scored; a page the browser could read is judged on what the browser received.
* Heuristic checks no longer produce hard *failures* for subject-term repetition, tiny link counts or optional markup (see the defect table).
* Caps are shown with the uncapped score so a reader can see what was withheld.

## Not done (and why)

* No calibration against real ranking, traffic or Search Console data: none was available, and the score is not claimed to correlate with it.
* No human-rated "quality" ground truth for the 20 pages, so "discrimination among healthy pages" cannot be measured, only observed to be weak.
* Recommended next step: run the optional AI review on this set with a real model and compare coverage and spread, and consider a coarser
  rating ("healthy / needs work / blocked") in the UI beside the number.
