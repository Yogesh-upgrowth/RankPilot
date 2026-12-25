# Deployment and operations

What a permanent setup needs, in the order to do it. Open `/analyze` after deploying: the **System status** card checks
every item below on the live server and lists what is still missing. Its **Setup** list shows the one-time tasks by
letter (A to E, as in the pull request that added it), each checked by the server itself.

## 0. One command for the Vercel part: `npm run setup:vercel`

`scripts/ops/vercel-setup.ts` does the Vercel settings in one go. It shows its plan and changes nothing until you type
`yes` (`--dry-run` only shows the plan):

* re-saves every secret of the RankPilot project as **Sensitive** (write-only): the known secret names and anything
  Vercel itself flags as a readable secret, reading each value from Vercel and writing it back in memory;
* replaces `GROQ_API_KEY` with a new key from your own Groq account, if you paste one (hidden; it is checked with Groq
  first), and records the day in `GROQ_KEY_SET_AT`;
* creates the website project's **Protection Bypass for Automation** (or reuses one) and saves it as
  `SITE_PREVIEW_BYPASS_SECRET` (Sensitive);
* adds GitHub logins you type to `ADMIN_GITHUB_LOGINS`, so a new teammate can sign in (everyone already on it stays);
* if the project does not expose Vercel's system variables, saves its repository id and production branch for the
  heartbeat (`TICK_OIDC_REPOSITORY_ID`, `TICK_OIDC_BRANCH`);
* finds every other Vercel project that deploys this same repository, in every Vercel account and team the token can
  see, and offers to delete each one that has no custom domain (you type each name to confirm);
* offers to redeploy production so the new values take effect.

It needs a Vercel access token from an account in the team that owns the projects (vercel.com/account/tokens): set
`VERCEL_TOKEN`, or type it when asked (hidden). No value is printed, written to disk, or sent anywhere except Vercel and
Groq. Run it again at any time: it only does what is still missing.

## 1. Services

| Service | Used for | Notes |
|---|---|---|
| MongoDB 7 | Everything RankPilot stores | Required. Use a managed MongoDB (Atlas or similar) with backups. Restrict its network access as far as your host allows, and use a long random password. |
| Redis 7 | Queues of the older modules (research, content, validation, crawl) only | The audit, plan, draft, re-audit, hand-off, autopilot and loop modules do **not** need it. |
| Node 20+ | The app | Vercel (`api/index.ts`) or a long-running server (`npm run build && npm start`). |

## 2. Settings (see `.env.example`)

**Access control.** A deployed server refuses every request until access control is configured (fail closed).

* `ADMIN_GITHUB_LOGINS`: the GitHub accounts allowed to use the UI after "Sign in with GitHub". Anyone else is refused, and nothing about them is stored.
* `API_KEYS`: keys for scripts (`x-api-key` header). The UI does not need one.
* `SESSION_SECRET`: signs the sign-in cookie (HttpOnly, SameSite=Lax, Secure over https).
* `CRON_SECRET`: authenticates Vercel Cron and the hand-offs between invocations. The GitHub Actions heartbeat does not
  need it (section 5).
* `PUBLIC_BASE_URL`: the public address, e.g. `https://rankpilot-inky.vercel.app`. On Vercel, a missing or localhost value falls back to Vercel's production address.

Every `/api/v1` route is protected except the OAuth callbacks, the "am I signed in" probe, and the cron/continuation
endpoints (which check `CRON_SECRET`, or for the tick also a heartbeat token from this repository's own workflow). `/docs` and `/openapi.json` need access too. There is no CORS: no other website
can call the API from a browser, and cookie-authenticated writes from another site are refused.

**Search Console.** `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`; the redirect URI is `PUBLIC_BASE_URL` +
`/api/v1/gsc/callback` unless `GOOGLE_REDIRECT_URI` says otherwise, and it must be listed exactly in the Google Cloud OAuth
client. The sign-in state is stored in MongoDB (one-time, 10 minutes), so it works on any number of instances.

**GitHub App.** See `docs/github-app-setup.md`. Its callback URL list must include `PUBLIC_BASE_URL/api/v1/github/callback`.
For the loop's automatic merge, also grant read access to **Commit statuses**, **Checks** and **Deployments** (the
preview check), then accept the new permissions on the installation.

