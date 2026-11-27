# Module 2 - SEO Research Agent (IMPLEMENTED, awaiting review: see docs/module-2-seo-research.md)

Purpose: given a page (or project) from Module 1, determine target topic/keywords, search intent, SERP competitors and content gaps.
Inputs: `ExtractedPage`, `SeoAuditResult` (contract v1.x). Outputs (proposed): `ResearchBrief { targetKeywords[], intent, competitors[], gaps[], sources[] }`.
Constraints: search/keyword APIs are paid and optional - define a provider interface first (like `OffPageProvider`); log costs; never fabricate metrics.
Fills the reserved `semantic-relevance` and off-page slots. Do not build until Module 1 is approved.
