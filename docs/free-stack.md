# The free stack: AI, Google results, keyword volumes and backlinks at ₹0

RankPilot needs four kinds of outside help: an AI model, Google's search results, keyword search volumes, and lists
of the sites that link to a domain. For each one it keeps a list of free services, best first. It always starts with the first. When one
reaches its free limit, that service rests (for as long as the service says, or a safe default) and the next one
answers, down to the last. Every server and every job shares the same rest list (MongoDB collections
`service_rest` and `service_usage`), so a service at its limit is not retried on every request.

You can see all of this at `/analyze` > **Free services**: each service in order, ready (✓), resting (‖, and until
when) or not set up (–, and which key is missing), with today's requests. The **System status** card checks each AI
key and model against the service itself, without sending a prompt.

Nothing here needs a card or a paid plan. The guard rails at the end keep it that way.

## 1. AI: two chains

| Variable | What it does |
|---|---|
| `CONTENT_AI_PROVIDER=chain` | Use the chains for drafting. `AUDIT_AI_PROVIDER` and `VALIDATION_AI_PROVIDER` follow it when set to `inherit`. |
| `AI_CHAIN_BRAIN` | The order for thinking work: audits, plans, checks. |
| `AI_CHAIN_WRITER` | The order for writing work: drafts, answers, titles and descriptions. Empty = use the brain chain. |
| `AI_FREE_ONLY=true` | The default. Refuses OpenAI (paid only) and any OpenRouter model whose id does not end in `:free`. |
| `AI_CHAIN_WAIT_MS=5000` | When a service asks for a wait no longer than this, RankPilot waits once; otherwise it moves on at once. |

Each entry is `service:model`, separated by commas. The services are `anthropic`, `groq`, `gemini`, `openrouter` and
`ollama`. The model id is whatever the service calls it today. Model names change, so copy them from each service's
own model list. The System status card says if one no longer exists.

Recommended order (December 2026). The model ids are examples; check them in each console:

```
AI_CHAIN_BRAIN=anthropic:<the Opus model id from console.anthropic.com>,groq:openai/gpt-oss-120b,gemini:gemma-4-31b-it,openrouter:nvidia/nemotron-3-ultra-550b-a55b:free,openrouter:google/gemma-4-31b-it:free,ollama:gemma4:e2b
AI_CHAIN_WRITER=groq:openai/gpt-oss-20b,groq:qwen/qwen3.8-27b,gemini:gemma-4-26b-a4b-it,openrouter:google/gemma-4-31b-it:free,anthropic:<the Haiku model id>,ollama:gemma4:e2b
```

| Service | Key variable | Where to get it | Free limit |
|---|---|---|---|
| Anthropic | `ANTHROPIC_API_KEY` | console.anthropic.com > API keys. First, a Team owner claims the plan's monthly API credits on claude.ai (in a web browser) by linking that Console organization. | The monthly credits ($20 per Standard seat, $100 per Premium seat). With no card on the account it then stops until next month (and rests 6 hours at a time). |
| Groq | `GROQ_API_KEY` | console.groq.com > API keys | Per model, per minute and per day: console.groq.com/settings/limits |
| Google AI Studio (Gemini API) | `GEMINI_API_KEY` | aistudio.google.com > Get API key | Per project, per day; resets at midnight Pacific time |
| OpenRouter | `OPENROUTER_API_KEY` | openrouter.ai > Keys | `:free` models only; about 50 requests a day in total |
| Ollama on your computer | `OLLAMA_BASE_URL`, `OLLAMA_API_KEY` | Section 6 | Unlimited, but only while your computer is on |

How a limit is handled:

| The service answers | RankPilot |
|---|---|
| 429 with a wait (Retry-After, a reset time, or "try again in 41s") | rests it for that long |
| 429 for a daily limit | rests it for 1 hour, then tries again |
| other 429 | rests it for 1 minute |
| 402, or "credit balance is too low" | rests it for 6 hours |
| 401 or 403 (key refused) | rests it for 6 hours; the status card says the key was refused |
| 404 (no such model) | rests it for 6 hours |
| 5xx or a timeout | rests it for 2 minutes |
| 400, 413 or 422 | skips it for this request only (often a prompt too long for that model) |

