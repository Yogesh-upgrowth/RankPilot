# Module 4 - SEO Validator Agent (IMPLEMENTED, awaiting review)

Purpose: evaluate Module 3 content before Module 5. Read-only: it never rewrites, approves or publishes content.
Code: `src/modules/seo-validator/` - routes `/api/v1/validation` - docs `docs/module-4-seo-validator.md`.

Inputs: the exact stored content version (Module 3), its brief/outline/brand voice (Module 3), research keyword + page mapping
(Module 2), crawl inventory / improved page / audit / first-party text (Module 1).
Outputs: `SeoValidation` report per content version (score 0-100, 8 weighted categories, coverage, issues with severity /
evidence / recommendation, intent evaluation, brief compliance, claim verdicts, optional AI review) and the versioned
`ValidationResultContract` 1.0 for Module 5 (`GET /api/v1/validation/:id/contract`).

Rules of the module: rule-based by default (no AI call, no cost); AI review optional, never replaces rules, never critical,
always human-reviewed; skipped checks are never scored as zero; a critical issue blocks `readyForNextStage`;
`humanApprovalRequired` is always true; reports are pinned to a content version and go `stale` when content changes.
Module 5 is NOT started.
