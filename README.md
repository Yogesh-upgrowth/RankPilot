# RankPilot AI - Modules 1-3 (Scraper & SEO Analyzer, SEO Research Agent, Content Generation Agent)

Backend module that crawls pages/sites, extracts normalized SEO data without site-specific selectors, and produces a
deterministic on-page SEO audit (0-100). Later agents (research, content, validation, optimization) will consume its
versioned JSON output instead of raw HTML. **Modules 1-4, Agent 1 (the Google SEO & AIO auditor) and Agent 2 (the SEO improvement strategist) are implemented; Module 5 is not. The only frontend is the small Agent 1 page at `/audit`. Modules 3 and 4 can use an LLM (mock by default, opt-in OpenAI/Anthropic; Module 4 only when a request asks for it).**

> The score is a RankPilot on-page heuristic (`rankpilot_on_page_v1`). It is **not** Google's ranking score.

## Running it for real: access, durability and the closed loop

* **Private by default.** Every API route needs a signed-in GitHub account listed in `ADMIN_GITHUB_LOGINS` or an API key;
  a deployed server with neither configured refuses everything. No CORS, no secrets in logs, `no-store` responses.
* **Data stays put.** AI is used only when a run asks for it; every prompt has credentials, e-mail addresses, phone numbers
  and Search Console figures removed; your source code never goes to the AI provider unless `AI_CODE_EDITS=true`; each AI
  call is recorded (metadata only). `AI_EGRESS=off` turns AI off entirely.
* **Survives serverless limits.** Background work is kept alive with `waitUntil`, every job holds a renewable lease, and
  long autopilot runs checkpoint and continue in a fresh invocation. Stopped work is picked up by the next reader, the
  next tick or a continuation.
* **An expert that judges every page.** Once a day RankPilot studies the whole website: what Google says about each page,
  what the page says, how healthy the site is, who ranks above it and what their pages have. Every page gets a verdict,
  the reason, the next step and who takes it; the work starts with the pages that gain the most. It works for any
  attached website, with AI search included: Next.js, plain HTML and Markdown sites get pull requests, others get the
  finished texts. See [docs/expert.md](docs/expert.md).
* **Closed loop.** On a schedule: autopilot on the pages the study puts first, one open pull request, impact tracking
  from the day a change is live, and an automatic revert of pages that got worse. See
  [docs/closed-loop.md](docs/closed-loop.md).
* **A person approves the risky words.** A title or description that states a price, a RERA number or status, a
  distance, a return or a possession date waits in the Approvals card until a person approves those exact words, with
  each figure checked against the page. The automatic merge also opens the pull request's preview and checks every
  changed page shows the new title and description.
* **Beyond Search Console.** A continuous URL inventory (every sitemap URL, URL Inspection inside the daily quota,
  buckets by template), a general query-term check (searchers' words missing from titles and H1s, weighed by how
  specific they are on the site), and an opportunity backlog with **new listing pages** found from demand × supply ×
  coverage and published as data the site renders itself. See [docs/new-pages.md](docs/new-pages.md).
* **Content intelligence.** Every audited page is scored on originality, specific data, search intent, images, links,
  trust and structure, with the fix for every point lost. See [docs/content-quality.md](docs/content-quality.md).
