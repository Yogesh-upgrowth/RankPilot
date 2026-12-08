# The free stack: AI, Google results and backlinks at ₹0

RankPilot needs three kinds of outside help: an AI model, Google's search results, and lists of the sites that link
to a domain. For each one it keeps a list of free services, best first. It always starts with the first. When one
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
| Ollama on your computer | `OLLAMA_BASE_URL`, `OLLAMA_API_KEY` | Section 4 | Unlimited, but only while your computer is on |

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
| SearXNG on your computer | `SEARXNG_URL` | Section 4 | No limit of its own, but Google may block it if it searches too often |

Brave Search is supported (`BRAVE_SEARCH_API_KEY`, add `brave` to `SERP_CHAIN`) but is left out: its free credit
needs a card.

Serper and SerpApi fetch Google's results on their side and return them. SearXNG fetches them from your own
computer. Google's terms do not allow automated searches, so SearXNG is last and only used when the other two are
at their limits.

What `free` does not give: **keyword search volumes**. No free service has them. They stay unknown (`null`), never
guessed. For our own site, Search Console impressions are the real demand figures, and RankPilot already uses them.

## 3. Backlinks (instead of a paid backlinks tool)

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

## 4. Your own computer (optional: Ollama and SearXNG)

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

## 5. Guard rails: staying at ₹0

- Never add a card to Anthropic, Google Cloud billing (for the AI Studio project), OpenRouter or Brave. With no card,
  each one stops at its free limit instead of charging, and RankPilot moves to the next.
- Do not buy OpenRouter credits: once an account holds credits, paid models can spend them.
- Keep `AI_FREE_ONLY=true`.
- Leave `SEO_RESEARCH_PROVIDER` at `free`, never `dataforseo`, unless someone decides to pay.
- All keys go into Vercel as **Sensitive** variables (`npm run setup:vercel` re-saves them that way), never into
  GitHub, chat or a committed file.
