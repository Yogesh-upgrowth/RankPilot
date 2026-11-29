# Deployment and operations

What a permanent setup needs, in the order to do it. Open `/analyze` after deploying: the **System status** card checks
every item below on the live server and lists what is still missing.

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
* `CRON_SECRET`: authenticates Vercel Cron and the hand-offs between invocations.
* `PUBLIC_BASE_URL`: the public address, e.g. `https://rankpilot-inky.vercel.app`. On Vercel, a missing or localhost value falls back to Vercel's production address.

Every `/api/v1` route is protected except the OAuth callbacks, the "am I signed in" probe, and the cron/continuation
endpoints (which check `CRON_SECRET`). `/docs` and `/openapi.json` need access too. There is no CORS: no other website
can call the API from a browser, and cookie-authenticated writes from another site are refused.

**Search Console.** `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`; the redirect URI is `PUBLIC_BASE_URL` +
`/api/v1/gsc/callback` unless `GOOGLE_REDIRECT_URI` says otherwise, and it must be listed exactly in the Google Cloud OAuth
client. The sign-in state is stored in MongoDB (one-time, 10 minutes), so it works on any number of instances.

**GitHub App.** See `docs/github-app-setup.md`. Its callback URL list must include `PUBLIC_BASE_URL/api/v1/github/callback`.
For the loop's automatic merge, also grant read access to **Commit statuses** and **Checks**.

**AI (Groq).** `CONTENT_AI_PROVIDER=groq`, `GROQ_API_KEY` from **your own** Groq account (console.groq.com, API Keys), and
`GROQ_MODEL`. The status page checks the key and lists the models it can use (by reading the model list; no prompt is sent).
Store the key as a *Sensitive* variable in Vercel and never paste it into chats or tickets.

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

The other outbound connections are your own site (audits), Google Search Console (read-only scope), GitHub (the
repository you chose) and, only if you configure them, Firecrawl, DataForSEO and PageSpeed Insights.

## 4. Durable background work

Vercel can freeze or stop a function as soon as it answers, and stops it at `maxDuration` (300 s in `vercel.json`).
RankPilot is built for that:

* Background work is registered with Vercel's `waitUntil`, so the invocation stays alive until it finishes.
* Every job (audit, site audit, autopilot run, scan, loop cycle) holds a **lease** that its worker renews. A job whose
  lease expired has no live worker; any reader, the cron tick or a continuation can take it over, atomically, exactly once.
* Before a step that might not fit in the time left, an autopilot run **checkpoints** and asks a fresh invocation to
  carry on (`POST /api/v1/internal/continue`, authenticated with `CRON_SECRET`). Plans, drafts and re-audits already made
  are reused, never made twice.
* A stopped audit is re-run (at most 3 times, within an hour); a stopped autopilot run is continued (within 24 hours,
  at most 20 hand-offs); older ones are marked interrupted and can be resumed by hand.

## 5. Search Console token expiry (Google Cloud)

While the Google OAuth app is in **Testing**, Google ends the sign-in after 7 days, and the loop stops until someone
reconnects. To avoid that: Google Cloud console, APIs and Services, OAuth consent screen, **Publish app**. The scope is
read-only (`webmasters.readonly`).

## 6. Your site and the scanner

If your site's firewall or CDN blocks bot-style requests, allowlist `RankPilotBot` there, or rely on the verified-site
browser fallback (`CRAWL_BROWSER_UA_FALLBACK=verified`).

## 7. Before you rely on it

* MongoDB backups.
* The System status card shows no "Required" item.
* The Google OAuth app is published, and the GitHub App is installed on your website's repository.
* You merged the loop's first pull request yourself (it installs the hook), after previewing the pages.