If a service refuses JSON mode or a system prompt (some free models do), RankPilot retries the same request once
without it, then checks the answer against the same schema.

When every service in a chain is resting, the run stops with a message that names each service and when the
soonest is free again. Scheduled jobs try again on their next run.

**8 GB computer:** use `gemma4:e2b` in Ollama. Larger models do not fit next to the operating system and a browser.

## 2. Google results (instead of DataForSEO)

| Variable | Value |
|---|---|
| `SEO_RESEARCH_PROVIDER` | `free` |
| `SERP_CHAIN` | `serper,serpapi,searxng` (the default) |

| Service | Key variable | Where to get it | Free limit |
|---|---|---|---|
| Serper | `SERPER_API_KEY` | serper.dev > sign up (no card) | 2,500 searches once; then it rests for good |
| SerpApi | `SERPAPI_API_KEY` | serpapi.com > sign up (no card) | 250 searches a month, at most 50 an hour |
| SearXNG on your computer | `SEARXNG_URL` | Section 6 | No limit of its own, but Google may block it if it searches too often |

Brave Search is supported (`BRAVE_SEARCH_API_KEY`, add `brave` to `SERP_CHAIN`) but is left out: its free credit
needs a card.

Serper and SerpApi fetch Google's results on their side and return them. SearXNG fetches them from your own
computer. Google's terms do not allow automated searches, so SearXNG is last and only used when the other two are
at their limits.

The competitor analysis on `/analyze` uses this same chain to find the top Google results for each page it analyses:
one search per page, cached 7 days and shared with research runs (Brave is never used there). It works even when
`SEO_RESEARCH_PROVIDER` is not `free`. See `docs/competitor-benchmark.md`.

Keyword search volumes come from their own chain (section 3).

## 3. Keyword volumes and long-tail ideas

Every figure is kept with where it came from and when (MongoDB collection `keyword_volumes`), so a volume is never
bought twice and two sources can be compared. A keyword no source knows stays unknown (`null`), never guessed.

**Volumes, best first.** Your uploads are always read first. The services below are asked, in `KEYWORD_CHAIN` order
(default `googleads,dataforseo,apify,bing`), only for keywords with no Google figure younger than
`KEYWORD_VOLUME_TTL_DAYS` (60).

