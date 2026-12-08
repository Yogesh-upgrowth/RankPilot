# Access and setup handoff (for Intikhab)

RankPilot's next phases need accounts, keys and permissions that code cannot grant itself. These are the tasks that
need a person with full access. They are ordered by what they unblock, Google first:

* **Phase A:** campaigns and submitting improved pages to Search Console
* **Phase B:** competitor research
* **Phase C:** page speed
* **Phase E:** IndexNow (Bing, Yandex and others)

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
| 7 | Paid SERP data (DataForSEO), if approved | DataForSEO + RankPilot env | Yogesh decides, Intikhab sets up | Phase B: competitors |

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

RankPilot asks Google only for `webmasters.readonly` today. Submitting sitemaps needs
`https://www.googleapis.com/auth/webmasters`.

- [ ] Google Cloud > the OAuth app > **Data access** (OAuth consent screen) > Add scope: `.../auth/webmasters`.
  Adding it now is harmless; the Phase A code will ask for it, and you reconnect Search Console once.
- [ ] Same page, **Publishing status**: if it says *Testing*, press **Publish app**. In Testing, Google ends the
  sign-in every 7 days and the loop stops. Google may ask for app verification for this scope; follow its form.
- [ ] The Google account that connects RankPilot must be **Owner** or **Full user** on the `homzrealtor.com`
  property, or Google refuses sitemap submissions.

Note: Google has no API for the "Request indexing" button, and its sitemap ping was retired in 2023. RankPilot will
submit the sitemap and give you one-click "Inspect in Search Console" links for the improved pages.

## 5. PageSpeed / CrUX key (Phase C)

- [ ] Same Google Cloud project > APIs & Services > enable **PageSpeed Insights API** and **Chrome UX Report API**.
- [ ] Credentials > Create API key > restrict it to those two APIs.
- [ ] RankPilot env: `PAGESPEED_API_KEY` = the key (Sensitive). Both APIs are free within Google's daily quota.

## 6. IndexNow key (Phase E: Bing, Yandex and others)

- [ ] Make a key: `openssl rand -hex 16`.
- [ ] In the **HomzRealtor** repo, add `public/<key>.txt` whose only content is the key, and deploy. It must open at
  `https://www.homzrealtor.com/<key>.txt`.
- [ ] RankPilot env: `INDEXNOW_KEY` = the key.
- [ ] Optional: add homzrealtor.com to **Bing Webmaster Tools** (it can import from Search Console), to see Bing's own
  reports.

## 7. Paid data: only if Yogesh approves

Live Google rankings of competitors cannot be produced in-house: scraping Google's results breaks Google's terms.
Phase B needs a SERP provider. RankPilot already has a DataForSEO adapter.

- [ ] Create a DataForSEO account and set a monthly spending cap in its dashboard.
- [ ] RankPilot env: `SEO_RESEARCH_PROVIDER=dataforseo`, `DATAFORSEO_USERNAME`, `DATAFORSEO_PASSWORD` (Sensitive).

---

### What this PR changes in code

- `SITE_FETCH_TOKEN` and `SITE_FETCH_HOSTS` (config, `.env.example`). The token header is added per request hop in
  `safeFetch` and in the sitemap fetch of the URL inventory. Redirects are followed by hand there, so the token never
  follows a redirect to another host.
- System status: a new setup item **F**, which shows whether the token is set and where it goes.
- `npm run setup:vercel` now treats `SITE_FETCH_TOKEN` as a secret and keeps it Sensitive.
- The browser provider (Playwright, local only) does not send the token.
