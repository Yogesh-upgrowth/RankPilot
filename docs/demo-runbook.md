# Demo runbook (about 10 minutes)

## Before the demo (2 minutes)

1. Free memory: close other heavy programs. MongoDB and the app need about 1 GB.
2. Start MongoDB (throwaway local instance is fine): `mongod --dbpath C:/tmp/mongo-gsc --port 27559 --bind_ip 127.0.0.1 --wiredTigerCacheSizeGB 0.25`
3. Start the app: `PORT=3004 MONGODB_URI=mongodb://127.0.0.1:27559/rankpilot_gsc_live npx tsx src/server.ts` (Redis "worker error" lines in the log are harmless).
4. Open http://localhost:3004/analyze/ . The Search Console panel should say "Connected (read-only)". If it says not connected, press "Connect Search Console" (the Google account must be a test user while the Google app is in Testing mode).

## Story to tell

RankPilot looks at your site the way Google's documentation says to, finds the pages that are weak, proposes specific fixes, checks the fixes independently, and hands you a change pack. It never edits your website.

## Walk-through

1. **Autopilot (the headline).** In "Improve pages that already get impressions", pick the property and 90 days, leave "Use AI" on, press **Run autopilot**. Watch the steps: Search Console sync, ranking of weak pages, audit (Module 1), plan (Module 2), approval, drafts (Module 3), accept, re-audit (Module 4). Then press "Create change pack" (Module 5). It takes a few minutes; talk through the "Weakest pages found" cards (impressions, clicks, position, why it is weak).
2. **Recommendations.** Show a card: issue, evidence quotes, why this priority (it cites the page's Search Console numbers), the Approve/Reject buttons (human approval step).
3. **Drafts.** Show a change: before, after, basis quote from the page, "AI draft, review before use" tag, Accept/Reject, and "Not drafted" with plain reasons (it refuses to invent facts or write alt text it cannot see).
4. **Re-audit.** Show before/after scores, per-recommendation verdicts, "Still needs work". Point out the honesty: "audit cannot measure this" and "could not be applied" are reported, not hidden.
5. **Change pack.** Press "Create change pack", open the printable page: exact text and HTML per change, verified/unverified marks, and the people-only checklist. Say clearly: nothing was published.
6. **History.** "Recent runs" re-opens any earlier run.

## Say honestly if asked

* A page that already scores 100 cannot show a score gain; the value there is the CTR/ranking work, which the audit cannot measure.
* AI text is a proposal; the gate blocks invented facts, not weak writing.
* Alt text for existing images, outdated-information items and site-wide changes need a person.
* Not built: publishing to a CMS (by design), editorial AI checks in the re-audit, ranking-impact prediction.

## If something fails live

* "Page did not respond in time": the site blocks the scanner; see docs/deployment.md section 4. Run on a page that worked before.
* Server stopped: it was reaped for low memory; restart steps 2 and 3.
