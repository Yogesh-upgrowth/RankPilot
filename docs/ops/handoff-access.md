# Access and setup handoff (for Intikhab)

RankPilot's next phases need accounts, keys and permissions that code cannot grant itself. These are the tasks that
need a person with full access. They are ordered by what they unblock, Google first:

* **Phase A:** campaigns and submitting improved pages to Search Console
* **Phase B:** competitor research
* **Phase C:** page speed
* **Phase E:** IndexNow (Bing, Yandex and others)
* **₹0 stack:** free AI, Google results, keyword volumes and backlinks, each with fallbacks, and checks on all of it ([docs/free-stack.md](../free-stack.md))

Owner: **Intikhab** ([@MD-INTEKHAB-ALAM](https://github.com/MD-INTEKHAB-ALAM)) unless a step says **Yogesh** (only the
account owner can grant that access). Never paste a secret into GitHub, chat or a committed file. Secrets go only
into Vercel, as **Sensitive** variables.

| # | Task | Where | Who | Unblocks |
|---|------|-------|-----|----------|
| 0 | Give Intikhab full access | GitHub, Vercel, Google Cloud, Search Console | Yogesh | everything below |
| 1 | Run `npm run setup:vercel` | Vercel (RankPilot project) | Intikhab | secrets safe, preview check, sign-in |
| 2 | Firewall rule so our own audits pass | Vercel (homz-realtor) + RankPilot env | Intikhab | audits of 10+ pages without 429s |
| 3 | Unblock the website's preview deployments | Vercel (homz-realtor) | Intikhab | the loop's preview check and automatic merge |
| 4 | Search Console write scope, OAuth app published | Google Cloud | Intikhab | Phase A: submit to Google |
| 5 | PageSpeed / CrUX API key | Google Cloud | Intikhab | Phase C: real speed figures |
| 6 | IndexNow key file | HomzRealtor repo + RankPilot env | Intikhab | Phase E: Bing and others |
| 7 | Free AI and Google-results keys, chains on | Groq, Google AI Studio, OpenRouter, Anthropic, Serper, SerpApi + RankPilot env | Intikhab (Anthropic credits: Yogesh) | AI that keeps working at limits; Phase B: competitors |
| 8 | Backlinks: competitors, Bing key, first Common Crawl run | `/analyze`, Bing Webmaster Tools, GitHub Actions | Intikhab | who links to us and to competitors; link gap |
| 9 | Optional: Ollama and SearXNG on a home computer | Yogesh's computer + RankPilot env | Yogesh, with Intikhab | last fallback for AI and Google results |
| 10 | Keyword volumes: a Keyword Planner export now, then the Google Ads API and free credits | Google Ads, Google Cloud, Apify, DataForSEO + RankPilot env | Intikhab | search volumes and long-tail ideas for every page and blog post |

---

## 0. Access for Intikhab (Yogesh)

- [ ] **GitHub:** `Yogesh-upgrowth/RankPilot` and `Yogesh-upgrowth/HomzRealtor`. Settings > Collaborators > Add people >
  `MD-INTEKHAB-ALAM`, role **Admin**. Today he cannot be assigned or asked for review on RankPilot.
- [ ] **Vercel:** invite him to the team that owns `rankpilot`, `homz-realtor` and `homz-scrape`. Choose a role that can
  edit the Firewall and Environment Variables of those projects.
- [ ] **Google Cloud:** add him as Owner (or Editor) on the project that holds RankPilot's OAuth client (the one whose
  client ID is in `GOOGLE_CLIENT_ID`).
- [ ] **Search Console:** add him as Owner on the `homzrealtor.com` property (Settings > Users and permissions).
- [ ] **Claude's Vercel connector** (Yogesh, on claude.ai > Settings > Connectors > Vercel): reconnect it, from an
  account whose role can view the Firewall. On 8 Dec it was refused firewall access, so Claude could not add the rule
  in step 2 itself.

## 1. Run the setup script (one command)

```bash
npm run setup:vercel
```

