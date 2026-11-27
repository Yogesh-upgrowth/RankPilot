# Module 3 - Content Generation Agent (IMPLEMENTED, awaiting review - see docs/module-3-content-generation.md)

> The text below is the original stub. The implemented design supersedes it: strategy, briefs, outlines, drafts, refresh plans, brand voice, versions and approval, with a mock/OpenAI/Anthropic provider abstraction.

Purpose: draft title/meta/headings/body improvements from the audit `recommendations` and Module 2's `ResearchBrief`.
Inputs: `ExtractedPage.content`, `SeoAuditResult.recommendations`, `ResearchBrief`. Outputs (proposed): `ContentProposal { target, original, proposed, rationale, checkIds[] }`.
Constraints: proposals only - never published; LLM usage optional, budgeted and logged; keep original text for diffing.
