# Module 3: Page Draft Generator (specification and prompt)

Step 5 of the main workflow (see the project memory "main workflow"): **approved recommendations from Module 2 become draft page changes, each traceable to the recommendation, the page text and the rule that caused it. Module 4 then re-audits the drafts independently.**

> **Naming.** The repository's older "Module 3" (`content-generation`) writes new articles from research projects. This module is different: it improves **existing pages** from **approved audit-based recommendations**. It lives in `src/modules/page-draft-generator`, API `/api/v1/page-drafts`. It reuses the older module's LLM provider layer (now including Groq).

## The prompt (what this module must do)

You are building Module 3 of RankPilot. Input: an Agent 2 improvement plan whose recommendations a human has **approved**. Output: a **draft** for each page, expressed as a list of small, reviewable changes, plus a preview of the page with the changes applied.

Rules, in priority order:

1. **Only approved work.** Draft only recommendations with status `approved`. Never draft pending or rejected ones. Never change a recommendation's status (`implemented` and `verified` belong to the future publishing step).
2. **Traceable.** Every change carries the recommendation id, the page URL, the exact existing text it replaces (`before`, verbatim from the stored page) or where it is inserted, the proposed text (`after`), the basis for it (a quote from the page, or the page's own title/headings/opening text) and its origin (`deterministic` or `ai`).
3. **Nothing invented.** A draft may use only facts that are on the page, in the recommendation, or in the business context the user supplied. No new prices, statistics, dates, studies, awards, testimonials, names or URLs. Where a fact is missing the draft says so with an explicit placeholder such as `[ADD: current price]` and lists it under `placeholders`; it never guesses.
4. **Small changes, not rewrites.** A change replaces one title, description or heading, inserts one section, or inserts one link. The module does not rewrite whole pages and does not rephrase text nobody asked it to change.
5. **Honest about what it cannot do.** If a recommendation cannot be drafted safely (it needs a verified current fact, an image only a person can create or look at, or a template change by a developer), the result says so with the reason instead of producing filler. Developer work becomes a ticket, not content.
6. **Controlled AI.** Rules-based drafting comes first (titles, descriptions and links from the plan's own proposals). A language model is used only when the request sets `useAi`, only for changes that need writing (a new section, a better heading, a table), through the existing provider layer (Groq, OpenAI, Anthropic or mock), with schema-validated output. Mock output is never used as a draft. Output is checked: no URLs, no numbers or statistics that are not already in the page or recommendation, the quote it relies on must be verbatim on the page, the heading it targets must exist, length limits apply. A failed or rejected AI change never breaks the deterministic drafts. AI changes are labelled "AI draft, review before use".
7. **Human control.** Each change is `proposed`; a person marks it `accepted` or `rejected`. Nothing is published and no website is touched.
8. **Not a scraper, not an auditor.** It reads stored Agent 1 reports and Agent 2 plans. It does not fetch pages, re-run rules or recompute scores.

## How it works

```
Agent 2 plan (approved recommendations)  +  Agent 1 stored report of each page   ← read only
        │
        ├─ deterministic drafting   metadata proposals, internal links, visual specs, developer tickets
        ├─ optional AI drafting     new sections, better headings, tables (per page, bounded, validated)
        ├─ quality gate             verbatim quotes, no URLs, no unsupported numbers, length limits
        └─ preview assembly         the page's sections with each change marked in place
        ▼
seo_page_drafts (MongoDB) → API / Markdown / UI → Module 4 re-audits the result
```

## Change types

| Type | Comes from | Drafted by |
|---|---|---|
| `replace_title`, `replace_meta_description`, `replace_h1` | metadata recommendations | the plan's own proposal (rules); AI only when the plan had no proposal |
| `rename_heading` | generic or unclear heading | AI |
| `insert_section` | missing explanation, content gap | AI, from the page's own text |
| `insert_link` | internal linking | rules: the plan names the sentence, anchor and audited target |
| `add_visual_spec` | image, diagram, screenshot, alt text for a new visual | rules: caption and alt text from the plan (a person must create the visual) |
| `add_table` | prose comparison | AI, only from values already in the text |
| `developer_task` | technical SEO, templates | rules: a ticket with the problem, fix and how to verify |

Not drafted, with the reason shown: outdated-information items (a verified source is needed), alt text for existing images (the module cannot see the image), site-wide items that need a decision per page.

## API

`POST /api/v1/page-drafts` (`planId`, optional `recommendationIds`, `useAi`), `GET /api/v1/page-drafts/:id`, `GET /api/v1/page-drafts?planId=`, `GET /api/v1/page-drafts/:id/report?format=markdown`, `PATCH /api/v1/page-drafts/:id/changes/:changeId` (`accepted` | `rejected` | `proposed`).

## Interface for Module 4

Each page draft carries the changes and a `preview` (Markdown). Module 4 re-audits the drafts independently and compares with the original audit; this module never claims an improvement itself.

## Definition of done

Approved recommendations only; every change traceable; no invented facts (tests with a hostile fake model); AI off by default; failure of AI leaves deterministic drafts intact; honest "not drafted" reasons; persistence with history; API, UI and docs; tests pass; actual results documented, including that a real model has or has not been run.

## Quality rules added in prompt version page-draft-1.1

A real model run showed filler, gap descriptions and praise. The AI validator now also refuses (each goes to `rejected[]` with a plain-language reason):

- **Text about what the page lacks**: "no X is provided/listed/found", "not available", "coming soon", "currently no". An empty state or "No projects found" message may be a rendering problem, not a content gap.
- **Promises or offers** of a service, contact, callback, brochure, advisor or visit that the page does not itself mention ("contact us", "an advisor can send it").
- **Promotional or subjective words** not on the page (premium, luxury, best, top, leading, ideal, perfect, unmatched, world-class, exclusive, and similar). A word the page itself uses is allowed.
- **Unsupported sections**: more than half of a section's sentences share no significant words with the page text or the recommendation (a deterministic word-overlap check, stem of 5 letters; deliberately conservative).
- Existing rules still apply: basis verbatim on the page, no URL, no unsupported claim, and every number must appear on the page, in the recommendation or in `businessContext` (numbers the owner supplied are allowed).

If a request supplied `businessContext`, the report's `ai.businessContextSupplied` is true and the Markdown report says so; the content is never echoed.

## Tables from the page's own facts

For a `table_addition` recommendation the rules-based path looks in the affected section (then the whole page) for at least three named items that each carry the same kind of figure (a price such as "Rs 1.2 Cr", a size, a BHK count, a percentage). If found it emits an `add_table` change: a two-column Markdown table whose cells are copied verbatim from the page, with the basis quoting the first rows. When it is not clear (fewer than three rows, mixed or unlabelled figures), it falls back to the `add_visual_spec` for a person to build. Nothing is computed, converted or completed.

## Known limits

- The table finder only understands one figure per item and the kinds above; multi-column data, tables written in prose with several figures per sentence, and currencies it does not know fall back to the specification.
- Item names are taken as the capitalised words just before the figure; unusual naming may produce no table (by design).
- The support check is a word-overlap heuristic, not a fact check: a sentence that reuses page words can still be vague or wrong in meaning, so every AI draft still needs a human review. The promotional and lack-of-content lists are English only and not exhaustive.
- Section text comes from the stored main text (truncated at the audit's limit), so facts beyond it are not seen.
- No live model run of prompt 1.1 has been made; it is tested only with fake providers.

## Rewrite change (`rewrite_text`), added 2026-11-20

For recommendations raised from the keyword-stuffing rule (SPM-001) or the readability rule (AIO-004), the drafter rewrites existing sentences instead of adding a section. The module picks the sentences (the ones repeating the term most, or the hardest to read), the model rewrites only those, and each rewrite is checked against the original: every number identical, no new names or web addresses, no promotional or service words, the repeated term at least halved (or reading ease up by at least 8 points and sentences of 24 words or fewer on average). The original sentence is kept as `before`, so the re-audit can replace it in place (only when the sentence sits in one piece of text on the page; a sentence split by a link is reported as "not applied").

Limits: at most 3 sentences per recommendation and 4 recommendations per run (Groq's token-per-minute limit is tight); one real run rewrote a sentence from reading ease 5 to 30, but a page-level rule that covers about 1,700 words did not move. Rewriting dozens of sentences would be needed to pass such a rule. Text glued to a heading in the stored page text is skipped.
