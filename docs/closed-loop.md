# The closed SEO loop

RankPilot can improve a site on a schedule without anyone pressing buttons, while keeping every change reversible and
every risky step with a person. One **loop** belongs to one Search Console property; each turn of it is a **cycle**.

Configure it in the UI (`/analyze`, card "Closed loop") or with `PUT /api/v1/loops`.

## What one cycle does

| Stage | What happens | Waits for |
|---|---|---|
| Autopilot | Search Console sync, the weakest pages ranked, audited, planned, drafted, accepted and re-audited (`src/modules/autopilot`). Pages whose last change is still being measured are left out, so each change is judged on its own. | the run to finish (a few minutes) |
| Change pack | A hand-off pack is made from the re-audit. | nothing |
| Pull request | **Only title and meta description changes** go into one pull request on the chosen repository, through the overrides data file (no AI, no code edits). One pull request per cycle; a retried step finds and adopts its own pull request instead of opening a second. | nothing |
| Merge | Followed until it is merged or closed. With auto-merge on, RankPilot merges it itself, but only under the rules below. Otherwise a person merges it. | the build checks, or a person |
| Impact tracking | The applied changes are marked published in the change pack, and tracking starts from the real merge date (28-day baseline before it). | 28 days plus 3 days of Search Console lag |
| Measure | Clicks, impressions, CTR and position compared per page: improved, no clear change, worse, too little data. | nothing |
| Revert | Pages measured **worse** get their override restored exactly as it was before the cycle, in one pull request, which goes through the same merge rules. An entry changed by someone since is left alone and reported. | the merge |

At most one cycle at a time has an open pull request (two would conflict in the overrides file); a cycle due while one
is still waiting is postponed by a day, with the reason on the loop.

## When RankPilot merges by itself

Auto-merge is off unless switched on per loop. Even then a pull request is merged only when **all** of these hold
(`src/modules/seo-loop/engine/policy.ts`, unit-tested rule by rule):

1. It changes nothing but RankPilot's overrides data file. The **first** pull request, which installs the small hook in
   the page code, always waits for a person; after that, pull requests only change the data file.
2. Every change in it is a title or a meta description.
3. Nobody pushed to it after RankPilot (its head is still RankPilot's own commit; GitHub refuses the merge otherwise).
4. A check whose name contains `vercel` (the preview build) passed, no check failed and none is still running.
   If no such check appears within 15 minutes, it is left for a person.
5. GitHub says it can be merged (no conflict, no branch rule against it).

For rule 4 the GitHub App needs read access to **Commit statuses** and **Checks**. Without it, the status page says so
and pull requests wait for a person.

## How it keeps running on Vercel

* A **daily Vercel Cron** job calls `GET /api/v1/cron/tick` with `Authorization: Bearer $CRON_SECRET`. The tick starts
  due cycles, advances waiting ones and recovers stopped work. It works on every Vercel plan; a long-running server
  (`npm start`) runs the same tick every minute by itself.
* A cycle carries on **immediately** when its autopilot run finishes, and while it waits for a build it re-checks for
  about half an hour across fresh invocations, so the daily tick is only a backstop.
* Long work survives the serverless time limit: see "Durable background work" in `docs/deployment.md`.

## What stays with a person

* The first pull request (it changes page code), and any pull request that is not data-only.
* Content changes (new sections, headings, links, tables), developer tasks and visual specifications: they are in the
  change pack, never in an automatic pull request.
* Anything with figures that need confirming (prices, distances, pin codes): never auto-accepted.
* A pull request a check failed on.

## API

| Route | Purpose |
|---|---|
| `GET /api/v1/loops` | loops with their latest cycles |
| `PUT /api/v1/loops` | create or update the loop of a property (`siteUrl`, `github`, `autoMerge`, `autoRevert`, `cadenceDays`, `autopilot`) |
| `POST /api/v1/loops/:id/run` | start a cycle now (409 while another cycle is before its merge) |
| `GET /api/v1/loops/cycles/:cycleId` | one cycle |
| `POST /api/v1/loops/cycles/:cycleId/advance` | look at a cycle now (e.g. right after merging its pull request by hand) |
| `POST /api/v1/loops/cycles/:cycleId/cancel` | stop following a cycle; anything on GitHub is left as it is |

Measurement is an observation, not proof of cause: seasonality, other changes and Google updates move these numbers
too. RankPilot never claims a change caused a difference.
