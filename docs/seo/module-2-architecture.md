# Module 2: SEO Improvement Strategist (Agent 2): architecture

Location: `src/modules/seo-improvement-strategist`. API: `/api/v1/seo-improvement-plans`. UI: the "Improvement plan" card on every audit result at `/audit`.

> **Naming.** This repository already numbers an earlier "Module 2" (SEO Research, `src/modules/seo-research`), "Module 3" (content generation) and "Module 4" (SEO validator). The strategist described here is what the code and Agent 1's report contract call **Agent 2**, the consumer of Agent 1's stored report. The folder name follows the specification (`seo-improvement-strategist`). The future implementation module in the specification ("Module 3") is **not** the existing content-generation module and is not built.

## What it does

It turns a completed Agent 1 audit (one page, or a site sample) into a prioritized, evidence-backed improvement plan: what is wrong, why, where, what to add, change or remove, what to do about images, metadata, links, freshness and technical issues, in what order, and how to check it was done. It only proposes. It never edits a website, never writes to the audit, and never fetches the page again.

## Data flow

```
Agent 1 audit (GoogleSeoAudit.report, or GoogleSeoSiteAudit + its page audits)   ← read only
        │  services/inputLoader.ts
        ▼
 PageInput[] {auditId, url, report}      + site summary (cross-page findings), when a site audit
        │  engine/planner.ts
        ├─ A  audit interpretation        engine/auditInterpreter.ts   failed/warned rules → implementation tasks
        ├─ B/C deterministic diagnosis    engine/metadata.ts, content.ts, visuals.ts, freshness.ts, internalLinks.ts, siteWide.ts
        ├─ B/C/D optional AI content gaps ai/gapsAi.ts   (off unless options.useAi; existing provider layer)
        ├─ E  quality gate                engine/quality.ts   every recommendation, whoever proposed it
        ├─    optional research           research/provider.ts   (no live provider in this phase)
        ▼
 ImprovementPlanReport → MongoDB `seo_improvement_plans` → API / Markdown / UI
```

Agent 1 does its own scan, so Agent 2 does **not** need a Module 1 `ScrapedPageOutput`. The Agent 1 report already carries the extracted snapshot the plan reads (title, description, headings, main text, links, images, dates, structured data). The plan references the audit by id (`auditId` / `siteAuditId`) and copies only what it needs.

## What is reused

| Reused | From |
|---|---|
| Stored reports and rule results | `seo-auditor` models (`GoogleSeoAudit`, `GoogleSeoSiteAudit`) |
| Site-level cross-page findings and "what to do next" | `summarizeSite` output stored on the site audit |
| Effort estimates per rule | `EFFORT` in `seo-auditor/report/builder.ts` (now exported) |
| LLM provider layer, response cache, prompt sanitising | `content-generation/providers`, `utils/text` (a new task name `seo_strategy` was added) |
| Provider selection and secret redaction | `createAuditProvider` / `redactSecrets` in `seo-auditor/ai` (a small refactor exposes the factory) |
| API-key auth, rate limit, validation, error classes | `shared/middleware`, `shared/errors` |

Nothing is rescraped, no rule engine is duplicated and no score is recalculated.

## Stages

**A. Audit interpretation.** Each failed or warned, non-informational, non-synthetic rule that no specialist covers becomes an implementation recommendation: the audit's own reason is the problem statement; the plan adds who must act (`developerAction`), the component, how to verify (re-audit the rule) and its place in the plan. Rules that a specialist turns into something richer (titles, descriptions, headings, alt text, thin content, repetition, dates, link text) are skipped here.

**B/C. Deterministic diagnosis.** Each generator fires only on evidence:

| Generator | Fires on | Never does |
|---|---|---|
| Metadata | ONP-001..006 failed or warned | invents a keyword; proposes a title or description from anything but the page's own H1, title or opening sentences (labelled a draft with its basis) |
| Content and headings | a heading with few words beneath it; generic headings ("Overview"); a long page with no subheadings; CQ-001 / CQ-003 / ONP-008 | asks for more words for their own sake |
| Visuals | step-by-step wording and no image (diagram or screenshots); a prose comparison (table); missing or useless alt text; many images for little text | adds an image to raise a count; invents a chart or figure |
| Freshness | a future-tense statement about a year that has passed ("demonstrably outdated"); a "latest/current" claim tied to an old year, or prices on an old page ("possibly outdated"); no visible date (reported separately: not the same as outdated) | claims to know what is currently true |
| Internal links | page A's text already contains audited page B's topic phrase verbatim and A does not link to B (and the reverse); vague anchor text | names a URL that was not audited |
| Site-wide | one rule failing on at least 3 pages and 40% of the sample; duplicate titles / descriptions / H1; shared canonicals; near-duplicate text; weakly linked pages | tells the owner to merge similar pages automatically |

