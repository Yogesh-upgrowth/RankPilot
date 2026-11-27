# Module 2: recommendation and plan schema

Source of truth: `src/modules/seo-improvement-strategist/types/index.ts` (Zod schemas; every recommendation is validated before it is stored). Plan schema version `1.0`, engine version `1.0.0`, prompt version `strategist-gaps-1.0`.

## Recommendation

```jsonc
{
  "id": "REC-004",                       // numbered after sorting; stable within a plan
  "scope": "page" | "site",
  "pageUrl": "https://example.com/blog/post",   // site-wide items: the site root
  "affectedUrls": [],                     // site-wide items: every audited page concerned
  "title": "Explain the section \"What it costs\": it has only 3 words",
  "category": "content_addition",         // see list below
  "issue": "…",                           // what is wrong
  "evidence": {
    "sourceRuleIds": ["CQ-001"],          // Agent 1 rules this rests on (only ids that exist in the audit)
    "observed": "…",                      // what was measured
    "affectedSection": "What it costs",   // the part of the page, when there is one
    "quotes": ["What it costs"]           // verbatim from the page; quotes not found on the page are removed
  },
  "whyItMatters": "…",
  "recommendedAction": "…",
  "guidance": {                           // what a later module needs to act without guessing
    "suggestedHeading": null, "suggestedPosition": "Under the existing heading …",
    "requiredPoints": ["…"], "existingContext": "…",
    "currentValue": null, "proposedValue": null, "proposalBasis": null,   // metadata: a draft built only from the page's own text
    "visual": null,                       // { type, suggestedLocation, purpose, description, caption, altText, origin, requiredSource }
    "links": [],                          // [{ sourceUrl, destinationUrl, anchorText, insertionContext, reason }], audited URLs only
    "outdated": null                      // { existingStatement, whyVerify, sourceNeeded, updateDirection, freshnessClass }
  },
  "priority": "critical" | "high" | "medium" | "low" | "optional",
  "priorityReason": "…",                  // always present: why this priority
  "impact": "high" | "medium" | "low",
  "effort": "high" | "medium" | "low",
  "confidence": 0.6,                      // the engine's own estimate, not a probability; AI-proposed items are capped at 0.7
  "origin": "deterministic" | "ai",
  "developerAction": false,               // true when the site's templates, server or markup must change
  "affectedComponent": null,
  "requiresResearch": false, "researchNeeded": null,
  "research": [],                         // [{ title, url, publishedAt, accessedAt, finding }], never invented
  "verification": { "howToVerify": "…", "reauditRules": ["CQ-001"], "expectedTextPresent": [] },
  "status": "pending" | "approved" | "rejected" | "implemented" | "verified"
}
```

After a review the API adds `review: { note, by, at }`. Only `pending`, `approved` and `rejected` can be set through the API; `implemented` and `verified` are reserved for the future implementation module.

### Categories

`metadata_improvement`, `content_addition`, `content_update`, `content_rewrite`, `content_removal`, `heading_improvement`, `image_addition`, `image_replacement`, `image_alt_text` (added: alt-text problems are a distinct task from adding an image), `diagram_addition`, `table_addition`, `internal_linking`, `external_reference`, `structured_data`, `technical_seo`, `aio_improvement`, `freshness_update`, `user_experience`.

### Guarantees (enforced in code, covered by tests)

* Every recommendation cites an audit rule, a verbatim quote, a named section or a list of affected pages.
* No quote that is not on the page; no URL that was not audited; no research reference that is not a complete, valid source.
* A visual recommendation always has a type, location, purpose, description, caption and alt text; it is proposed only where the page's text shows a need.
* A freshness recommendation always says which statement, why it needs checking, what source is needed and which direction to update, and is `requiresResearch: true`. A missing date is never called outdated.
* A draft title or description is labelled with its basis; where the page gives nothing to build from, no draft is offered.

## Plan report (`ImprovementPlanReport`)

`schemaVersion`, `engineVersion`, `mode` (`page` | `site`), `source` (audit ids, knowledge-base and scoring versions, audit time), `domain`, `userContext`, `overview` (page count, average scores, recommendation counts by priority and category, headline), `pages[]` (per page: `diagnosis` {summary, strengths, weaknesses, `inferredIntent` (always labelled an inference), `notAssessed`} and `overview`), `recommendations[]`, `roadmap[]` (quick_wins, high_impact, medium_term, longer_term), `ai` (requested, ran, provider, model, synthetic, prompt version, tokens, estimated cost, proposed, accepted, rejected with reasons), `research`, `notes`.

## Stored document (`seo_improvement_plans`)

`mode`, `status`, `auditId`, `siteAuditId`, `url`, `domain`, `knowledgeBaseVersion`, `engineVersion`, `promptVersion`, `aiProvider`, `aiModel`, `aiSynthetic`, `userContext`, `options`, `counts`, `report`, `actor`, `createdAt`, `updatedAt`. Indexes: `createdAt`, `{auditId, createdAt}`, `{siteAuditId, createdAt}`. The original audit and scraped data are never modified.

## Markdown report sections

A overview · B page diagnosis · C content plan · D visual plan · E metadata plan · F internal-linking plan · G technical plan (developer work) · H AIO plan · I prioritized list · J roadmap · K verification per recommendation, then notes.