It shows its plan and changes nothing until you type `yes` (`--dry-run` only prints the plan). From what the project
showed on 8 Dec, expect it to:

- re-save as **Sensitive** the secrets that are still readable (stored as "encrypted"): `MONGODB_URI`,
  `GROQ_API_KEY`, `GOOGLE_CLIENT_SECRET`, `GITHUB_APP_CLIENT_SECRET` and `GITHUB_APP_PRIVATE_KEY`;
- create the website's **Protection Bypass for Automation**, because `homz-realtor` previews are protected and
  RankPilot has no `SITE_PREVIEW_BYPASS_SECRET` yet;
- offer to delete the duplicate project: the team has both `rankpilot` and `rank-pilot`. It only offers projects
  that deploy this same repository and have no custom domain, and you type the name to confirm. First check which one
  serves `rankpilot-inky.vercel.app`; keep that one;
- when it asks for GitHub logins, type `MD-INTEKHAB-ALAM`, so you can sign in to RankPilot.

Done when: `/analyze` > System status > Setup shows A and B ticked.

## 2. Firewall rule so our own audits are not blocked

**Why:** auditing homzrealtor.com from RankPilot gets the Vercel Security Checkpoint page and then 429s. That is
the website's firewall treating our bot as a stranger. This PR makes RankPilot send a secret header,
`x-rankpilot-token`. It is sent **only** to the hosts in `SITE_FETCH_HOSTS` and only over https: never to competitors,
Firecrawl or any redirect to another host (see `src/modules/scraper/utils/siteToken.ts` and its tests).

1. Make a secret: `openssl rand -hex 32`. Keep it in your password manager.
2. Vercel > **homz-realtor** > Firewall > Configure > **New rule**:
   - Name: `RankPilot audits`
   - If: **Request Header** `x-rankpilot-token` **Equals** `<the secret>`
   - Then: **Bypass**
   - Move it to the top of the custom rules, save, then **Publish** (changes are drafts until published).
3. Vercel > **rankpilot** > Settings > Environment Variables (Production):
   - `SITE_FETCH_TOKEN` = the same secret, type **Sensitive**
   - `SITE_FETCH_HOSTS` = `homzrealtor.com` (covers `www.homzrealtor.com`)
4. Redeploy RankPilot (or merge this PR, which deploys it).

What Bypass covers: Vercel checks the firewall in this order:

1. bypass
2. system mitigations
3. Attack Challenge Mode
4. IP blocks
5. custom rules
6. managed rulesets

A Bypass custom rule skips the custom rules after it (e.g. rate limits) and the managed rulesets (Bot Protection). It
does **not** skip system DDoS mitigations or Attack Challenge Mode, so keep Attack Challenge Mode off unless the site
is under attack.

Done when: Setup item **F** ("Audits of your own site get past its firewall") is ticked. A site audit of 10
homzrealtor.com pages then runs with no 429 and no Security Checkpoint page. To check by hand:

```bash
curl -s -o /dev/null -w "%{http_code}\n" -H "x-rankpilot-token: $SITE_FETCH_TOKEN" https://www.homzrealtor.com/
```

It should print `200`.

## 3. Unblock the website's preview deployments

On 8 Dec the latest `homz-realtor` deployment (branch `claude/sushant-lok-society-listings`) was **BLOCKED**. Vercel
linked https://vercel.com/docs/deployments/troubleshoot-project-collaboration#account-configuration: the commit's
author is not recognised as a member of the Vercel team.

This also stops the closed loop's preview check, so automatic merges wait for a person. Fix it as that page says, so
that two kinds of commit deploy:

- commits from Claude sessions;
- commits from the RankPilot GitHub App.

Done when: a new pull request on HomzRealtor gets a Ready preview.

## 4. Search Console: write scope (Phase A: "Submit to Google")

RankPilot asks Google only for `webmasters.readonly` unless `SEARCH_CONSOLE_WRITE=true`. Step 5 of a campaign
("Ask Google to read the sitemaps again") needs `https://www.googleapis.com/auth/webmasters`. Until this task is done,
that step says it was skipped and why; everything else in a campaign works.

