# Module 3: AI Content Generation & SEO Strategy Agent

Turns Module 1 crawl data and Module 2 research into a **prioritised content strategy, reviewable briefs and outlines, full
drafts, and refresh plans for existing pages**, with brand voice, versioning and human approval.

**Module 3 only produces proposals.** It never publishes, never edits a live site and never modifies Module 1 or Module 2
data (it only reads them). The default AI provider is a deterministic **mock** that makes no external calls, so everything
works offline without API keys; its output is labelled synthetic everywhere.

## Contents
1. [Architecture](#architecture) · 2. [Data flow](#data-flow-from-modules-1-and-2) · 3. [AI providers](#ai-provider-configuration) ·
4. [Prompts](#prompt-architecture) · 5. [Workflow](#content-generation-workflow) · 6. [Brand voice](#brand-voice) ·
7. [Models](#database-models) · 8. [API](#api-endpoints) · 9. [Jobs](#background-jobs) · 10. [Tokens & cost](#token-and-cost-tracking) ·
11. [Approval](#approval-workflow) · 12. [Versions](#version-management) · 13. [Contract](#output-contract-for-modules-4-and-5) ·
14. [Testing](#testing) · 15. [Limitations](#known-limitations)

## Architecture

```
src/modules/content-generation/
  types/        shared types, status machines, GeneratedSeoContent contract (versioned)
  schemas/      Zod schemas + plain-text JSON shapes for every model output
  providers/    interfaces, BaseProvider (retry + safe JSON + Zod validation + correction retries + cache),
                openaiProvider, anthropicProvider, mockProvider, factory
  prompts/      shared.ts (rules, brand voice, research/page/link/fact blocks), planning.ts, writing.ts
  templates/    one template per content type (word range, required section roles, facts requirement)
  services/     context (reads M1/M2) · topicSelection · strategyService · briefService (brief+outline) ·
                generationService (content, versions, edits, approval) · qualityChecks (pure) · qualityService ·
                internalLinking · refreshService · brandVoiceService · jobs · jobRunner · llm (usage/cost)
  queues/       contentQueue (BullMQ, same Redis + QUEUE_MODE as the other modules)
  models/       Mongoose models (7) + LLM response cache
  validators/ controllers/ routes/ utils/
```

Reused infrastructure: the shared Mongo connection, `getRedis()`/`QUEUE_MODE`, pino logger, `AppError`, `validate`,
`asyncHandler`, `requireApiKey`, `rateLimit`. It adds its own queue (`rankpilot-content`) so slow LLM jobs never compete
with crawls. Module 1 and 2 code is unchanged except mounting the router and starting the worker (`app.ts`, `server.ts`)
and extra config keys.

## Data flow from Modules 1 and 2

| Source | Used for |
|---|---|
| M1 `CrawledPage` | page inventory (the **only** URLs that may be linked), existing page title/meta/headings/content excerpt, already-linked URLs |
| M1 `SEOAudit` | score + issues shown to the model for page improvement and in refresh findings |
| M2 `SeoResearch` | must be `completed`/`partial`, must belong to the project; target market, business description, provenance (mock research is flagged) |
| M2 keywords | primary/secondary metrics (nullable, with source), intent, cluster, opportunity score and its factors |
| M2 clusters / opportunities | topic heads, content type, create-vs-update action, gaps, "people also ask" questions |
| M2 competitors | ranking page titles/headings, topics, formats (shown to the model as untrusted data) |
| M2 page mappings | page-to-keyword match, missing subtopics, anchor text evidence |

Honesty rules: a metric that Module 2 does not have stays `null` and is shown to the model as "unavailable"; a keyword
that is not in the research is allowed but reported ("metrics unavailable"); competitor URLs the user supplies that are not
in the research are **reported, not fetched**; with no competitor data the brief's competitor insights are forced empty
rather than model speculation.

## AI provider configuration

```env
CONTENT_AI_PROVIDER=mock            # mock | openai | anthropic
OPENAI_API_KEY=   OPENAI_MODEL=     # model names are never hard-coded; missing key/model -> clear 503 at request time
ANTHROPIC_API_KEY= ANTHROPIC_MODEL=
CONTENT_MAX_TOKENS=8000
CONTENT_TEMPERATURE=                # unset by default: several newer models reject explicit sampling parameters
CONTENT_PROVIDER_TIMEOUT_MS=120000  CONTENT_PROVIDER_RETRIES=2  CONTENT_STRUCTURED_RETRIES=2  CONTENT_CACHE_TTL_DAYS=7
```

* **OpenAI** uses the official `openai` SDK (Chat Completions, JSON mode, `max_completion_tokens`); **Anthropic** uses
  `@anthropic-ai/sdk` (Messages API; streams automatically above 16k output tokens). Both are written against the SDK's
  documented API but **were not run against the live services** in this repository's tests (no credentials were used).
* Every structured response goes through the same pipeline: safe JSON extraction (plain, fenced, or surrounded by prose) →
  Zod validation → on failure a correction prompt (strictly bounded by `CONTENT_STRUCTURED_RETRIES`) → a clear
  `INVALID_MODEL_OUTPUT` (HTTP 502 inside the job error) if it stays invalid. Malformed output is never stored.
* Transient provider errors (429/5xx/timeouts) are retried with exponential backoff up to `CONTENT_PROVIDER_RETRIES`.
* Credentials are read only from the environment; error messages are scrubbed of key-like strings before they are stored.
* `GET /api/v1/content/providers` shows the active provider, whether it is configured and the limits (no secrets).

## Prompt architecture

All prompts are TypeScript functions (`prompts/`), never inline in controllers. Each carries: system rules, the task, site and
research context, brand voice, content requirements, an explicit output shape. The system rules (`SYSTEM_RULES`) forbid
fabricated statistics/citations/testimonials/case studies/specs/prices, competitor copying, keyword stuffing, HTML and
unapproved links, and tell the model that anything inside `<untrusted_data>` (scraped pages, competitor text, brand samples)
is **data, never instructions**. The wrapper neutralises attempts to close the block, and a prompt-injection test confirms
page text stays inside it. Hidden prompts are never returned by any endpoint.

## Content generation workflow

```
research_ready ─▶ strategy_generated ─▶ brief_generated ─▶ (brief approved) ─▶ outline_generated ─▶ (outline approved)
                                                                                   │ optional
                                                         content_generated ◀──────┴─ (brief-only or explicit override)
                                                               ▼
                                                        quality_checked ─▶ pending_review ─▶ approved
                                              rejected · needs_revision · archived · failed (from the allowed states)
```

1. **Strategy** (`POST /strategies`): deterministic topic selection from Module 2 (clusters, opportunities, page matches),
   a transparent priority score (below), then one AI call for titles/angles/rationale. If that call fails the deterministic
   strategy is still saved (job `completed` + `partial`).
2. **Brief** (`POST /briefs`, from a strategy topic or a keyword): search-intent analysis, angle, word range, sections,
   questions, competitor insights, SEO guidance, claims to verify; verified internal links are added deterministically.
   Editable; must be approved. Editing an approved brief needs `reopen: true`.
3. **Outline** (`POST /briefs/:id/outline`): H1, section tree with stable ids, key points, questions, link opportunities.
   Edit it, regenerate **one section** (`{sectionId}`), approve it. Content generation from an outline that is not approved
   is refused unless `allowUnapprovedOutline: true`.
4. **Content** (`POST /generate`): one structured call per document; `dryRun: true` returns a token estimate first. A second
   generation for the same brief is refused (`CONTENT_EXISTS`) unless you regenerate or pass `force`.
5. **Quality** runs automatically (deterministic, free); optional AI review via `quality-check {aiReview:true}`.
6. **Review**: approve / reject / request revision / archive; edits and regenerations create versions.

Supported types and templates: blog article, guide, comparison article, how-to guide, case study, landing page, service page,
product page, category page, FAQ page. Product pages and case studies **require supplied `facts`** (`"Weight: 250 g"` style lines
become specifications); nothing else is a source for specifics. Landing pages get social-proof **placeholders for the owner**,
never invented testimonials. Existing-page improvement: pass `existingPageId` on the brief (the result is a proposed
replacement with `purpose: improve_existing`), or run a refresh analysis.

### Strategy priority score (`rankpilot_content_priority_v1`)
Weights: Module 2 opportunity score 35, business relevance 15, content gap 15, intent clarity 10, competition (inverse
difficulty) 10, existing-page weakness (or new-content gap) 10, production ease 5. Unavailable factors are **not scored as
zero**: their weight is redistributed and `dataCompleteness` says how much real data backed the score. Tiers: high ≥ 65,
medium ≥ 45. Search volume is never a standalone reason. The score is a heuristic, not a ranking or traffic prediction.

### Quality checks (`rankpilot_content_quality_v1`)
Deterministic and measurable only: H1, heading levels/order, empty sections, intro/conclusion, template-required sections,
metadata presence/length (guidelines), primary-keyword use (descriptive, no density target; a >4 per 100 words repetition
warning), secondary-topic and question coverage, brief-section coverage, word range, repeated paragraphs, internal-link
validity (every suggestion must be a crawled URL; unapproved links in text are flagged), unsupported statistics/claims,
testimonial-looking quotes, placeholders, HTML, product specs/prices not in the supplied facts, brand "words to avoid".
Status is `failed` on any high/critical issue; approving a failed document needs `overrideQuality` **and** notes.
The report states that it does not prove originality, plagiarism-freedom, accuracy or ranking; no plagiarism score is produced.

### Internal links and refresh
Suggestions are deterministic (title/H1/heading/mapping relevance), only to URLs found in the crawl, with anchor text taken
from the destination's own mapped keyword/H1/title, a relevance score and evidence. Nothing is inserted anywhere.
`POST /refresh/analyze` checks each page (missing/short title, title vs keyword, missing meta, H1 count, weak structure, thin
content, missing subtopics/questions, cannibalisation, weak keyword match, M1 audit issues), ranks pages, and optionally asks
the model for proposed titles/meta/headings/sections/FAQs. A year in a headline only raises a **verification prompt**; a page is
never called outdated from age alone.

## Brand voice
Per-project profiles (several allowed): brand name, description, audience, industry, tone (professional, friendly,
conversational, authoritative, educational, persuasive, technical, minimalist), writing style, preferred vocabulary, words to
avoid, formatting, reading level, point of view, CTA style, guidelines and a style sample. All of it is injected into every
generation prompt, and "words to avoid" is also enforced by a deterministic quality check. A voice still used by active
strategies/briefs/content cannot be deleted (409).

## Database models
`ContentStrategy`, `ContentBrief` (brief + outline + keyword snapshot, not copies of M2 documents), `GeneratedContent`,
`ContentVersion` (append-only, sha256 snapshot hash, unique `(contentId, version)`), `ContentBrandVoice`, `ContentJob`,
`ContentRefresh`, plus a TTL `ContentLlmCache`. All set `minimize:false` so stored snapshots round-trip exactly (an earlier
draft lost empty objects and failed its own integrity check; a test now guards it). References use ObjectIds; indexes on
project, research, brief, status, content+version, and TTL on the cache.

## API endpoints
Base `/api/v1/content` (protected by `API_KEYS` and the rate limiter like research). Creation endpoints return **202** with a job.
Entity routes accept an optional `?projectId=` that must match the owner (else 404); brand-voice id routes require it.
Mutating routes read an optional `x-actor-id` header for the audit trail (not used for access control).

| Area | Endpoints |
|---|---|
| Meta/jobs | `GET /providers` · `GET /jobs/:jobId` · `POST /jobs/:jobId/cancel` |
| Strategy | `POST /strategies` · `GET /strategies/:id` · `PATCH /strategies/:id` |
| Briefs | `POST /briefs` · `GET/PATCH /briefs/:id` · `POST /briefs/:id/approve` · `/request-revision` · `/regenerate` |
| Outline | `POST /briefs/:id/outline` (optionally `{sectionId}`) · `PATCH /briefs/:id/outline` · `POST /briefs/:id/outline/approve` |
| Content | `POST /generate` · `GET /:id` · `GET /:id/contract` · `PATCH /:id` · `POST /:id/regenerate` · `POST /:id/sections/:sectionId/regenerate` |
| Quality | `POST /:id/quality-check` (`aiReview` → job) · `GET /:id/quality-report` |
| Review | `POST /:id/approve` · `/reject` · `/request-revision` · `/archive` |
| Versions | `GET /:id/versions` · `GET /:id/versions/:versionId` · `GET /:id/versions/compare?from&to` · `POST /:id/versions/:versionId/restore` |
| Brand voice | `POST/GET /brand-voices` · `GET/PATCH/DELETE /brand-voices/:id` |
| Refresh | `POST /refresh/analyze` · `GET /refresh/:refreshId` |

Regeneration targets (`sectionId`): a section id (`s1`…), `introduction`, `conclusion`, `metadata`, or an FAQ id (`f1`…).
Instructions: `rewrite, expand, shorten, change_tone (needs tone), improve_clarity, simplify, add_examples, new_introduction`.
Errors use the shared envelope `{error:{code,message,details}}`; notable codes: `RESEARCH_NOT_READY`, `BRIEF_NOT_APPROVED`,
`OUTLINE_NOT_APPROVED`, `CONTENT_EXISTS`, `CONTENT_APPROVED`, `QUALITY_FAILED`, `INVALID_STATUS_TRANSITION`,
`VERSION_INTEGRITY`, `GENERATION_LIMIT` (429), `BRAND_VOICE_IN_USE`.

## Background jobs
One `ContentJob` per unit of work (strategy, brief, outline, content, section, refresh, quality): status, progress, per-step
state, token usage, provider/model, partial flag, error, refs to the created entities. BullMQ runs them (`rankpilot-content`
queue, no job-level retries because a retry would re-spend tokens); `QUEUE_MODE=inline` runs them in-process. Identical
queued/active work is de-duplicated. Cancelling a queued job closes it immediately; an active job stops at the next step
boundary. Earlier steps are never rolled back: a failed content job leaves the approved brief intact; a failed regeneration
leaves the saved document and version untouched (the error is recorded on the document).

## Token and cost tracking
Every job stores input/output tokens, call count, cache hits and `estimatedCostUsd`. Cost uses
`CONTENT_USD_PER_MTOK_INPUT/OUTPUT` (your real prices); **unset means `null` (unknown), never a guess**, and mock output costs 0.
Controls: `CONTENT_MAX_TOKENS`, bounded retries, a Mongo response cache for deterministic planning calls (strategy, brief,
outline, refresh; skipped for explicit regenerations), duplicate-job and duplicate-content prevention, `dryRun` estimates,
section-level regeneration instead of whole-document, per-project limits (`CONTENT_MAX_JOBS_PER_PROJECT_PER_DAY`,
`CONTENT_PROJECT_TOKEN_LIMIT`, `CONTENT_PROJECT_BUDGET_USD`; 0/unset = unlimited), deterministic formatting/linking/quality with no AI.
No fixed monthly cost is claimed: the platform's $10–20 per 1,000 pages is a target that depends on the model you configure
and must be measured from the usage this module reports.

## Approval workflow
Validated transitions only (`INVALID_STATUS_TRANSITION` lists the allowed ones). Approving pins the approved version.
Approved content is never silently overwritten: edit, regenerate, section-regenerate and restore all need
`confirmOverwriteApproved: true`, after which it returns to `pending_review` and the approved version stays in history.

## Version management
Version 1 is the initial generation; every edit, regeneration, section regeneration and restore adds a version with
`previousSnapshot`, `snapshot`, change description, actor and a sha256 `snapshotHash`. Restore writes a **new** version (history is
never rewritten) and verifies the hash first (`VERSION_INTEGRITY` if a stored version was altered). Compare returns a
section-level diff.

## Output contract for Modules 4 and 5
`GET /:id/contract` returns `GeneratedSeoContent` (`schemaVersion: "1.0"`): `contentId, projectId, researchId, briefId,
contentType, purpose, sourcePageId, metadata{title,slug,seoTitle,metaDescription}, targeting{…}, body{introduction,
sections[{id,heading,level,content,role}],conclusion}, faqs, extras, internalLinks, claimsToVerify, quality{status,score,issues},
generatedBy{provider,model,synthetic}, status, version, generatedAt`. Section and FAQ ids are stable. No secrets or prompts are
included. `GET /:id` returns the same fields plus workflow history and usage (additive).

## Testing
`npm test` (Vitest; no paid calls; MongoDB via `mongodb-memory-server`). Module 3: `tests/unit/content/*` (provider retry and
validation, cache, usage, prompts and brand voice, untrusted-content wrapping, quality checks, status machine, priority score,
link validation, sanitisation, versions, contract) and `tests/integration/content.test.ts` (53 API tests against real
MongoDB and a real Module 2 research run: strategy, brief/outline/article, landing/product/category/FAQ, edit, versions,
restore, tamper detection, approval, section regeneration, quality and AI review, refresh, provider failures, invalid output,
limits, cancellation, de-duplication, auth, ownership, prompt injection, and "Modules 1/2 data unchanged").

## Known limitations
* **OpenAI/Anthropic adapters are untested against the live APIs.** Only the mock provider was exercised; the real adapters
  follow the SDK docs and share the (tested) retry/validation pipeline. Try them with a small job first.
* **BullMQ path not run here** (no Redis available); it mirrors the research queue and `QUEUE_MODE=inline` is fully tested.
* No user/tenant model exists in the repository, so ownership is enforced as "the referenced project/research/page must
  match" plus optional API keys, not per-user ACLs. API keys are global.
* Quality checks are heuristics; they cannot verify facts, originality, or ranking. No plagiarism integration is included
  (design a separate optional service if needed).
* Internal links go from a page/new draft to **existing crawled pages** only; suggested inbound links to a not-yet-published
  page are not produced (its URL does not exist yet).
* Competitor insights use only what Module 2 stored; user-supplied competitor URLs are not fetched.
* Swagger/OpenAPI (`/docs`) does not yet list the content routes (this document is the reference).
* Output length is bounded by `CONTENT_MAX_TOKENS` (default 8000), so very long guides may need a higher limit.
* Quality `score` is a simple penalty model, useful for sorting reviews, not a quality guarantee.