A rule that repeats across many pages is reported once, site-wide, listing every affected URL; its per-page copies are dropped.

**AI content-gap stage (optional).** One bounded, schema-validated call per page, only when `options.useAi` is set. In a site plan only the three lowest-scoring pages are sent. The model must quote the page verbatim and name one of its headings; its proposals may not contain URLs or statistics the page does not contain; its confidence is capped at 0.7; and synthetic (mock) output is never turned into a recommendation. A failed call leaves the deterministic plan intact.

**E. Quality gate** (`engine/quality.ts`, applied to everything):

1. generic advice is dropped ("add more keywords", "write a longer article", "add more images", "improve content quality");
2. a recommendation needs evidence: an existing audit rule, a verbatim quote found in the page, an affected section, or a list of affected pages;
3. quotes that are not on the page are removed; cited rule ids that do not exist are removed;
4. link suggestions may only name audited pages (otherwise the suggestion is dropped);
5. priority is assigned by our own rule, never by the proposer; duplicates are removed; ids are numbered; each recommendation is validated against the Zod schema.

## Priority (our own, separate from Google's severity)

`prioritize()` in `engine/util.ts`: severity points (critical 4, high 3, medium 2, low 1, informational 0.3) × status weight (failed 1, warning 0.6, opportunity 0.4) × a spread factor for site-wide items (up to 1.5) × an impact factor. Indexing blockers are always critical; "critical" is otherwise reserved for failed critical checks. Every recommendation carries `priorityReason` in words.

## Roadmap

Each recommendation lands in exactly one group: quick wins (low effort, at least medium priority), high-impact, medium-term, longer-term or optional.

## Research

`research/provider.ts` defines a `ResearchProvider` interface kept separate from the engine. This phase ships none. With `options.research` and no provider, recommendations that depend on current facts stay `requiresResearch: true` with `research: []`, and the plan says nothing was verified. A provider's sources are kept only if they have a title, a valid URL, an access date and the finding they support.

## Persistence

Collection `seo_improvement_plans` (`models/index.ts`). One document per generated plan, with the whole report in `report` and a few fields copied to the top level for listing (mode, url, auditId / siteAuditId, knowledge-base version, engine and prompt versions, AI provider and model, counts). Plans are never overwritten: generating again with `regenerate: true` adds a plan and keeps the old one. Without it, the existing plan for the audit is returned (no second model call). Recommendation statuses live inside the report and change one at a time (positional update); only `status` and `review` (note, who, when) change, never the recommendation itself.

## API

| Method and path | Purpose |
|---|---|
| `POST /api/v1/seo-improvement-plans` | body: exactly one of `auditId` / `siteAuditId`; optional `regenerate`, `userContext`, `options.useAi`, `options.research`. 201 new plan, 200 `reused: true` |
| `GET /api/v1/seo-improvement-plans` | list (no reports), filter by `url` |
| `GET /api/v1/seo-improvement-plans/:id` | plan; filter recommendations by `priority`, `category`, `status`, `pageUrl` |
| `GET /api/v1/seo-improvement-plans/:id/report?format=json\|markdown` | the report; Markdown follows sections A to K |
| `GET /api/v1/seo-improvement-plans/audit/:auditId` | every plan made for one audit |
| `PATCH /api/v1/seo-improvement-plans/:id/recommendations/:recommendationId` | `{status: pending\|approved\|rejected, note?}` |
| `GET /api/v1/seo-improvement-plans/providers` | AI and research provider status, no secrets |

Same API-key protection and rate limit as the audit routes. The project has no per-user ownership model: access control is by API key, exactly as for Agent 1. OpenAPI: `/docs`.

## Not built (by design)

Automatic rewriting, image generation, publishing or editing a site, and the implementation module that will consume approved recommendations. `implemented` and `verified` statuses exist in the schema for that module and cannot be set through this API.

## Search-aware recommendations

When a plan is created with a Search Console snapshot, `engine/searchAware.ts` looks at pages that already show in search (at least 20 impressions, and low CTR or position 20 or better). It takes the page's top queries (up to 8), finds words or two-word phrases shared by at least 2 of them or by queries holding 40% of impressions (ignoring stop words, the site name and the page's own subject words), and checks which of them the page text answers but the meta description does not mention. If there is one, it adds a single `metadata_improvement` recommendation. Its proposed description is the existing description plus one short fact copied word for word from the page (for example "Pin code 122016"), 90 to 160 characters, or no proposal when no clean fact can be extracted. It is skipped when a meta description recommendation from ONP-005/006 already exists for the page. Without a snapshot nothing changes. The audit score does not change; the check is clicks and CTR in Search Console over 28 days.