- [ ] Google Cloud > the OAuth app > **Data access** (OAuth consent screen) > Add scope: `.../auth/webmasters`.
- [ ] Same page, **Publishing status**: if it says *Testing*, press **Publish app**. In Testing, Google ends the
  sign-in every 7 days and the loop stops. Google may ask for app verification for this scope; follow its form.
- [ ] The Google account that connects RankPilot must be **Owner** or **Full user** on the `homzrealtor.com`
  property, or Google refuses sitemap submissions.
- [ ] RankPilot env: `SEARCH_CONSOLE_WRITE` = `true` (not a secret), redeploy, then in RankPilot **Research > Search
  Console** press **Connect** once more so Google grants the new scope. Settings shows "read-only" until then.

Note: Google has no API for the "Request indexing" button, and its sitemap ping was retired in 2023. RankPilot
resubmits the property's sitemaps and moves the changed pages to the front of its daily URL Inspection list, so you see
soon whether Google has them.

## 5. PageSpeed / CrUX key (Phase C)

- [ ] Same Google Cloud project > APIs & Services > enable **PageSpeed Insights API** and **Chrome UX Report API**.
- [ ] Credentials > Create API key > restrict it to those two APIs.
- [ ] RankPilot env: `PAGESPEED_API_KEY` = the key (Sensitive). Both APIs are free within Google's daily quota.

## 6. IndexNow key (Phase E: Bing, Yandex and others)

The website already serves the key itself (`app/indexnow-key.txt/route.ts` in HomzRealtor) and pings IndexNow when
pages are revalidated, once the key is set. No file to add.

- [ ] Make a key: `openssl rand -hex 16` (or reuse the one already saved in RankPilot, if you still have it).
- [ ] **homz-realtor** Vercel project: `INDEXNOW_KEY` = the key, then redeploy. Done when
  `https://www.homzrealtor.com/indexnow-key.txt` shows the key (it is 404 until then).
- [ ] RankPilot env: `INDEXNOW_KEY` = **the same** key (not a secret: anyone can read it at that address). Step 5 of a
  campaign then sends the changed pages to IndexNow with that address as the key location
  (`INDEXNOW_KEY_PATH`, default `/indexnow-key.txt`). Until both are set, that step says it was skipped or refused.
- [ ] Optional: add homzrealtor.com to **Bing Webmaster Tools** (it can import from Search Console), to see Bing's own
  reports.

## 7. Free AI and Google-results keys, chains on

No card anywhere. Full details, limits and the reasons for the order: [docs/free-stack.md](../free-stack.md).