* **A real job queue.** Scheduled work runs through a durable MongoDB job queue, driven by Vercel Cron, a GitHub Actions
  heartbeat every 15 minutes (no stored secret: it proves itself with GitHub's OIDC token), or an always-on worker
  (`npm run worker`, Dockerfile, `render.yaml`).
* **Self-check.** `/analyze` shows a System status card (`GET /api/v1/system/status`) with a lettered Setup list and
  everything still to configure. `npm run setup:vercel` does the Vercel part in one command (secrets as Sensitive, a new
  Groq key, the preview bypass).

Map of the system: [docs/system-overview.md](docs/system-overview.md). Setup: [docs/deployment.md](docs/deployment.md).

## Quick start

Requirements: Node 20+ (developed on 22), MongoDB, Redis (only for `QUEUE_MODE=bullmq`).

```bash
npm install
cp .env.example .env            # edit as needed
docker compose up -d            # optional: local MongoDB + Redis
npm run dev                     # API on http://localhost:3000, Swagger UI at /docs
```

No Redis? Run crawls inside the API process: `QUEUE_MODE=inline npm run dev`.

| Command | Purpose |
|---|---|
| `npm run dev` | API + in-process BullMQ worker (watch mode) |
| `npm run build && npm start` | Production build |
| `npm test` | Full suite (unit + integration, 137 tests) |
| `npm run typecheck` | `tsc --noEmit` |
| `npx tsx scripts/test-scraper.ts <url> [--out f.json]` | Scrape one URL, no DB needed |
| `npx tsx scripts/test-seo-scoring.ts <url> \| --fixture standard.html` | Print an audit report, no DB needed |

## Try it

```bash
# one page (synchronous)
curl -X POST localhost:3000/api/v1/crawl/url -H 'content-type: application/json' \
  -d '{"url":"https://example.com"}'

# whole domain (async) then poll
curl -X POST localhost:3000/api/v1/crawl/domain -H 'content-type: application/json' \
  -d '{"domain":"example.com","options":{"maxPages":100,"maxDepth":3}}'
curl localhost:3000/api/v1/crawl/jobs/<jobId>
curl localhost:3000/api/v1/crawl/projects/<projectId>/report
```

Other inputs: `POST /crawl/sitemap` (`sitemapUrl`), `POST /crawl/urls` (`urls[]`, up to 1000). Full reference:
[docs/api-documentation.md](docs/api-documentation.md) or `/docs` (Swagger UI) and `/openapi.json`.

## Module 2: SEO Research Agent

Turns a Module 1 crawl project into keyword research, search-intent classification, SERP/competitor analysis, content gaps,
keyword clusters, page-to-keyword mapping and explainable opportunity scores. Full guide: [docs/module-2-seo-research.md](docs/module-2-seo-research.md).

```bash
# 1. crawl a site with Module 1 (returns projectId), 2. start research for it (works with the built-in MOCK provider, no API keys)
curl -X POST localhost:3000/api/v1/research -H 'content-type: application/json'   -d '{"projectId":"<projectId>","seedKeywords":["running shoes"],"competitors":["competitor-one.com"]}'
curl localhost:3000/api/v1/research/jobs/<jobId>            # progress + per-step status
curl localhost:3000/api/v1/research/<researchId>            # report
curl localhost:3000/api/v1/research/<researchId>/output     # full versioned JSON contract for later agents
```

The default `SEO_RESEARCH_PROVIDER=mock` returns **synthetic, clearly labelled** data so the pipeline works offline; use
`SEO_RESEARCH_PROVIDER=dataforseo` with credentials for real metrics (opt-in, paid, see the doc for cost controls and the
"not verified against the live API" note). Set `API_KEYS` to require an API key on the research routes.

## Module 3: AI Content Generation & SEO Strategy Agent

Turns Module 1 + Module 2 data into a prioritised content strategy, editable briefs and outlines, drafts (blog, guide, landing,
service, product, category, FAQ...), refresh plans for existing pages, internal-link suggestions, brand voices, quality checks,
versions and a human approval workflow. **It only produces proposals; it never publishes or edits a live site.**
Full guide: [docs/module-3-content-generation.md](docs/module-3-content-generation.md).

```bash
# needs a Module 2 research run (see above); works offline with the built-in MOCK AI provider (no API keys)
curl -X POST localhost:3000/api/v1/content/strategies -H 'content-type: application/json' -d '{"projectId":"<projectId>","researchId":"<researchId>"}'
curl localhost:3000/api/v1/content/jobs/<jobId>                                       # progress, steps, token usage
curl -X POST localhost:3000/api/v1/content/briefs -H 'content-type: application/json' -d '{"projectId":"<p>","researchId":"<r>","strategyId":"<s>","topicId":"<topic id>"}'
curl -X POST localhost:3000/api/v1/content/briefs/<briefId>/approve                    # review + approve the brief (optionally outline too)
curl -X POST localhost:3000/api/v1/content/generate -H 'content-type: application/json' -d '{"briefId":"<briefId>"}'   # add "dryRun":true for a token estimate
curl localhost:3000/api/v1/content/<contentId>/contract                                # versioned JSON contract for Modules 4/5
curl -X POST localhost:3000/api/v1/content/<contentId>/approve -H 'content-type: application/json' -d '{"notes":"ok"}'
```

`CONTENT_AI_PROVIDER=mock` (default) returns **synthetic, clearly labelled** text. For real output set
`CONTENT_AI_PROVIDER=openai|anthropic` plus that provider's `*_API_KEY` **and** `*_MODEL` (model names are never hard-coded;
the real adapters have not been run against the live services in this repo's tests). Content jobs run on their own BullMQ queue;
`QUEUE_MODE=inline` needs no Redis. Product pages and case studies require supplied `facts`; nothing is invented.

## Environment variables

See `.env.example` (every variable is commented). Key ones:

| Variable | Default | Notes |
|---|---|---|
| `MONGODB_URI`, `REDIS_URL` | local | |
| `QUEUE_MODE` | `bullmq` | `inline` runs crawls in-process (dev) |
| `CRAWL_MAX_PAGES` | 1000 | Server-side ceiling; requests can only lower it |
| `CRAWL_MAX_DEPTH`, `CRAWL_CONCURRENCY` | 5, 3 | |
| `CRAWL_REQUEST_TIMEOUT_MS`, `CRAWL_RETRY_ATTEMPTS` | 15000, 2 | Exponential backoff |
| `CRAWL_MIN_DELAY_MS` | 250 | Per-host spacing; robots `Crawl-delay` wins if larger |
| `CRAWL_RESPECT_ROBOTS` | true | |
| `ALLOW_PRIVATE_NETWORKS` | false | **Never enable in production** (tests only) |
| `EXTRACTION_MIN_WORDS` | 60 | Below this the quality check may trigger fallbacks |
| `ENABLE_PLAYWRIGHT_FALLBACK` | true | Renders JavaScript-only pages (React/SPA) in a headless browser. Finds Playwright's Chromium, else installed Chrome/Edge, else `PLAYWRIGHT_EXECUTABLE_PATH`; set `false` to disable |
| `FIRECRAWL_API_KEY` | empty | Empty = Firecrawl disabled. Never committed. |
| `STORE_RAW_HTML` | false | Store raw HTML per page (large) |
| `CONTENT_AI_PROVIDER` | `mock` | Module 3: `mock` \| `openai` \| `anthropic` (+ `OPENAI_*` / `ANTHROPIC_*` key and model) |
| `CONTENT_MAX_TOKENS`, `CONTENT_STRUCTURED_RETRIES` | 8000, 2 | Per-call output ceiling; bounded JSON-correction retries |
| `CONTENT_PROJECT_TOKEN_LIMIT`, `CONTENT_PROJECT_BUDGET_USD`, `CONTENT_MAX_JOBS_PER_PROJECT_PER_DAY` | unlimited, unlimited, 200 | Per-project cost guard rails |
| `CONTENT_USD_PER_MTOK_INPUT/OUTPUT` | unset | Your real prices; unset = cost reported as unknown (never guessed) |
| `VALIDATION_AI_PROVIDER` | `inherit` | Module 4 optional AI review: `inherit` \| `mock` \| `openai` \| `anthropic` (see the Module 4 doc for the other `VALIDATION_*` settings) |

## Module 4: SEO Validator Agent

Evaluates Module 3 content (a specific stored version) against its approved brief, the Module 2 research and the Module 1 crawl:
technical on-page SEO, keywords, search intent, content quality, brief compliance, links, metadata/structured data and factual
grounding, producing an explainable 0-100 score, issues with severity, evidence and recommendations, and a versioned contract for
Module 5. **It only evaluates and recommends: it never edits, approves or publishes content.** Rule-based validation is the
default (no API calls, no cost); an optional AI semantic review can be requested per run.
Full guide: [docs/module-4-seo-validator.md](docs/module-4-seo-validator.md).

```bash
curl -X POST localhost:3000/api/v1/validation/run -H 'content-type: application/json' -d '{"contentId":"<contentId>"}'
curl localhost:3000/api/v1/validation/<validationId>/summary            # score, counts, readiness + Module 5 contract
curl 'localhost:3000/api/v1/validation/<validationId>/issues?severity=critical,high'
curl localhost:3000/api/v1/validation/rules                               # tunable rules; PATCH /rules/:ruleId to change one
```

## Agent 2: SEO Improvement Strategist (`/api/v1/seo-improvement-plans`)

Turns a completed Agent 1 audit (one page or a site sample) into a prioritized, evidence-backed improvement plan: what is wrong, why, where, what to add, change or remove, images and diagrams worth adding, metadata drafts, internal-link suggestions between audited pages, freshness checks and developer tasks. It only proposes: nothing on a website is changed and the audit is only read. Every recommendation cites audit evidence or quoted page text. An optional AI content-gap stage (`options.useAi`) is off by default and its output must quote the page; no research provider is configured, so claims that depend on current facts are marked "requires research". Details: `docs/seo/module-2-architecture.md`, `module-2-recommendation-schema.md`, `module-2-test-plan.md`, `module-2-test-results.md`.

```bash
curl -X POST localhost:3000/api/v1/seo-improvement-plans -H 'content-type: application/json' -d '{"auditId":"<audit id>"}'
curl "localhost:3000/api/v1/seo-improvement-plans/<id>?priority=high"
curl "localhost:3000/api/v1/seo-improvement-plans/<id>/report?format=markdown"
curl -X PATCH localhost:3000/api/v1/seo-improvement-plans/<id>/recommendations/REC-001 -H 'content-type: application/json' -d '{"status":"approved"}'
```

## Competitor analysis (`/api/v1/competitor-benchmarks`)

Before Agent 2 recommends anything, `/analyze` finds who ranks for the page's search and compares them with the page. The keyword is filled in from Search Console or the page title (editable); the top Google results for the market (India, English by default) come from the free search services (Serper, SerpAPI, SearXNG) or DataForSEO; the top 5 (your own site excluded) and up to 5 URLs you paste are read politely (robots.txt respected) and compared on sections, questions, markup, tables, images, length, title and H1. Agent 2 then adds recommendations that name those pages, e.g. *"3 of 4 pages read, including #1, have a section on price trends; this page does not"*. With no search service set up only pasted URLs are compared; mock data is never used. Only headings, counts and markup types of competitor pages are stored, never their text. Set up with `npm run setup:vercel` (DataForSEO login, saved as Sensitive) and check with `npm run check:dataforseo -- "your keyword"`. Details: [docs/competitor-benchmark.md](docs/competitor-benchmark.md).

```bash
curl -X POST localhost:3000/api/v1/competitor-benchmarks -H 'content-type: application/json' -d '{"auditId":"<audit id>","keyword":"2 bhk flats in baner"}'
curl -X POST localhost:3000/api/v1/seo-improvement-plans -H 'content-type: application/json' -d '{"auditId":"<audit id>","competitorBenchmarkId":"<benchmark id>"}'
```

## Search Console connector (`/api/v1/gsc`) and the one-page UI (`/analyze`)

Read-only Google Search Console access (scope `webmasters.readonly`): connect once with Google sign-in (`GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`; the refresh token is stored encrypted), pull per-page clicks, impressions, CTR, position and queries for 1 to 90 days, rank the pages that already get impressions (`low CTR`, `near the first page`, `declining`) and start Agent 1 on the top ones. The click estimates use an assumed CTR-by-position curve: they order pages, they are not forecasts. `/analyze` runs the whole flow in one page: URL or Search Console, Agent 1 progress, the competitor analysis, Agent 2 recommendations, approve or reject, then drafts.

## Module 3: Page Draft Generator (`/api/v1/page-drafts`)

Turns **approved** Agent 2 recommendations into draft page changes, each traceable to its recommendation, the page text and the audit rule (title, description and heading replacements, section inserts, internal links, visual specs, developer tickets) with a preview of the page. Rules-based drafting first; a language model (`CONTENT_AI_PROVIDER` = `mock`, `openai`, `anthropic` or `groq`) only when a request sets `useAi`, with schema validation and a quality gate (verbatim basis, no URLs, no figures that are not on the page). Proposals only: nothing is published. Spec: `docs/seo/module-3-spec.md`; results: `docs/seo/module-3-test-results.md`.

```bash
curl -X POST localhost:3000/api/v1/page-drafts -H 'content-type: application/json' -d '{"planId":"<plan id>","useAi":false}'
curl "localhost:3000/api/v1/page-drafts/<id>/report?format=markdown"
curl -X PATCH localhost:3000/api/v1/page-drafts/<id>/changes/CHG-001 -H 'content-type: application/json' -d '{"status":"accepted"}'
```

Groq: set `CONTENT_AI_PROVIDER=groq`, `GROQ_API_KEY` and `GROQ_MODEL` (a model id from console.groq.com/docs/models; model names are never hard-coded).

## Module 4: Draft Re-audit (`/api/v1/draft-audits`)

Step 6 of the main workflow. Independently checks the **accepted** changes of a draft set. It fetches the page once, applies the accepted changes to a copy of the page's HTML, and runs Agent 1's own rules and scoring on both the original and the changed copy, so the only difference between the two is the drafted changes. It does not trust Module 3's text: it reads only the stored changes and the audit rules each recommendation came from.

The report gives, per page: SEO and AIO score before and after; every rule that improved or got worse; a verdict per recommendation (`improved`, `partly_improved`, `no_change`, `worse`, `not_measurable` when no audit rule covers it, `not_applied` when the page text could not be matched or the change needs a person or developer); and a "still needs work" list. Nothing is published, and the audit, plan, draft and recommendation statuses are never modified.

```bash
curl -X POST localhost:3000/api/v1/draft-audits -H 'content-type: application/json' -d '{"draftId":"<draft id>"}'   # add "include":"accepted_and_proposed" to include unreviewed changes
curl "localhost:3000/api/v1/draft-audits/<id>/report?format=markdown"
```

Limits: rule-based checks only (editorial checks that need a model are not run), links are not checked for broken destinations, and it audits a constructed copy, so the real page may render differently once the changes are built into the site. Details and test results: [docs/seo/module-4-test-results.md](docs/seo/module-4-test-results.md).

## Module 5: Hand-off (`/api/v1/handoff`) and Autopilot (`/api/v1/autopilot`)

**Hand-off** turns a finished re-audit into a change pack: for every applied change the exact text, a ready HTML snippet, plain instructions for a person editing the CMS, and the re-audit's verdict (verified, unverified, or "do not publish"), plus a checklist of what needs a person and what still needs work. Printable HTML, Markdown and JSON. The user records `ready`, `published` or `skipped` per change; RankPilot never publishes. Spec: [docs/seo/module-5-spec.md](docs/seo/module-5-spec.md).

**Autopilot** runs one pass for a Search Console property: sync, rank weak pages (impressions without clicks, striking distance, audit score, draftable recommendations), audit them (Module 1), plan with the Search Console numbers (Module 2), approve, draft (Module 3), accept, re-audit (Module 4). `POST /api/v1/autopilot {siteUrl, days, top, useAi, autoApprove}` then poll `GET /api/v1/autopilot/:id`. With `autoApprove:false` it stops after the plan for human approval. Autopilot itself publishes nothing; the **closed loop** (`/api/v1/loops`, [docs/closed-loop.md](docs/closed-loop.md)) runs it on a schedule and turns its title and description changes into a guarded pull request.

Setup and demo: [docs/deployment.md](docs/deployment.md), [docs/demo-runbook.md](docs/demo-runbook.md).

## Agent 1: Google SEO & AIO Auditor

Audits **one public page** against Google's official Search documentation: it fetches the real page (rendering it in a headless
browser only when it needs JavaScript), extracts evidence, judges it with rules from a version-controlled knowledge base
(`docs/seo/`, every rule cites its Google source), and produces transparent, reproducible scores plus an evidence-based report.
**Deterministic code decides every measurable check; an LLM is used only for editorial checks, only on request, and can never
fail a rule.** Checks that cannot be verified are reported as `not_verifiable`, never as passed. Scores are an internal assessment,
not a Google ranking score: a high score means clean technical and on-page markup, not a page that ranks (each report lists the ranking drivers it could not assess). Agent 2 (the improvement agent) is not implemented; the report is structured for it.
Guides: [docs/seo/google-sources.md](docs/seo/google-sources.md), [scoring-methodology.md](docs/seo/scoring-methodology.md),
[audit-limitations.md](docs/seo/audit-limitations.md), [agent-1-test-plan.md](docs/seo/agent-1-test-plan.md),
[agent-1-test-results.md](docs/seo/agent-1-test-results.md), [agent-1-scoring-validation.md](docs/seo/agent-1-scoring-validation.md).