| # | Source | Setup | What the figure is | Free limit |
|---|---|---|---|---|
| 1 | Your uploaded exports | none: `/analyze` > Keywords > Upload a keyword export (Keyword Planner's file as downloaded; Semrush, Ahrefs and others work too) | Google's own figure (Keyword Planner), or the other tool's | none |
| 2 | Google Ads API (Keyword Planner) | `GOOGLE_ADS_CUSTOMER_ID`, `GOOGLE_ADS_REFRESH_TOKEN`, `GOOGLE_ADS_DEVELOPER_TOKEN` (and `GOOGLE_ADS_LOGIN_CUSTOMER_ID` if access is through a manager account), with the Google Cloud project of `GOOGLE_CLIENT_ID` given Basic access: docs/ops/handoff-access.md, task 10 | Google's own monthly average and the last 12 months | free, no ad spend |
| 3 | DataForSEO | `DATAFORSEO_USERNAME`, `DATAFORSEO_PASSWORD` (dataforseo.com, sign up, no card) | Google Ads figures | $1 of credit once, roughly 16,000 keywords; then it rests |
| 4 | Apify | `APIFY_TOKEN` (apify.com > Settings > API & Integrations, free plan, no card) | Keyword Planner figures, through the Actor in `APIFY_KEYWORD_ACTOR` | $5 of credit a month, about $0.30 per 1,000 keywords: roughly 15,000 a month |
| 5 | Bing Webmaster Tools | `BING_WEBMASTER_API_KEY` (the same key as for backlinks) | Bing's own searches, scaled to an **estimate** of Google's | free |

A service that is out of credit rests until its credit comes back (Apify: the 1st of next month), exactly like the
other chains, and the next one answers.

**Which figure is shown, and how sure it is.** Google's own figures (sources 1-4) always win; among them an uploaded
Keyword Planner export first. When two of them agree (within 1.5x, the width of Keyword Planner's rounding) the
volume is marked **cross-checked**; with one source it is **one source**; when they disagree it is marked
**sources disagree** and both figures are shown, never averaged. Bing's figure is used only for a keyword no Google
source knows, and is always marked an **estimate**. India searches on Google about 88 times as often as on Bing
(StatCounter, October 2026); once 8 keywords have both a Google and a Bing figure, RankPilot learns the real ratio
from them instead.

**Short, medium and long tail.** Counted in meaningful words ("in", "for", "near" and the "2" of "2 bhk" do not
count): 1-2 words is short tail ("flats in wakad"), 3 is medium ("2 bhk flats in wakad"), 4 or more, or any question,
is long tail ("is wakad a good place to live"). A short-tail keyword is a page of its own; long-tail keywords and
questions are sections of it, FAQs or blog posts.

**Ideas** come from, in `KEYWORD_IDEAS_CHAIN` order (default `googleads,bing,google_suggest,ddg_suggest`): Google Ads
keyword ideas (with their volumes, stored at once), Bing's related keywords, then Google and DuckDuckGo autocomplete
(free, no key: what people actually type; each topic is asked as it is, with question words, and with each letter;
at most `KEYWORD_SUGGEST_MAX_REQUESTS`, 60, per request).

Where to use it: `/analyze` > **Keywords** (topics in, ideas with volume, tail and how sure out), research runs with
`SEO_RESEARCH_PROVIDER=free`, and the API (`POST /api/v1/research/keyword-ideas`, `POST /api/v1/research/volumes/lookup`,
`POST /api/v1/research/volumes/import`, `GET /api/v1/research/volumes/status`).

For our own site, Search Console impressions remain the real demand figure; the checks below compare the two.

## 4. Checks: is the data right?

Everything RankPilot finds or writes is checked against something that can confirm it, and every result is kept
(MongoDB collection `checks`) with the reason and the evidence. `/analyze` > **Checks** shows the totals and the
latest problems; `GET /api/v1/checks/summary` and `GET /api/v1/checks` give the same.

| What | Checked against | Fails when |
|---|---|---|
| Keyword volume | a second Google source; Search Console | two sources disagree by more than 3x; we were shown on page one more than twice as often a month as the volume allows |
| Keyword volume age | `KEYWORD_VOLUME_TTL_DAYS` | (a warning) older than that |
| Search results | their own structure; a second service for one search in `SERP_CROSSCHECK_EVERY` (20) | no results; the two services share under 30% of their top-10 sites |
| Each page an audit read | the response | an error status, a bot-protection page (Cloudflare, Vercel Security Checkpoint and others), a redirect to another site, almost no text |
| Each proposed change | the page, the re-audit, Google's guidance | a price, RERA number, distance or date the page does not state; words mostly not on the page; a word repeated 3 times in a title (keyword stuffing); the same title or description proposed for two pages; no actual change; the re-audit found it makes the page worse |

Warnings (not failures): one source only, Bing estimate only, a title over about 60 characters or a description over
about 160 (Google cuts them), hype words such as "guaranteed" or "#1", capitals, AI text that does not say what on the
page it rests on.

**The closed loop never publishes a change that fails a check**, nor any change for a page that was not read properly.
They are named in the cycle's log. If the checks cannot run at all, nothing is published that cycle.

## 5. Backlinks (instead of a paid backlinks tool)

Easiest first. Each source adds to the same lists, and the link gap uses all of them.

| # | Source | Setup | What it gives | How often |
|---|---|---|---|---|
| 1 | Search Console Links export | none: `/analyze` > Backlinks > Upload a backlinks CSV | the sites and pages that link to us, as Google sees them | when you upload |
| 2 | Any other tool's CSV | none, same upload | whatever the file has; columns are matched by name | when you upload |
| 3 | Bing Webmaster Tools | `BING_WEBMASTER_API_KEY` (bing.com/webmasters > Settings > API access; the site must be verified there, which it can import from Search Console) | the pages that link to us, with anchor text | weekly, on its own |
| 4 | Common Crawl web graph | none: the **Backlinks (Common Crawl)** GitHub Action, no secret | who links to us **and to each competitor**, with each site's authority | monthly (11th), or by hand |
| 5 | RankPilot's own re-check | none | whether each linking page still links to us, and if the link is followed | daily |

**Link gap:** the sites that link to at least two competitors and not to us, ranked by how many competitors they
link to, then by their authority. Search engines, app stores, hosting and social networks are left out of the list
(nobody there can be asked for a link) and named under it.

**Authority (0-100)** comes from Common Crawl's harmonic centrality ranking of about 145 million sites:
`100 × (1 − log10(place) / log10(number of sites))`. It is a free, open stand-in for the paid "domain authority"
scores, not the same number.

First real run (release `cc-main-2026-sep-oct-nov`, 8 Dec 2026, about 8 minutes):

| Site | Linking sites | Place of 145,593,231 |
|---|---|---|
| homzrealtor.com | 1 | 105,466,956 |
| housing.com | 2,854 | 20,358 |
| magicbricks.com | 1,433 | 19,060 |
| nobroker.in | 1,382 | 93,200 |
| 99acres.com | 1,330 | 66,291 |
| squareyards.com | 499 | 51,211 |
| makaan.com | 233 | 521,784 |

1,097 sites link to two or more of these competitors and not to homzrealtor.com; 10 of them link to all six. Common
Crawl sees only the pages it crawled, so a new site shows few links. Search Console and Bing fill that in.

## 6. Your own computer (optional: Ollama and SearXNG)

Only needed for the last entry of each chain. They work only while the computer is on.

1. **Ollama:** install from ollama.com, then `ollama pull gemma4:e2b`.
2. **SearXNG:** install Docker Desktop, then in `deploy/searxng`:
   `SEARXNG_SECRET=<long random text> docker compose up -d`. It listens only on 127.0.0.1:8888, with JSON output on.
3. **Gateway:** one password in front of both:
   `GATEWAY_PASSWORD=<long random text> node scripts/home-gateway.mjs` (port 8787).
4. **Tunnel:** an ngrok account (free) gives one fixed address:
   `ngrok http --url=<your-free-static-domain> 8787`. A `cloudflared tunnel --url http://localhost:8787` quick
   tunnel also works, but its address changes each time.
5. In Vercel (Sensitive):
   - `OLLAMA_BASE_URL` = `https://<tunnel-host>/ollama/v1`
   - `OLLAMA_API_KEY` = the gateway password
   - `SEARXNG_URL` = `https://rankpilot:<the gateway password>@<tunnel-host>/searxng`

The gateway forwards only those two paths, and only with the password. Nothing else on the computer can be reached.

## 7. Guard rails: staying at ₹0

- Never add a card to Anthropic, Google Cloud billing (for the AI Studio project), OpenRouter or Brave. With no card,
  each one stops at its free limit instead of charging, and RankPilot moves to the next.
- Do not buy OpenRouter credits: once an account holds credits, paid models can spend them.
- Keep `AI_FREE_ONLY=true`.
- Leave `SEO_RESEARCH_PROVIDER` at `free`, never `dataforseo`, unless someone decides to pay.
- Never add a card to DataForSEO or Apify. Without one, each stops when its free credit is used up (DataForSEO's $1
  once, Apify's $5 a month) and RankPilot moves to the next source.
- The Google Ads account used for the Keyword Planner API needs no campaign and no payment method: create it without
  a campaign and do not add billing.
- All keys go into Vercel as **Sensitive** variables (`npm run setup:vercel` re-saves them that way), never into
  GitHub, chat or a committed file.