- [ ] Make one key on each (sign up with the team's Google account; none asks for a card):
  - **Groq:** console.groq.com > API keys (RankPilot already has `GROQ_API_KEY`; keep it or replace it with
    `npm run setup:vercel`)
  - **Google AI Studio:** aistudio.google.com > Get API key > `GEMINI_API_KEY`. Never turn on billing for that project.
  - **OpenRouter:** openrouter.ai > Keys > `OPENROUTER_API_KEY`. Do not buy credits.
  - **Serper:** serper.dev > `SERPER_API_KEY`
  - **SerpApi:** serpapi.com > `SERPAPI_API_KEY`
- [ ] **Yogesh** (as a Team owner): on claude.ai in a web browser, link a Claude Console organization and claim the
  Team plan's monthly API credits ($20 per Standard seat, $100 per Premium seat). Do not add a card in the Console.
  Then console.anthropic.com > API keys > `ANTHROPIC_API_KEY`. The credits show under Settings > Billing.
- [ ] RankPilot env (Production and Preview). Keys as **Sensitive**:
  - `CONTENT_AI_PROVIDER` = `chain`
  - `AUDIT_AI_PROVIDER` = `inherit`, `VALIDATION_AI_PROVIDER` = `inherit`
  - `AI_CHAIN_BRAIN` and `AI_CHAIN_WRITER` = the two lines in docs/free-stack.md section 1, with the Anthropic model
    ids filled in from console.anthropic.com
  - `SEO_RESEARCH_PROVIDER` = `free`
- [ ] Run `npm run setup:vercel` once more: it re-saves any of these keys left readable as Sensitive.

Done when: Setup items **A** (AI) and **G** (free Google results) are ticked, and `/analyze` > Free services shows
each service ✓. A ‖ means it is at its limit and resting; the next one answers meanwhile.

## 8. Backlinks: competitors, Bing key, first Common Crawl run

- [ ] `/analyze` > **Backlinks**: our site `homzrealtor.com`; competitors
  `99acres.com, magicbricks.com, housing.com, nobroker.in, squareyards.com, makaan.com` (or the team's own list,
  up to 25). Save.
- [ ] **Bing Webmaster Tools:** add homzrealtor.com (Import from Search Console is quickest), then Settings > API
  access > API key > RankPilot env `BING_WEBMASTER_API_KEY` (Sensitive). RankPilot reads it weekly.
- [ ] **Search Console:** Links > Top linking sites > Export > CSV, and upload it in the Backlinks card (once now,
  then whenever you like).
- [ ] After this PR is merged: GitHub > RankPilot > Actions > **Backlinks (Common Crawl)** > Run workflow. It needs
  no secret (GitHub's own short-lived token, accepted only from that workflow on the production branch). A test run
  took 8 minutes; the workflow allows up to 4 hours. After that it runs on the 11th of each month.

Done when: Setup items **H** (Bing key) and **I** (competitors and a Common Crawl run) are ticked, and the Backlinks
card shows the link gap. The first run, made from this branch on 8 Dec, found 1,097 sites that link to two or more
of those competitors and not to homzrealtor.com.

## 9. Optional: Ollama and SearXNG on a home computer

The last entry of each chain, used only when everything above is at its limit, and only while that computer is on.
For an 8 GB computer use the `gemma4:e2b` model. Steps: docs/free-stack.md section 6 (Ollama, SearXNG in Docker,
`scripts/home-gateway.mjs` behind one password, and a free ngrok fixed address). Then set `OLLAMA_BASE_URL`,
`OLLAMA_API_KEY` and `SEARXNG_URL` (Sensitive).

## 10. Keyword volumes: a Keyword Planner export now, then the Google Ads API and free credits

Each step adds a source; RankPilot uses the best one that has a figure and cross-checks it with the others
(docs/free-stack.md, sections 3 and 4). No card anywhere.

- [ ] **Today, 10 minutes:** sign in to ads.google.com with the team's Google account. If there is no Google Ads
  account yet: New Google Ads account > **Switch to Expert Mode** > **Create an account without a campaign**. Never
  add a payment method. Then Tools > **Keyword Planner** > Discover new keywords: enter the main topics (for example
  `flats in wakad, flats in baner, plots near hinjewadi`), location India, then **Download keyword ideas** (CSV).
  Upload the file in `/analyze` > **Keywords** > Upload a keyword export, as it is. Repeat for other topics whenever
  you like: each upload adds to the store.
- [ ] **Google Ads API (Keyword Planner without the manual export):**
  - The Google Ads account's 10-digit id (top right in Google Ads) > RankPilot env `GOOGLE_ADS_CUSTOMER_ID`.
    If you reach it through a manager account, that manager's id > `GOOGLE_ADS_LOGIN_CUSTOMER_ID`.
  - Google Cloud, the project of `GOOGLE_CLIENT_ID`: APIs & Services > Library > **Google Ads API** > Enable. Then
    apply for **Basic access** for this project (Google Ads API documentation > Access levels). Keyword Planner data
    needs Basic access; describe it as internal keyword research for our own website. Approval can take some days.
  - A refresh token with the `https://www.googleapis.com/auth/adwords` scope, made with the same OAuth client: add
    `https://developers.google.com/oauthplayground` to the client's Authorized redirect URIs; on the OAuth 2.0
    Playground, Settings > Use your own OAuth credentials (the client id and secret); authorise that scope with the
    team's Google account; Exchange authorization code for tokens; copy the **refresh token** > RankPilot env
    `GOOGLE_ADS_REFRESH_TOKEN` (Sensitive). Then remove the Playground redirect URI again. The OAuth app must be
    published (task 4), or the token stops working after 7 days.
- [ ] **Apify** (apify.com, free plan, no card): Settings > API & Integrations > Personal API token > RankPilot env
  `APIFY_TOKEN` (Sensitive). $5 of credit every month, about 15,000 keywords.
- [ ] **DataForSEO** (dataforseo.com, sign up, no card): the dashboard shows the API login and password >
  `DATAFORSEO_USERNAME` and `DATAFORSEO_PASSWORD` (Sensitive). Its $1 free credit is used once, then it rests.
  Leave `SEO_RESEARCH_PROVIDER` at `free`.
- [ ] Run `npm run setup:vercel` once more to keep the new keys Sensitive.

Done when: Setup item **J** is ticked, `/analyze` > Free services lists the keyword sources with ✓, and
`/analyze` > Keywords shows volumes marked "Google, cross-checked" or "Google (one source)". `/analyze` > **Checks**
shows how many volumes, pages and changes passed.

---

### What this PR changes in code

**Keyword volumes and checks (task 10):**

- Free keyword chain (`KEYWORD_CHAIN`, `KEYWORD_IDEAS_CHAIN`): uploaded exports, Google Ads API Keyword Planner,
  DataForSEO's free credit, Apify's free monthly credit, then Bing (an estimate), each resting at its limit like the
  other chains. Every figure is stored with its source and date (`keyword_volumes`), and a figure two sources
  disagree on is marked, never averaged. Ideas from Google Ads, Bing and Google/DuckDuckGo autocomplete; every
  keyword labelled short, medium or long tail.
- The checker (`/api/v1/checks`, collection `checks`): keyword volumes against a second source and Search Console;
  search results against a second service; every audited page for errors, bot walls (now including Vercel Security
  Checkpoint) and empty pages; every proposed change against the page (figures, topic, stuffing, duplicates, length,
  the re-audit). The closed loop never publishes a change that fails, and publishes nothing if the checks cannot run.
- `/analyze`: new **Keywords** and **Checks** cards; System status gains setup item J.

**Free stack (tasks 7 to 9):**

- AI chains (`CONTENT_AI_PROVIDER=chain`, `AI_CHAIN_BRAIN`, `AI_CHAIN_WRITER`): Anthropic, Groq, Google AI Studio,
  OpenRouter and Ollama, best first. A service at a limit rests for as long as it says and the next one answers.
  The rest list is shared through MongoDB (`service_rest`, `service_usage`). `AI_FREE_ONLY` (on by default) refuses
  paid-only models.
- Free Google results (`SEO_RESEARCH_PROVIDER=free`, `SERP_CHAIN`): Serper, SerpApi, then your own SearXNG.
- Backlinks module (`/api/v1/backlinks`): Bing Webmaster Tools (weekly), CSV upload (Search Console or any tool),
  the Common Crawl web graph (monthly GitHub Action, no secret), a daily re-check of each linking page, the link gap
  and a 0-100 authority score. It also answers the existing off-page contract with real data, or says it has none.
- `/analyze`: new **Free services** and **Backlinks** cards; System status gains setup items G, H and I.
- `npm run setup:vercel` keeps all the new keys Sensitive.

**Firewall token (task 2):**


- `SITE_FETCH_TOKEN` and `SITE_FETCH_HOSTS` (config, `.env.example`). The token header is added per request hop in
  `safeFetch` and in the sitemap fetch of the URL inventory. Redirects are followed by hand there, so the token never
  follows a redirect to another host.
- System status: a new setup item **F**, which shows whether the token is set and where it goes.
- `npm run setup:vercel` now treats `SITE_FETCH_TOKEN` as a secret and keeps it Sensitive.
- The browser provider (Playwright, local only) does not send the token.
