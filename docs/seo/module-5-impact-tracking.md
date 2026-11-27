# Module 5: impact tracking

The audit score cannot show whether a published change helped. Impact tracking compares real Search Console numbers (clicks, impressions, CTR, position) for the pages whose changes you marked as `published` in the hand-off pack.

## Flow
1. Mark changes as published (`PATCH /api/v1/handoff/:id/changes/:changeId`, `{decision:'published'}`).
2. `POST /api/v1/impact` `{handoffId, siteUrl, publishedAt?, windowDays?}` stores the BASELINE: the `windowDays` days before `publishedAt` (default window 28, allowed 7..28). `measureAfter` = publishedAt + windowDays + 3 days (Search Console lag).
3. `POST /api/v1/impact/:id/measure` (409 `TOO_EARLY` before that date) fetches the AFTER window (`windowDays` days starting at `publishedAt`) and computes per page the change in clicks, impressions, CTR (percentage points) and position (negative = better).
4. `GET /api/v1/impact/:id`, `GET /api/v1/impact`, `GET /api/v1/impact/:id/report?format=json|markdown`.

## Verdicts
- improved: CTR up by 0.5 points or more and clicks not down.
- worse: clicks down by more than 20% and impressions not down by the same share.
- too little data: fewer than 30 impressions in either window (checked first).
- no clear change: everything else.

## Caveats
This is observation, not proof of cause. Seasonality, other site changes, Google updates and normal ranking movement all shift these numbers. RankPilot never claims a change caused a difference. Search Console data is rounded and about 2 to 3 days old. The tool only reads (read-only scope) and does not modify the hand-off, plan or draft.
