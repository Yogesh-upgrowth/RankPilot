# The closed SEO loop

RankPilot can improve a site on a schedule without anyone pressing buttons, while keeping every change reversible and
every risky step with a person. One **loop** belongs to one Search Console property; each turn of it is a **cycle**.

Configure it in the UI (`/analyze`, card "Closed loop") or with `PUT /api/v1/loops`.

## What one cycle does

| Stage | What happens | Waits for |
|---|---|---|
| Autopilot | Search Console sync, the pages the [study](expert.md) puts first (the weakest pages until there is one), audited, planned, drafted, accepted and re-audited (`src/modules/autopilot`). Pages whose last change is still being measured are left out, so each change is judged on its own. | the run to finish (a few minutes) |
| Change pack | A hand-off pack is made from the re-audit, and the pages audited get a quality score. Any title or description that states a price, a listing count, a RERA number or status, a distance, a return or a possession date is **held for approval** (see below). | nothing |
| Pull request | **Only title and meta description changes** go into one pull request on the chosen repository, through the overrides data file (no AI, no code edits), except the held ones. One pull request per cycle; a retried step finds and adopts its own pull request instead of opening a second. | nothing |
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
4. No change states a price, a listing count, a RERA number or status, a distance, a return or a possession date, unless a person
   approved those exact words (the approval is pinned to a hash of the text).
5. A check whose name contains `vercel` (the preview build) passed, no check failed and none is still running.
   If no such check appears within 15 minutes, it is left for a person.
6. GitHub says it can be merged (no conflict, no branch rule against it).
7. **The preview shows the change.** RankPilot finds the preview deployment of that exact commit (GitHub's deployment
   records) and opens every changed page on it: each must answer 200 and show the expected title and description
   (with the site's title template, e.g. "%s | HomzRealtor", taken into account). Can be switched off per loop.

For rule 5 the GitHub App needs read access to **Commit statuses** and **Checks**; for rule 7, **Deployments**. Without
them, the status page says so and pull requests wait for a person. If the website's Vercel previews are protected (the
default), set `SITE_PREVIEW_BYPASS_SECRET` to that project's "Protection Bypass for Automation" secret; it is sent only
to https preview hosts on the allowed list (`SITE_PREVIEW_HOSTS`, default `vercel.app`).

## Approvals: prices, RERA numbers, distances

A title or description RankPilot proposes (AI or rules) that states a price, a listing count, a RERA number or any RERA status, a
distance or travel time, an investment return or a possession date is never published by the loop until a person
approves it, even when the page states the same figure:

* The cycle publishes the other changes and the held ones wait in the **Approvals** card (`GET /api/v1/approvals`),
  with each claim marked and where the page states it (or that nothing does, or that the page's "approx."/"from" was
  dropped). See `docs/content-quality.md`.
* Approving needs an explicit "I checked every marked figure against a current source" (`confirmChecked: true`).
* Approved changes are published in their own **approved cycle**: one pull request (approvals given within three minutes
  of each other share it), the same merge rules, impact tracking and revert. A rejected change is marked skipped in its
  change pack. Approvals not decided in 21 days expire; the next cycle proposes against the current page.
* Pages with an open approval are left out of the next cycles, so two proposals never compete for one title.

## How it keeps running on Vercel

* **Vercel Cron** calls `GET /api/v1/cron/tick` every 15 minutes with `Authorization: Bearer $CRON_SECRET`. The tick starts
  due cycles, advances waiting ones, recovers stopped work, adds the scheduled jobs that are due and runs the job queue
  (`src/shared/jobs/queue.ts`). Every 15 minutes needs Vercel's Pro plan (once a day works on every plan); a long-running server (`npm start`) or the always-on worker
  (`npm run worker`) runs the same tick every minute, and the GitHub Actions heartbeat every 15 minutes
  (`.github/workflows/heartbeat.yml`; it needs no secret, see `docs/deployment.md`, section 5).
* A cycle carries on **immediately** when its autopilot run finishes, and while it waits for a build it re-checks for
  about half an hour across fresh invocations, so the tick is only a backstop.
* Long work survives the serverless time limit: see "Durable background work" in `docs/deployment.md`.

## What stays with a person

* The first pull request (it changes page code), and any pull request that is not data-only.
* Content changes (new sections, headings, links, tables), developer tasks and visual specifications: they are in the
  change pack, never in an automatic pull request.
* Anything with figures that need confirming (prices, distances, pin codes): never auto-accepted, and a title or
  description with a price, a listing count, a RERA number or status, a distance, a return or a possession date is never published
  until a person approves it.
* New pages (`docs/new-pages.md`): always merged by a person.
* A pull request a check failed on.

## API

| Route | Purpose |
|---|---|
| `GET /api/v1/loops` | loops with their latest cycles |
| `PUT /api/v1/loops` | create or update the loop of a property (`siteUrl`, `github`, `autoMerge`, `autoRevert`, `cadenceDays`, `autopilot`, `previewCheck`, `discovery`) |
| `POST /api/v1/loops/:id/run` | start a cycle now (409 while another cycle is before its merge) |
| `GET /api/v1/loops/cycles/:cycleId` | one cycle |
| `POST /api/v1/loops/cycles/:cycleId/advance` | look at a cycle now (e.g. right after merging its pull request by hand) |
| `POST /api/v1/loops/cycles/:cycleId/cancel` | stop following a cycle; anything on GitHub is left as it is |
| `GET /api/v1/approvals` | changes waiting for a person (`status=pending|approved|rejected|expired|all`) |
| `POST /api/v1/approvals/:id/decision` | `{ decision: "approved" \| "rejected", confirmChecked: true, note }` |

## Discovery

With `discovery` on (the default), each loop also keeps, on a schedule through the job queue:

* the **URL inventory** (daily): every sitemap and Search Console URL, inspected with URL Inspection inside
  `INVENTORY_DAILY_INSPECTIONS` (default 1,500 of Google's 2,000 per day), bucketed A/B/C/D by URL template, with each
  URL's history (`GET /api/v1/url-inventory/site?siteUrl=`, `.../site/pages`, `POST .../site/refresh`);
* the **opportunity backlog** (weekly): new pages, technical, indexing and no-impression work items by template, and
  weak-quality templates (`docs/new-pages.md`).

Measurement is an observation, not proof of cause: seasonality, other changes and Google updates move these numbers
too. RankPilot never claims a change caused a difference.
