# Deployment and operations (MVP)

What a permanent setup needs, in the order to do it. Nothing here is automatic: each item is a decision or a setting on your side.

## 1. Services

| Service | Used for | Notes |
|---|---|---|
| MongoDB 7 | Audits, plans, drafts, re-audits, hand-off packs, autopilot runs, Search Console token and snapshots | Required. `docker compose up -d mongo` starts one with a persistent volume (`docker-compose.yml`). Use a managed MongoDB (Atlas or similar) with backups for anything you care about. |
| Redis 7 | Queues of the older modules (research, content, validation, crawl) | The audit, plan, draft, re-audit, hand-off and autopilot modules run in-process and do **not** need Redis. Without Redis the server logs "worker error" lines and the older queue-based modules do not run; the main workflow is unaffected. `docker compose up -d redis` starts one. |
| Node 20+ | The app | `npm run build` then `npm start` (`dist/server.js`). Put a reverse proxy (TLS) in front. |
| Chrome / Playwright | Rendering pages that need JavaScript | Optional; heavy on memory. `ENABLE_PLAYWRIGHT_FALLBACK=false` turns it off. |

## 2. Settings (`.env`; see `.env.example`)

* `MONGODB_URI`, `REDIS_URL`, `PORT`.
* `API_KEYS` (comma separated): set this before exposing the server. Every API route except the Google OAuth callback requires `x-api-key` when keys are set. The `/analyze` page has an "API key" field.
* AI: `CONTENT_AI_PROVIDER=groq`, `GROQ_API_KEY`, `GROQ_MODEL` (the model is never hard-coded). AI is only used when a request asks for it (`useAi`). Tests force the mock provider.
* Search Console: `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` (must equal the redirect URI registered in Google Cloud and point at the server you actually run, e.g. `https://your-host/api/v1/gsc/callback`), optional `GSC_ENCRYPTION_KEY` (otherwise derived from the client secret).
* Scanner identity: `CRAWL_USER_AGENT` (default `RankPilotBot/0.1`) and `CRAWL_BROWSER_UA_FALLBACK` (`verified` = retry with a browser-compatible user agent only for sites verified in the connected Search Console account; `off`; `all`).

## 3. Search Console token expiry (Google Cloud)

While the Google Cloud OAuth app is in **Testing**, Google expires the refresh token after 7 days and RankPilot must be reconnected weekly. To stop that: Google Cloud console, APIs and Services, OAuth consent screen, **Publish app** (status "In production"). The app stays unverified (users see a warning screen and the unverified-app user cap applies), which is fine for your own account; verification is only needed to serve many outside users. The scope is read-only (`webmasters.readonly`); RankPilot cannot change anything in Search Console.

## 4. Your site and the scanner

If your site's firewall or CDN hangs or blocks bot-style requests (homzrealtor.com did this to the default `RankPilotBot` identity), either allowlist `RankPilotBot` there (cleanest) or rely on the verified-site browser fallback above. Googlebot is a different client: check it with URL Inspection in Search Console.

## 5. Capacity and memory

The app itself is light. What uses memory: a headless browser (Playwright) and a local MongoDB. On a small machine run MongoDB elsewhere and keep Playwright off unless pages need it. Audits run two at a time by default (`AUDIT_MAX_CONCURRENT`); a 10-page audit takes 1 to 3 minutes. Run histories and stored reports expire per `AUDIT_RETENTION_DAYS`.

## 6. What the product does not do

It never publishes to a website or CMS and has no credentials for one. Module 5 produces a change pack; a person applies it. "Published" in the hand-off is a mark the user sets.

## 7. Before you rely on it

* Backups for MongoDB.
* `API_KEYS` set; server behind TLS.
* Search Console app published (section 3) and the redirect URI updated for the real host.
* A decision on the scanner identity (section 4).
* Draft text is a proposal. Review every AI-written change; the quality gate blocks invented facts, not every weak sentence.
