# Module 5: Handoff (workflow step 7)

## Purpose
Turns a completed re-audit (Module 4) into a ready-to-use change pack and records the user's own decisions. The user sees what was verified, copies the changes into their CMS, and decides what to publish.

## What it does
- Collects, per page, the changes that were accepted and applied in the re-audit, each with before/after text, placement, the re-audit verdict, plain-words CMS instructions and a ready HTML snippet (escaped; Markdown subset converted with the Module 4 converter).
- Verdicts: `verified` (improved / partly_improved), `unverified` (no_change / not_measurable, with the reason), `worse` (flagged `doNotPublish`).
- Lists developer tasks and visual specs as a separate "needs a person" checklist, and carries over the re-audit's "still needs work" list.
- Records `ready` / `published` / `skipped` per change. When every change of a recommendation is `published`, that recommendation entry in the handoff gets `userMarkedPublished: true`.

## What it does not do
- It never publishes, has no access to a CMS, and never edits the site.
- It never modifies plans, drafts, re-audits or recommendation statuses, and never sets implemented/verified anywhere else. Decisions live only in the handoff document (collection `seo_handoffs`).
- No AI or network calls.

## API (all protected by API key and rate limit)
- `POST /api/v1/handoff` body `{reauditId, onlyVerified?: boolean=false}` -> 201 `{id, reauditId, draftId, planId, url, onlyVerified, engineVersion, counts, createdAt, updatedAt, report, links}`. 404 unknown re-audit, 400 bad body, 409 no completed page.
- `GET /api/v1/handoff/:id` -> same shape without `links`.
- `GET /api/v1/handoff/:id/report?format=json|markdown|html` (json default; html is one self-contained printable page).
- `GET /api/v1/handoff?reauditId&page&limit` -> `{items: [{id, reauditId, url, onlyVerified, counts, createdAt, updatedAt}], page, limit, total}`.
- `PATCH /api/v1/handoff/:id/changes/:changeId` body `{decision: 'ready'|'published'|'skipped', note?: string<=500}` -> updated handoff. Works for changes and needs-a-person items. 404 unknown change.

## Limits
- Only pages with a completed re-audit are included; failed pages are skipped.
- Pack content is built from the stored re-audit plus the draft's current change text; it is a snapshot at creation time.
- Verified means the audit rules improved on a constructed copy of the page, not a ranking or traffic guarantee.
