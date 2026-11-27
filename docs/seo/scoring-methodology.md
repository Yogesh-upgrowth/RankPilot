# Scoring methodology (`weighted_rule_credit_v1`)

> **These are RankPilot's own internal assessment scores.** They are not Google ranking scores, Google has no "SEO score" or
> "AIO score", and a score does not predict a ranking position. The findings, with their evidence and Google sources, are the
> substance of an audit; the scores summarise them.

All parameters live in `docs/seo/scoring-config.json` and are versioned with the rules. Scores are computed by a pure function
(`src/modules/seo-auditor/scoring/engine.ts`) from the per-rule results: **the same evidence, rule set and scoring version always
give the same score.** No language model assigns a score.

## 1. Rule credit and weight

| Status | Credit |
|---|---|
| passed | 1 |
| warning | 0.5 |
| failed | 0 |
| not_applicable | excluded |
| not_verifiable | excluded from the score; lowers coverage (see 3) |

A rule's weight comes from its severity: critical 5, high 3, medium 2, low 1, informational 0 (never scored). A rule may
override its weight in the JSON. Informational rules and the spam-policy rules carry no weight at all.

## 2. Category scores

`category score = Σ(weight × credit) ÷ Σ(weight)` over the **evaluated** rules of that category, scaled to 0–100.

| Category | Weight in the overall SEO score |
|---|---|
| Technical SEO | 25 |
| On-page SEO | 20 |
| Content quality | 25 |
| Search intent | 10 |
| Internal linking | 10 |
| Structured data | 10 |

Spam-policy risk and AIO readiness are reported beside these but are **not** part of the overall SEO score (spam policies are
shown as findings because most cannot be judged from one page; AIO has its own score).

These starting weights are the ones proposed in the project brief. They are internal assessment weights, not Google ranking
weights, and can be changed in `scoring-config.json`.

## 3. Missing evidence is neither rewarded nor ignored

* **Not applicable** checks are excluded entirely. No target keyword → search-intent checks are not applicable and the
  category is left out; no structured data → the structured-data category is left out. Nothing is penalised.
* **Not verifiable** checks are never counted as passed. A check that *could* have been verified but was not (the optional AI
  review was not requested, no PageSpeed data, a robots.txt that could not be read) lowers the category's **coverage**:
  `coverage = evaluated weight ÷ (evaluated weight + weight that could not be verified)`.
* A category's **effective weight** is `base weight × min(1, coverage ÷ 0.7)`. A category evaluated on only part of its checks
  therefore counts proportionally less, instead of earning full credit on thin evidence. Its `confidence` is reported
  (high ≥ 85 % coverage, medium ≥ 60 %, low below).
* Checks that need a **human** (factual accuracy, distracting ads, cloaking, …) are listed as "needs manual review", are not
  scored, and do **not** lower coverage, because no amount of extra tooling would verify them.
* If overall coverage is below 35 % no overall score is produced at all; the report says why.

`overall = Σ(category score × effective weight) ÷ Σ(effective weight)`.

## 4. Caps

Some failures make the rest of the score misleading. These apply a documented ceiling and the report shows the uncapped score and
the reason:

| Failure | SEO cap | AIO cap |
|---|---|---|
| Page returns an error status (TECH-001) | 20 | 20 |
| `noindex` / expired `unavailable_after` (TECH-003) | 40 | 30 |
| robots.txt blocks Googlebot (TECH-004) | 40 | 30 |
| Snippets blocked (AIO-001) | – | 30 |

A noindex that is deliberate is still reported (and capped) because the audit assumes the page should be findable; the finding
says so.

## 5. Avoiding double counting

* Each underlying issue is one rule. Related symptoms are separate rules only when Google gives them separate guidance.
* Checks shared by the SEO and AIO scores (for example indexability) count **once in each** score and never twice in the same one.
* Coverage checks are not repeated across categories.

## 6. AIO readiness

AIO readiness is a separate 0–100 score from the rules flagged `scoring.aio` across all rule files plus the `AIO-*` rules. It
measures the fundamentals Google lists for AI features: the page is indexable and eligible to be shown with a snippet, content
is crawlable and available as text, content is organised and clear, trust signals (authorship, dates, sources) exist where
expected, and originality/helpfulness where the optional AI review ran.

It never checks, requires or rewards: llms.txt, content "chunking", special AI schema, fixed word counts, keyword density or
mandatory FAQs, because Google says none of these are needed. It does not claim a page will appear in AI Overviews: Google states
AI Overviews often do not trigger and that eligibility does not guarantee inclusion.

## 7. Ratings

90–100 excellent · 75–89 good · 60–74 needs improvement · below 60 poor. Bands are an internal convenience.

## 8. Recommendations

Failed and warning rules with a recommendation are ranked by
`(rule weight × credit lost × confidence) ÷ effort`, where effort is an estimated low/medium/high cost recorded per rule. This is
a guide for ordering work, not a measurement of ranking impact. **Recommendations are never applied automatically.**

## 9. Confidence

For automated checks `confidence` is the reliability of the check itself (an observed HTTP status is 0.99; a title/H1 overlap
heuristic is 0.6). For AI-assisted checks it is the model's own stated uncertainty, capped at 0.8; it is **not** a calibrated
probability. Mock-provider output is never scored and never counted as evidence.

## 6. What the headline score does not measure (`rankingReadiness`)

The overall score is **technical and on-page health computed from the checks that could be verified**. A page with clean
metadata, valid markup and no crawl blockers scores 93-100 whether or not it ranks, because the things that decide ranking
position (content quality against competitors, links, real search data) have no verifiable rule behind them. Every report
therefore carries a `rankingReadiness` block listing ten ranking drivers, each marked `assessed`, `partly_assessed` or
`not_assessed`, with what is needed to assess it (a PageSpeed key, the AI review, a target keyword, SERP data, a backlink
provider, a Search Console connection). The score is labelled in `overview.scoreLabel` and in the UI as "Technical & on-page
health"; the field is still called `overallSeoScore` so existing consumers keep working. The score itself is unchanged.