**Preview check.** If the website's Vercel previews are protected (Vercel's default), RankPilot needs the website
project's "Protection Bypass for Automation" secret in `SITE_PREVIEW_BYPASS_SECRET`, as a Sensitive variable.
`npm run setup:vercel` creates it and saves it (by hand: Vercel, the website project, Settings, Deployment Protection). It is sent only to https hosts on `SITE_PREVIEW_HOSTS` (default `vercel.app`).
Without it, automatic merges wait for a person whenever the preview refuses access.

**Your website's firewall.** If audits of your own site get the Vercel Security Checkpoint or 429s, add a firewall rule
on the website project (request header `x-rankpilot-token` equals a random secret: Bypass) and save the same secret in
`SITE_FETCH_TOKEN` (Sensitive), with the website's domain in `SITE_FETCH_HOSTS`. The token is sent only to those hosts
(subdomains included), over https, and never follows a redirect to another host. Steps: `docs/ops/handoff-access.md`.

**Discovery.** `INVENTORY_DAILY_INSPECTIONS` (default 1500, at most Google's 2000 per property per day),
`OPPORTUNITY_MAX_NEW_PAGES` (default 5 per weekly refresh), `HOMZ_FEED_BASE` (the website's public listings feed).

**AI (Groq).** `CONTENT_AI_PROVIDER=groq`, `GROQ_API_KEY` from **your own** Groq account (console.groq.com, API Keys), and
`GROQ_MODEL`. The status page checks the key and lists the models it can use (by reading the model list; no prompt is sent).
Save it with `npm run setup:vercel` (stored as *Sensitive*), never paste it into chats or tickets, and delete the old key
in Groq once the new one is live. The Setup list shows the key as done once it is accepted and was replaced that way.

## 3. Data egress policy

What can leave the server is decided in one place (`src/shared/security/egress.ts`):

* AI is called only when a run asks for it. `AI_EGRESS=off` stops every AI call.
* Every prompt has credentials and tokens, e-mail addresses, phone numbers and Search Console figures removed first.
* Your source code is never sent to the AI provider unless `AI_CODE_EDITS=true`. Titles, descriptions and added text are
  applied without AI through the overrides file.
* Each AI call is recorded in `ai_egress_log` with metadata only (task, provider, model, size, what was removed), never the
  prompt or the answer. The status page shows the last 7 days.
* Logs keep only method, path and status: no headers, cookies, query strings (OAuth codes) or keys.
* API responses are `Cache-Control: no-store`.

* Text RankPilot proposes that states a price, a listing count, a RERA number or status, a distance, a return or a possession date is
  never published until a person approves it (`docs/content-quality.md`).

The other outbound connections are your own site (audits; its public listings feed for new-page supply, read only; its
preview deployments before an automatic merge), Google Search Console (read-only scope), GitHub (the repository you
chose) and, only if you configure them, Firecrawl, DataForSEO and PageSpeed Insights.

## 4. Durable background work

Vercel can freeze or stop a function as soon as it answers, and stops it at `maxDuration` (300 s in `vercel.json`).
RankPilot is built for that:

* Background work is registered with Vercel's `waitUntil`, so the invocation stays alive until it finishes.
* Every job (audit, site audit, autopilot run, scan, loop cycle) holds a **lease** that its worker renews. A job whose
  lease expired has no live worker; any reader, the cron tick or a continuation can take it over, atomically, exactly once.
* Before a step that might not fit in the time left, an autopilot run **checkpoints** and asks a fresh invocation to
  carry on (`POST /api/v1/internal/continue`, authenticated with `CRON_SECRET`). Plans, drafts and re-audits already made
  are reused, never made twice. Drafting and re-auditing can stop anywhere: finished AI answers and pages are kept.
* Vercel refuses a function that calls itself too often in a row (508, loop detected). The run then waits for the next
  cron tick, at most 5 minutes, and carries on from there.
* The free AI services allow a few requests a minute for all keys of one account together. Two runs draft at a time and the
  others wait for their turn; a request waits for the limit as long as its invocation lasts, then hands over.
* A stopped audit is re-run (at most 3 times, within an hour); a stopped autopilot run is continued (within 24 hours,
  at most 40 hand-offs); older ones are marked interrupted and can be resumed by hand.

## 5. Scheduled work: the job queue, the heartbeat and the always-on worker

Scheduled and long work runs through a durable job queue in MongoDB (`src/shared/jobs/queue.ts`): idempotent per key,
claimed with a lease, retried with backoff, rescheduled when not ready, and kept 30 days for the status page. Redis is not
needed. Every tick adds the jobs that are due (`src/modules/system/services/schedules.ts`) and runs queued jobs until its
time budget is spent. Something has to call the tick:

| Option | How often | Set up |
|---|---|---|
| Vercel Cron (`vercel.json`) | every 5 minutes (needs the Pro plan; on the Hobby plan a deployment with this schedule fails, so change it back to once a day there: `17 3 * * *`) | nothing: `CRON_SECRET` is enough |
| **GitHub Actions heartbeat** (`.github/workflows/heartbeat.yml`) | every 15 minutes on paper; GitHub often runs it only a few times a day | nothing: it starts once the workflow is on the default branch. No secret is stored: see below. Only the HTTP status is logged. |
| **Always-on worker** (`npm run worker`, `node dist/worker.js` in the Docker image) | every minute (`WORKER_TICK_SECONDS`) | any host that keeps a process alive: Render (`render.yaml`, a background worker), Railway or Fly.io (the `Dockerfile` with the command `node dist/worker.js`), a VM. Same `MONGODB_URI` and secrets as the web app; it opens no port. |
| Long-running server (`npm start`) | every minute | instead of Vercel |

All of them can run at once: every action claims its work atomically, so nothing runs twice.

**How the heartbeat proves who it is.** Each run asks GitHub for a short-lived OpenID Connect token
(`permissions: id-token: write`) and sends it to the tick. RankPilot checks it against GitHub's published keys
(`src/shared/security/githubOidc.ts`) and accepts it only when it is signed by GitHub Actions for the audience
`rankpilot`, unexpired, from this deployment's own repository (by its numeric id, which a look-alike repository cannot
claim), on the production branch, from `heartbeat.yml` itself, started by its schedule or by hand. On Vercel the
repository and branch come from Vercel's system variables (`VERCEL_GIT_REPO_ID`, ...), so nothing is configured;
elsewhere set `TICK_OIDC_REPOSITORY` (owner/name) or `TICK_OIDC_REPOSITORY_ID`. The token can only run the tick, which is
idempotent and returns counts. To use a stored secret instead, set the repository secret `RANKPILOT_CRON_SECRET` (the
same value as `CRON_SECRET`); `RANKPILOT_URL` (a repository variable) points it at another deployment.

GitHub turns off scheduled workflows in a public repository after 60 days without activity. The workflow's
`keepalive` job re-enables it through the API once a day (`actions: write`, nothing else), so it stays on. If it ever
stops anyway, the Setup list says so after two hours.

## 6. Search Console token expiry (Google Cloud)

While the Google OAuth app is in **Testing**, Google ends the sign-in after 7 days, and the loop stops until someone
reconnects. To avoid that: Google Cloud console, APIs and Services, OAuth consent screen, **Publish app**. The scope is
read-only (`webmasters.readonly`).

## 7. Your site and the scanner

If your site's firewall or CDN blocks bot-style requests, allowlist `RankPilotBot` there, or rely on the verified-site
browser fallback (`CRAWL_BROWSER_UA_FALLBACK=verified`).

## 8. Before you rely on it

* MongoDB backups.
* The System status card shows no "Required" item, and its Setup list is complete.
* The Google OAuth app is published, and the GitHub App is installed on your website's repository.
* You merged the loop's first pull request yourself (it installs the hook), after previewing the pages.
* For new pages: you merged the first hubs pull request yourself (it installs the hub hook), after opening each hub on
  the preview.
* The cron, the heartbeat or the worker runs every few minutes: merged changes are checked on the live site and results are read from there.