```bash
# UI: http://localhost:3000/audit      API docs: http://localhost:3000/docs
curl -X POST localhost:3000/api/v1/seo-audits -H 'content-type: application/json'   -d '{"url":"https://example.com/blog/seo-guide","targetKeyword":"SEO optimization","contentType":"blog_article"}'
curl localhost:3000/api/v1/seo-audits/<id>                 # real stage progress + scores
curl localhost:3000/api/v1/seo-audits/<id>/report          # full structured report (or ?format=markdown)
curl localhost:3000/api/v1/seo-audits/knowledge-base       # every rule with its Google source

npm run script:audit -- https://example.com --out tmp/audits     # audit from the CLI, writes the full JSON report
npm run script:verify-sources                                    # re-check every Google source URL and date
```

**Site sample:** `POST /api/v1/seo-audits/site` with ONE `url` audits 5 pages (`pages` 1-10) picked from the site's sitemap and returns a combined summary (mean score, lowest page, repeated issues, duplicate titles/descriptions/H1, shared canonicals and near-duplicate body text); or send `urls` (max 10) to audit a list as given. In the UI choose "A sample of the site".

Only `url` is required. `targetKeyword`, `targetAudience`, `contentType` and `options` (`aiAssist`, `linkCheck`, `pageSpeed`) are optional;
without a keyword the search-intent checks are not applicable and are not scored. Settings: `AUDIT_*` in `.env.example`.

