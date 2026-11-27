# RankPilot AI - project overview

RankPilot AI is a multi-agent SEO optimization platform. Specialized agents audit, research, improve and optimize pages and exchange work
through a versioned JSON contract (see `docs/future-agents.md`).

| Module | Agent | Status |
|---|---|---|
| 1 | Website Scraper & SEO Auditor | **Implemented** (this repo) |
| 2 | SEO Research Agent | **Implemented** - awaiting review (`docs/module-2-seo-research.md`) |
| 3 | Content Generation Agent | **Implemented** - awaiting review (`docs/module-3-content-generation.md`) |
| 4 | SEO Validation Agent | Not started - `module-4-validation-agent.md` |
| 5 | Page Optimization / Injection Agent | Not started - `module-5-optimization-agent.md` |

Process: build one module, get review/approval, then start the next. Do not begin Module 4 without explicit approval.
Non-negotiables: no frontend yet, no fake data, no secrets in code, no unnecessary LLM calls, no paid API required for core function.
