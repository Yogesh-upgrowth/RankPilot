# RankPilot system overview

RankPilot improves a website's search performance on its own, in a closed loop, while every change stays reversible
and every risky step stays with a person. This page is the map; each part has its own document.

```
                    ┌──────────────── Search Console (read-only) ────────────────┐
                    │ pages, queries, URL Inspection                             │
                    ▼                                                            ▼
  ┌─────────────── Phase 1: the closed loop ────────────────┐   ┌──── Phase 2: look past what GSC shows ────┐
  │ autopilot: weakest pages → audit → plan → draft →        │   │ URL inventory (daily, quota-capped):       │
  │   re-audit → change pack                                 │   │   every sitemap/GSC URL → bucket A/B/C/D   │
  │ approvals: price / RERA / distance text waits for a      │   │   by template, with history                │
  │   person (inbox)                                         │   │ query-term check: searchers' words missing │
  │ publish: titles + descriptions → one PR (overrides data) │   │   from title/H1, weighed by site specificity│
  │ merge: data-only + build passed + preview shows change   │   └───────────────┬────────────────────────────┘
  │   + approvals → RankPilot merges; else a person          │                   │
  │ track → measure after 28 days → revert pages worse       │                   ▼
  └──────────────────────────────────────────────────────────┘   ┌──── Phase 3: new pages ───────────────────┐
                    ▲                                            │ demand (queries → facets) × supply (site's │
                    │ quality scores of the pages it audits      │ listings feed) × coverage (page shapes)    │
  ┌──────────── content intelligence ────────────────┐           │ → hub specs under the doorway rules        │
  │ page quality model (7 dimensions), claims,       │──────────▶│ → one PR of data (hubs.json); a person     │
  │ grounding, query-term report                     │           │   merges                                   │
  └───────────────────────────────────────────────────┘           └────────────────────────────────────────────┘
                                   ▼
                    opportunity backlog (one ranked list per property)
```

## Modules

| Module | What it owns |
|---|---|
| `seo-auditor`, `seo-improvement-strategist`, `page-draft-generator`, `draft-reauditor`, `handoff`, `impact-tracker`, `autopilot` | Agents 1 to 6: audit, plan, draft, re-audit, change pack, impact. |
| `competitor-benchmark` | Who ranks for each audited page's keyword (free search chain or DataForSEO) plus pasted URLs: reads and compares them before Agent 2 plans. See `docs/competitor-benchmark.md`. |
| `seo-loop` | The closed loop: cycles, the merge policy (`engine/policy.ts`), approved cycles, preview checks, reverts. |
| `approvals` | The inbox for text that states a price, a listing count, a RERA number or status, a distance, a return or a possession date. |
| `content-intel` | Claims (`engine/claims.ts`), number parsing, grounding, originality, the page quality model, quality scores. |
| `url-inventory` | One-off inventory runs and the continuous per-URL inventory (`services/siteInventoryService.ts`). |
| `site-model` | The facet vocabulary, the query parser, and site adapters (HomzRealtor: page shapes, supply, hub naming). |
| `opportunities` | The backlog: new pages (demand × supply × coverage), inventory work items, weak-quality templates, briefs. |
| `github` | Pull requests: overrides (titles, descriptions), hubs (new pages), preview verification, merge, revert. |
| `system` | Status page, the tick, schedules. |
| `shared/jobs` | The durable job queue in MongoDB (`queue.ts`). |
| `shared/runtime` | Leases, continuations, deadlines: long work that survives serverless limits. |
| `shared/security` | Access control, the AI egress policy (scrubbing, ledger), signed sessions. |
| `shared/text` | Query-text normalization (synonyms, numbered nouns, stemming), shared by every engine that reads queries. |

## Principles

1. **Evidence, not invention.** Every recommendation, proposal and score names what it rests on (an audit rule, a quote
   from the page, Search Console numbers, a listing count). Engines that cannot support a claim emit nothing.
2. **Deterministic first.** Engines are pure functions with unit tests; AI is optional, only ever sees page text
   (scrubbed of credentials, contacts and Search Console figures), and never source code unless `AI_CODE_EDITS=true`.
3. **Automation only where it is safe.** RankPilot merges by itself only a data-only pull request of titles and
   descriptions, after the build passed, the preview shows the change, and a person approved any sensitive claim.
   Content changes, new pages, code, and anything a check failed on wait for a person.
4. **Reversible.** Overrides and hubs are data files: deleting an entry undoes it. A page measured worse is reverted.
5. **The site stays in charge.** For a data-driven site, RankPilot writes data the site's own templates render, under the
   site's own rules (index gates, inventory floors, content standard). It never types a figure the site computes.
6. **Durable on any host.** Leases, continuations and the job queue make every long task survive a frozen or restarted
   function; the same tick runs from Vercel Cron, the GitHub Actions heartbeat, the worker or a long-running server.
7. **Nothing leaves without a reason.** See "Data egress policy" in `docs/deployment.md`; the status page lists every
   outbound connection and whether it is on.

## Where to read next

- `docs/closed-loop.md`: the cycle, the merge rules, approvals, the preview check.
- `docs/new-pages.md`: how new listing pages are found, written and published.
- `docs/content-quality.md`: the page quality model and the claims rules.
- `docs/deployment.md`: settings, the job queue, the heartbeat and the always-on worker.