## Layout

```
src/
  config/                 zod-validated env config
  shared/                 logger (pino), errors, middleware, mongo/redis connections
  modules/scraper/        self-contained Module 1
    extractors/           generic Cheerio/Readability extraction (seo, headings, content, images, links, structured data)
    providers/            fetch (default), playwright (fallback), firecrawl (optional fallback)
    analyzers/            extraction-quality checks that decide whether to fall back
    scorers/              configurable rule-based scoring + off-page / semantic interfaces
    services/             scrape orchestration, crawl engine, robots, sitemap, persistence, audit, report
    queues/               BullMQ queue + worker
    models/ validators/ controllers/ routes/ types/ utils/
  modules/seo-research/   self-contained Module 2 (SEO research): providers/ analyzers/ services/ queues/ models/ validators/ controllers/ routes/
  modules/seo-auditor/    self-contained Agent 1 (Google SEO & AIO auditor): knowledge/ scanner/ evaluators/ scoring/ ai/ report/ services/ models/ routes/ (rules live in docs/seo/, UI in public/seo-audit/)
  modules/seo-validator/  self-contained Module 4 (SEO validator): analyzers/ scorers/ providers/ services/ queues/ models/ validators/ controllers/ routes/
  modules/content-generation/  self-contained Module 3: providers/ (mock, openai, anthropic) prompts/ templates/ schemas/ services/ queues/ models/ validators/ controllers/ routes/
tests/ unit/ unit/research/ unit/content/ integration/ fixtures/ test-sites/
docs/ instructions/ scripts/
```

## Documentation

- Module 2 (SEO research): [docs/module-2-seo-research.md](docs/module-2-seo-research.md)
- Module 3 (content generation): [docs/module-3-content-generation.md](docs/module-3-content-generation.md)
- Competitor analysis (who ranks, and what they have): [docs/competitor-benchmark.md](docs/competitor-benchmark.md)
[architecture](docs/architecture.md) · [scraper workflow](docs/scraper-workflow.md) · [SEO scoring](docs/seo-scoring.md) ·
[API](docs/api-documentation.md) · [database schema](docs/database-schema.md) · [future agents / JSON contract](docs/future-agents.md) ·
[test results & coverage](docs/test-results.md) · [limitations & cost](docs/limitations-and-cost.md) ·
examples: [extraction JSON](docs/examples/example-extraction.json), [audit JSON](docs/examples/example-audit.json)
