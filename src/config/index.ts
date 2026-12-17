import 'dotenv/config';
import { z } from 'zod';

const bool = (def: boolean) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? def : ['1', 'true', 'yes'].includes(v.toLowerCase())));

const int = (def: number) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? def : Number.parseInt(v, 10)))
    .pipe(z.number().int().nonnegative());

const float = (def: number) =>
  z
    .string()
    .optional()
    .transform((v) => (v === undefined || v === '' ? def : Number.parseFloat(v)))
    .pipe(z.number().nonnegative());

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: int(3000),
  LOG_LEVEL: z.string().default('info'),
  MONGODB_URI: z.string().default('mongodb://127.0.0.1:27017/rankpilot'),
  REDIS_URL: z.string().default('redis://127.0.0.1:6379'),
  QUEUE_MODE: z.enum(['bullmq', 'inline']).default('bullmq'),

  CRAWL_MAX_PAGES: int(1000),
  CRAWL_MAX_DEPTH: int(5),
  CRAWL_CONCURRENCY: int(3),
  CRAWL_REQUEST_TIMEOUT_MS: int(15000),
  CRAWL_RETRY_ATTEMPTS: int(2),
  CRAWL_RETRY_BASE_DELAY_MS: int(500),
  CRAWL_MIN_DELAY_MS: int(250),
  CRAWL_MAX_RESPONSE_BYTES: int(5 * 1024 * 1024),
  CRAWL_USER_AGENT: z.string().default('RankPilotBot/0.1 (+https://rankpilot.ai/bot)'),
  CRAWL_BROWSER_UA_FALLBACK: z.enum(['verified', 'all', 'off']).default('verified'),
  CRAWL_RESPECT_ROBOTS: bool(true),

  ALLOW_PRIVATE_NETWORKS: bool(false),
  ALLOWED_PORTS: z.string().default('80,443'),

  EXTRACTION_MIN_WORDS: int(60),
  ENABLE_PLAYWRIGHT_FALLBACK: bool(true),
  PLAYWRIGHT_EXECUTABLE_PATH: z.string().optional(),
  ENABLE_FIRECRAWL_FALLBACK: bool(true),
  FIRECRAWL_API_KEY: z.string().optional(),
  FIRECRAWL_BASE_URL: z.string().default('https://api.firecrawl.dev'),
  FIRECRAWL_CREDITS_PER_PAGE: float(1),
  FIRECRAWL_USD_PER_CREDIT: float(0.001),

  STORE_RAW_HTML: bool(false),

  // --- Access control: every /api/v1 route except the OAuth callbacks, cron and internal continuations ---
  /** Keys for scripts and machines (x-api-key or Bearer). Comma separated. */
  API_KEYS: z.string().optional(),
  /** GitHub logins allowed to use RankPilot after "Sign in with GitHub" (comma separated, case-insensitive). */
  ADMIN_GITHUB_LOGINS: z.string().optional(),
  /** Secret Vercel Cron sends as "Authorization: Bearer <CRON_SECRET>"; it also authenticates internal continuations. */
  CRON_SECRET: z.string().optional(),
  RATE_LIMIT_WINDOW_MS: int(60000),
  RATE_LIMIT_MAX: int(120),

  // --- Data egress policy (what may leave this server) ---
  /** on = an AI provider is called only when a request asks for AI; off = no prompt ever leaves this server. */
  AI_EGRESS: z.enum(['on', 'off']).default('on'),
  /** Send repository source code to the AI provider to make literal code edits. Off by default: your code stays private. */
  AI_CODE_EDITS: bool(false),
  /** Days the AI egress ledger is kept (metadata only: never the prompt or the answer). */
  AI_EGRESS_LOG_DAYS: int(180),

  // --- Durable background work (serverless) ---
  /** Time kept free before the function deadline: long work stops there and continues in a new invocation. */
  RUN_DEADLINE_MARGIN_MS: int(25000),
  /** Set by Vercel at runtime (system environment variables). */
  VERCEL: z.string().optional(),
  VERCEL_ENV: z.string().optional(),
  VERCEL_URL: z.string().optional(),
  VERCEL_PROJECT_PRODUCTION_URL: z.string().optional(),
  VERCEL_AUTOMATION_BYPASS_SECRET: z.string().optional(),
  /** Set by Vercel for Git deployments: the repository this deployment was built from (used to trust its heartbeat). */
  VERCEL_GIT_REPO_OWNER: z.string().optional(),
  VERCEL_GIT_REPO_SLUG: z.string().optional(),
  VERCEL_GIT_REPO_ID: z.string().optional(),
  VERCEL_GIT_COMMIT_REF: z.string().optional(),

  // --- Heartbeat (GitHub Actions, authenticated with GitHub's OIDC token: no stored secret) ---
  /** owner/name of the repository whose .github/workflows/heartbeat.yml may run the tick. On Vercel: this deployment's own repository. */
  TICK_OIDC_REPOSITORY: z.string().optional(),
  TICK_OIDC_REPOSITORY_ID: z.string().optional(),
  /** the branch the heartbeat runs on (default: the production branch on Vercel, else main) */
  TICK_OIDC_BRANCH: z.string().optional(),
  TICK_OIDC_AUDIENCE: z.string().default('rankpilot'),
  /** Seconds between ticks of the always-on worker (npm run worker). */
  WORKER_TICK_SECONDS: int(60),

  // --- Preview verification (the closed loop's automatic merge) ---
  /** Your WEBSITE's Vercel "Protection Bypass for Automation" secret, so RankPilot can open protected previews. */
  SITE_PREVIEW_BYPASS_SECRET: z.string().optional(),
  /** Hosts a preview may be on (comma separated suffixes). The bypass secret is only ever sent to these, over https. */
  SITE_PREVIEW_HOSTS: z.string().default('vercel.app'),

  // --- Your website's own firewall ---
  /** Secret your WEBSITE's Vercel firewall rule checks in the x-rankpilot-token header, so audits of your own site are not challenged or rate limited. Store it as Sensitive. */
  SITE_FETCH_TOKEN: z.string().optional(),
  /** The website's own hosts (comma separated; subdomains included, e.g. example.com covers www.example.com). The token is only ever sent to these, over https. */
  SITE_FETCH_HOSTS: z.string().default(''),

  // --- Discovery (URL inventory, opportunities, new pages) ---
  /** URL Inspection calls per property per day (Google allows 2,000; the rest is left for people). */
  INVENTORY_DAILY_INSPECTIONS: int(1500),
  /** New listing hubs proposed per refresh at most (never combinatorial). */
  OPPORTUNITY_MAX_NEW_PAGES: int(5),
  /** Listings feed of the HomzRealtor site (supply for new pages). */
  HOMZ_FEED_BASE: z.string().default('https://homz-scrape.vercel.app/feed'),

  // --- Module 2: SEO research ---
  /** free = the ₹0 chain below (search results only; keyword volumes stay unknown). dataforseo is paid. */
  SEO_RESEARCH_PROVIDER: z.enum(['mock', 'dataforseo', 'free']).default('mock'),
  /** Google results services to try in order, easiest first; one at its limit or failing is skipped until it recovers. */
  SERP_CHAIN: z.string().default('serper,serpapi,searxng'),
  /** One search in this many is asked of a second service too, to check both see the same Google results (0 = never). */
  SERP_CROSSCHECK_EVERY: int(20),
  /** serper.dev: 2,500 free searches once, no card. */
  SERPER_API_KEY: z.string().optional(),
  /** serpapi.com: 250 free searches a month, no card. */
  SERPAPI_API_KEY: z.string().optional(),
  /** Your own SearXNG (open source, docker/searxng). https://user:password@host is accepted; the password is sent as Basic auth. */
  SEARXNG_URL: z.string().optional(),
  /** Which SearXNG engines to ask (google keeps the results comparable with the other services). */
  SEARXNG_ENGINES: z.string().default('google'),
  /** Brave Search API: $5 of free credit a month, but a card is required, so it is not in the default chain. */
  BRAVE_SEARCH_API_KEY: z.string().optional(),
  /**
   * Keyword search volumes at ₹0: services tried in order for keywords with no fresh volume yet (uploaded Keyword Planner
   * exports are always read first). googleads = Google Ads API Keyword Planner; dataforseo = its one-time free credit;
   * apify = an Apify Keyword Planner Actor on the free monthly credit; bing = Bing Webmaster keyword data (an estimate).
   */
  KEYWORD_CHAIN: z.string().default('googleads,dataforseo,apify,bing'),
  /** Where long-tail keyword ideas come from, in order. */
  KEYWORD_IDEAS_CHAIN: z.string().default('googleads,bing,google_suggest,ddg_suggest'),
  /** A volume older than this is asked for again (the old one is still shown if no service can answer). */
  KEYWORD_VOLUME_TTL_DAYS: int(60),
  /** Google searches per Bing search until RankPilot has calibrated its own ratio (StatCounter, India, Oct 2026: 98.06% / 1.11%). */
  KEYWORD_BING_RATIO: z.coerce.number().positive().default(88),
  /** Bing Webmaster keyword lookups per request (one call per keyword). */
  KEYWORD_BING_MAX: int(60),
  /** Autocomplete requests per keyword-ideas request (each returns up to 10 suggestions). */
  KEYWORD_SUGGEST_MAX_REQUESTS: int(60),
  /** Google Ads API (Keyword Planner). Needs Basic access for the Google Cloud project of GOOGLE_CLIENT_ID. */
  GOOGLE_ADS_CUSTOMER_ID: z.string().optional(),
  /** Only when access to GOOGLE_ADS_CUSTOMER_ID is through a manager account: that manager account's id. */
  GOOGLE_ADS_LOGIN_CUSTOMER_ID: z.string().optional(),
  /** OAuth refresh token with the https://www.googleapis.com/auth/adwords scope, for GOOGLE_CLIENT_ID. */
  GOOGLE_ADS_REFRESH_TOKEN: z.string().optional(),
  /** The Google Ads API developer token (API Center of a Google Ads manager account). Google rejects every Keyword Planner call without it. */
  GOOGLE_ADS_DEVELOPER_TOKEN: z.string().optional(),
  GOOGLE_ADS_API_VERSION: z.string().default('v26'),
  /** apify.com API token (free plan: $5 of credit a month, no card). */
  APIFY_TOKEN: z.string().optional(),
  /** The Apify Actor that returns Keyword Planner volumes (username~actor-name). */
  APIFY_KEYWORD_ACTOR: z.string().default('pomlabs~keyword-search-volume'),
  DATAFORSEO_USERNAME: z.string().optional(),
  DATAFORSEO_PASSWORD: z.string().optional(),
  DATAFORSEO_BASE_URL: z.string().default('https://api.dataforseo.com'),
  /** Optional price you pay per provider request; when unset, cost is reported as unknown (never guessed). */
  DATAFORSEO_USD_PER_REQUEST: z.string().optional(),
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  GOOGLE_REDIRECT_URI: z.string().optional(),
  GOOGLE_REFRESH_TOKEN: z.string().optional(),
  /** Optional key for encrypting the Search Console refresh token stored in the database (default: derived from GOOGLE_CLIENT_SECRET). */
  GSC_ENCRYPTION_KEY: z.string().optional(),
  /** Ask Search Console for the write scope (webmasters) at the next connect, so campaigns can resubmit the sitemaps. */
  SEARCH_CONSOLE_WRITE: bool(false),
  /** IndexNow key (the same text as the key file on the website); campaigns tell Bing, Yandex and others about changed pages. */
  INDEXNOW_KEY: z.string().trim().regex(/^[A-Za-z0-9-]{8,128}$/).optional(),
  /** where the website serves the key (homzrealtor.com serves it at /indexnow-key.txt; the usual place is /<key>.txt) */
  INDEXNOW_KEY_PATH: z.string().trim().regex(/^\/[A-Za-z0-9._/-]{1,200}$/).default('/indexnow-key.txt'),
  // GitHub App (sign in with GitHub, repo access chosen by the user, pull requests opened as the app)
  GITHUB_APP_ID: z.string().optional(),
  GITHUB_APP_SLUG: z.string().optional(),
  GITHUB_APP_CLIENT_ID: z.string().optional(),
  GITHUB_APP_CLIENT_SECRET: z.string().optional(),
  GITHUB_APP_PRIVATE_KEY: z.string().optional(),
  GITHUB_API_BASE_URL: z.string().default('https://api.github.com'),
  SESSION_SECRET: z.string().optional(),
  PUBLIC_BASE_URL: z.string().optional(),
  RESEARCH_MAX_KEYWORDS: int(200),
  RESEARCH_MAX_SERP_REQUESTS: int(20),
  RESEARCH_PROVIDER_TIMEOUT_MS: int(15000),
  RESEARCH_PROVIDER_RETRIES: int(2),
  RESEARCH_CACHE_TTL_DAYS_METRICS: int(30),
  RESEARCH_CACHE_TTL_DAYS_SERP: int(7),
  RESEARCH_FETCH_COMPETITOR_PAGES: bool(false),
  RESEARCH_MAX_COMPETITOR_PAGES: int(10),

  // --- Competitor analysis in /analyze (src/modules/competitor-benchmark) ---
  /**
   * Where the Google results come from. auto = DataForSEO if SEO_RESEARCH_PROVIDER=dataforseo (someone chose to pay),
   * otherwise the free search chain (SERP_CHAIN: Serper, SerpAPI, SearXNG; never Brave), otherwise DataForSEO if its
   * login is set. dataforseo / free force one; off = only pasted URLs. Never mock data.
   */
  COMPETITOR_SERP_PROVIDER: z.enum(['auto', 'dataforseo', 'free', 'off']).default('auto'),
  COMPETITOR_COUNTRY: z.string().default('IN'),
  COMPETITOR_LANGUAGE: z.string().default('en'),
  /** DataForSEO location_name override, e.g. "Pune,Maharashtra,India" (default: the country's name) */
  COMPETITOR_LOCATION: z.string().optional(),
  COMPETITOR_TOP_N: int(5),
  COMPETITOR_SERP_DEPTH: int(10),
  COMPETITOR_ONE_PER_DOMAIN: bool(true),
  COMPETITOR_MAX_USER_URLS: int(5),
  COMPETITOR_MAX_PAGES: int(10),
  COMPETITOR_FETCH_TIMEOUT_MS: int(12000),
  COMPETITOR_FETCH_CONCURRENCY: int(3),
  /** time allowed for fetching one audited page's competitors before the rest are compared on their Google snippet */
  COMPETITOR_PAGE_BUDGET_MS: int(60000),
  /** paid fallback for portals that block plain fetches (needs FIRECRAWL_API_KEY and ENABLE_FIRECRAWL_FALLBACK) */
  COMPETITOR_USE_FIRECRAWL: bool(false),
  COMPETITOR_PAGE_CACHE_HOURS: int(72),
  COMPETITOR_REUSE_HOURS: int(24),
  /** share of the competitor pages read that must cover a topic for it to count as "most top pages" */
  COMPETITOR_GAP_MAJORITY: float(0.6),
  COMPETITOR_GAP_MIN_PAGES: int(2),
  /** our word count below this share of the competitors' median is reported as a depth gap */
  COMPETITOR_DEPTH_RATIO: float(0.5),

  // --- Backlinks (free sources) ---
  /** Bing Webmaster Tools API key (Settings > API access): who links to our verified site. Free. */
  BING_WEBMASTER_API_KEY: z.string().optional(),
  /** Pages whose links are re-checked per verify run (each is one fetch of someone else's page). */
  BACKLINKS_VERIFY_MAX: int(25),

  // --- Module 3: content generation ---
  /** chain = the free fallback chain (AI_CHAIN_BRAIN / AI_CHAIN_WRITER): the best service first, the next one when it hits a limit. */
  CONTENT_AI_PROVIDER: z.enum(['mock', 'openai', 'anthropic', 'groq', 'chain']).default('mock'),
  /**
   * The AI chains, best first, as brand:model separated by commas. Brands: anthropic, groq, gemini, openrouter, ollama, openai.
   * The brain does planning, audits and reviews; the writer does page text (empty = the brain chain). Models are never hard-coded.
   */
  AI_CHAIN_BRAIN: z.string().default(''),
  AI_CHAIN_WRITER: z.string().default(''),
  /** Refuse anything that can charge money: OpenAI, and OpenRouter models without :free. */
  AI_FREE_ONLY: bool(true),
  /** A rate limit that clears within this many ms is waited out once on the same service; longer ones move to the next. */
  AI_CHAIN_WAIT_MS: int(5000),
  /** Google AI Studio (Gemini API, OpenAI-compatible endpoint). Free tier; never enable billing on the project. */
  GEMINI_API_KEY: z.string().optional(),
  GEMINI_BASE_URL: z.string().default('https://generativelanguage.googleapis.com/v1beta/openai/'),
  /** OpenRouter: only models ending in :free are used while AI_FREE_ONLY is on. */
  OPENROUTER_API_KEY: z.string().optional(),
  OPENROUTER_BASE_URL: z.string().default('https://openrouter.ai/api/v1'),
  /** Ollama on your own computer, reached through a tunnel (scripts/ollama-gate.mjs). OLLAMA_API_KEY is the gate's password. */
  OLLAMA_BASE_URL: z.string().optional(),
  OLLAMA_API_KEY: z.string().optional(),
  /** Groq (OpenAI-compatible API). The model is never hard-coded: set GROQ_MODEL to a model id listed at console.groq.com/docs/models. */
  GROQ_API_KEY: z.string().optional(),
  /** More Groq keys, comma-separated (up to 10 in all, with GROQ_API_KEY first). When one hits its limit the next answers. Store as Secret. */
  GROQ_API_KEYS: z.string().optional(),
  GROQ_MODEL: z.string().optional(),
  /** The day GROQ_API_KEY was last replaced (YYYY-MM-DD). Written by npm run setup:vercel; not a secret. */
  GROQ_KEY_SET_AT: z.string().optional(),
  GROQ_BASE_URL: z.string().default('https://api.groq.com/openai/v1'),
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_MODEL: z.string().optional(),
  OPENAI_BASE_URL: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  ANTHROPIC_MODEL: z.string().optional(),
  CONTENT_MAX_TOKENS: int(8000),
  /** Unset = the provider default. Some newer models reject explicit sampling parameters, so nothing is sent unless set. */
  CONTENT_TEMPERATURE: z.string().optional(),
  CONTENT_PROVIDER_TIMEOUT_MS: int(120000),
  CONTENT_PROVIDER_RETRIES: int(2),
  CONTENT_STRUCTURED_RETRIES: int(2),
  CONTENT_CACHE_TTL_DAYS: int(7),
  /** Per-project guard rails. 0 = unlimited. */
  CONTENT_MAX_JOBS_PER_PROJECT_PER_DAY: int(200),
  CONTENT_PROJECT_TOKEN_LIMIT: int(0),
  CONTENT_PROJECT_BUDGET_USD: z.string().optional(),
  /** Your real provider prices (USD per 1M tokens). Unset = cost reported as unknown, never guessed. */
  CONTENT_USD_PER_MTOK_INPUT: z.string().optional(),
  CONTENT_USD_PER_MTOK_OUTPUT: z.string().optional(),
  CONTENT_MAX_STRATEGY_TOPICS: int(30),
  CONTENT_MAX_REFRESH_PAGES: int(25),

  // --- Module 4: SEO validator ---
  /** inherit = use CONTENT_AI_PROVIDER. The semantic AI check is optional and OFF unless a request asks for it. */
  VALIDATION_AI_PROVIDER: z.enum(['inherit', 'mock', 'openai', 'anthropic', 'groq', 'chain']).default('inherit'),
  /** Optional cheaper model for validation (model names are never hard-coded). Unset = the Module 3 model. */
  VALIDATION_OPENAI_MODEL: z.string().optional(),
  VALIDATION_ANTHROPIC_MODEL: z.string().optional(),
  VALIDATION_AI_MAX_TOKENS: int(1800),
  VALIDATION_AI_MAX_CONTENT_CHARS: int(20000),
  VALIDATION_JOB_TIMEOUT_MS: int(180000),
  /** AI validation guard rails per project. 0 = unlimited. */
  VALIDATION_MAX_AI_RUNS_PER_PROJECT_PER_DAY: int(100),
  VALIDATION_PROJECT_TOKEN_LIMIT: int(0),
  VALIDATION_PROJECT_BUDGET_USD: z.string().optional(),
  /** Prices for the validation model (USD per 1M tokens). Unset = CONTENT_USD_PER_MTOK_*, then cost unknown (never guessed). */
  VALIDATION_USD_PER_MTOK_INPUT: z.string().optional(),
  VALIDATION_USD_PER_MTOK_OUTPUT: z.string().optional(),
  /** JSON object overriding the default category weights, e.g. {"links":5,"content_quality":25}. */
  VALIDATION_CATEGORY_WEIGHTS: z.string().optional(),
  VALIDATION_SITE_TEXT_MAX_CHARS: int(80000),

  // --- Agent 1: Google SEO & AIO auditor (src/modules/seo-auditor) ---
  /** Audits running at the same time in this process; further audits wait in a queue. */
  AUDIT_MAX_CONCURRENT: int(2),
  /** Whole-page fetch budget (fetch, then browser rendering if the page needs JavaScript). */
  AUDIT_FETCH_TIMEOUT_MS: int(30000),
  /** Check the destination of the links found on the audited page (bounded; one request per unique URL). */
  AUDIT_LINK_CHECK_ENABLED: bool(true),
  AUDIT_LINK_CHECK_MAX: int(25),
  AUDIT_LINK_CHECK_TIMEOUT_MS: int(8000),
  AUDIT_LINK_CHECK_CONCURRENCY: int(4),
  /** Site sample: pages audited when only one URL is given, the cap for any request, and sitemap reading limits. */
  AUDIT_SITE_DEFAULT_PAGES: int(5),
  AUDIT_SITE_MAX_PAGES: int(10),
  AUDIT_SITE_SITEMAP_MAX_URLS: int(500),
  AUDIT_SITE_SITEMAP_MAX_FILES: int(5),
  /** Total time the link checker may spend per audit; remaining links are reported as not checked. */
  AUDIT_LINK_CHECK_BUDGET_MS: int(20000),
  /** Core Web Vitals from the PageSpeed Insights API (Google). Off by default; the key is optional but raises the quota. */
  AUDIT_PSI_ENABLED: bool(false),
  PAGESPEED_API_KEY: z.string().optional(),
  AUDIT_PSI_TIMEOUT_MS: int(60000),
  /** inherit = CONTENT_AI_PROVIDER. AI-assisted checks run only when a request sets options.aiAssist. */
  AUDIT_AI_PROVIDER: z.enum(['inherit', 'mock', 'openai', 'anthropic', 'groq', 'chain']).default('inherit'),
  AUDIT_OPENAI_MODEL: z.string().optional(),
  AUDIT_ANTHROPIC_MODEL: z.string().optional(),
  AUDIT_AI_MAX_TOKENS: int(1800),
  AUDIT_AI_MAX_CONTENT_CHARS: int(12000),
  AUDIT_USD_PER_MTOK_INPUT: z.string().optional(),
  AUDIT_USD_PER_MTOK_OUTPUT: z.string().optional(),
  /** Stored audits expire after this many days (0 = keep forever). Raw HTML is never stored. */
  AUDIT_RETENTION_DAYS: int(180),
  /** Stored page text is truncated to this many characters. */
  AUDIT_EVIDENCE_MAX_TEXT_CHARS: int(30000),
});

function load() {
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid environment configuration: ${msg}`);
  }
  const e = parsed.data;
  const list = (s: string | undefined) => (s ?? '').split(',').map((k) => k.trim()).filter(Boolean);
  // a list pasted into GROQ_API_KEY works too: every key is split out, the first is the main one
  const groqKeys = [...new Set([e.GROQ_API_KEY, e.GROQ_API_KEYS].flatMap((v) => (v ?? '').split(/[\s,;]+/)).map((k) => k.trim()).filter(Boolean))].slice(0, 10);
  // On Vercel a missing or localhost PUBLIC_BASE_URL is always a mistake (OAuth would send people to localhost and
  // cookies would lose Secure): use the address Vercel itself reports for this deployment instead.
  const explicitBase = e.PUBLIC_BASE_URL?.trim().replace(/\/+$/, '') || undefined;
  const vercelHost = e.VERCEL ? (e.VERCEL_ENV === 'production' ? e.VERCEL_PROJECT_PRODUCTION_URL : e.VERCEL_URL) : undefined;
  const publicBase = explicitBase && !(e.VERCEL && /^https?:\/\/(localhost|127\.0\.0\.1)([:/]|$)/i.test(explicitBase)) ? explicitBase : vercelHost ? `https://${vercelHost}` : explicitBase;
  // One setting fewer to forget: the Search Console callback lives at a fixed path on the public address.
  const redirectUri = e.GOOGLE_REDIRECT_URI || (publicBase ? `${publicBase}/api/v1/gsc/callback` : undefined);
  return {
    env: e.NODE_ENV,
    /** A deployed server refuses every protected request when no access control is configured (fail closed). */
    deployed: Boolean(e.VERCEL) || e.NODE_ENV === 'production',
    port: e.PORT,
    logLevel: e.LOG_LEVEL,
    mongoUri: e.MONGODB_URI,
    redisUrl: e.REDIS_URL,
    queueMode: e.QUEUE_MODE,
    crawl: {
      maxPages: e.CRAWL_MAX_PAGES,
      maxDepth: e.CRAWL_MAX_DEPTH,
      concurrency: e.CRAWL_CONCURRENCY,
      requestTimeoutMs: e.CRAWL_REQUEST_TIMEOUT_MS,
      retryAttempts: e.CRAWL_RETRY_ATTEMPTS,
      retryBaseDelayMs: e.CRAWL_RETRY_BASE_DELAY_MS,
      minDelayMs: e.CRAWL_MIN_DELAY_MS,
      maxResponseBytes: e.CRAWL_MAX_RESPONSE_BYTES,
      userAgent: e.CRAWL_USER_AGENT,
      browserUaFallback: e.CRAWL_BROWSER_UA_FALLBACK,
      respectRobots: e.CRAWL_RESPECT_ROBOTS,
    },
    security: {
      allowPrivateNetworks: e.ALLOW_PRIVATE_NETWORKS,
      allowedPorts: e.ALLOWED_PORTS.split(',')
        .map((p) => Number.parseInt(p.trim(), 10))
        .filter((p) => Number.isInteger(p)),
    },
    extraction: {
      minWords: e.EXTRACTION_MIN_WORDS,
      enablePlaywright: e.ENABLE_PLAYWRIGHT_FALLBACK,
      playwrightExecutablePath: e.PLAYWRIGHT_EXECUTABLE_PATH || undefined,
      enableFirecrawl: e.ENABLE_FIRECRAWL_FALLBACK,
      storeRawHtml: e.STORE_RAW_HTML,
    },
    auth: {
      apiKeys: list(e.API_KEYS),
      adminLogins: list(e.ADMIN_GITHUB_LOGINS).map((l) => l.toLowerCase()),
      cronSecret: e.CRON_SECRET || undefined,
      rateLimitWindowMs: e.RATE_LIMIT_WINDOW_MS,
      rateLimitMax: e.RATE_LIMIT_MAX,
    },
    privacy: {
      aiEgress: e.AI_EGRESS === 'on',
      aiCodeEdits: e.AI_CODE_EDITS,
      egressLogDays: e.AI_EGRESS_LOG_DAYS,
    },
    runtime: {
      onVercel: Boolean(e.VERCEL),
      vercelEnv: e.VERCEL_ENV || undefined,
      vercelUrl: e.VERCEL_URL || undefined,
      productionHost: e.VERCEL_PROJECT_PRODUCTION_URL || undefined,
      bypassSecret: e.VERCEL_AUTOMATION_BYPASS_SECRET || undefined,
      deadlineMarginMs: e.RUN_DEADLINE_MARGIN_MS,
    },
    worker: { tickMs: Math.max(15, e.WORKER_TICK_SECONDS) * 1000 },
    heartbeat: {
      repository: e.TICK_OIDC_REPOSITORY || (e.VERCEL_GIT_REPO_OWNER && e.VERCEL_GIT_REPO_SLUG ? `${e.VERCEL_GIT_REPO_OWNER}/${e.VERCEL_GIT_REPO_SLUG}` : null),
      repositoryId: e.TICK_OIDC_REPOSITORY_ID || e.VERCEL_GIT_REPO_ID || null,
      branch: e.TICK_OIDC_BRANCH || (e.VERCEL_ENV === 'production' && e.VERCEL_GIT_COMMIT_REF ? e.VERCEL_GIT_COMMIT_REF : 'main'),
      audience: e.TICK_OIDC_AUDIENCE,
    },
    preview: {
      bypassSecret: e.SITE_PREVIEW_BYPASS_SECRET || undefined,
      hostSuffixes: list(e.SITE_PREVIEW_HOSTS).map((h) => h.toLowerCase().replace(/^\*?\.?/, '')),
    },
    siteFetch: {
      token: e.SITE_FETCH_TOKEN || undefined,
      hosts: list(e.SITE_FETCH_HOSTS).map((h) => h.toLowerCase().replace(/^\*?\.?/, '').replace(/\.$/, '')).filter(Boolean),
    },
    discovery: {
      dailyInspections: Math.min(2000, Math.max(0, e.INVENTORY_DAILY_INSPECTIONS)),
      maxNewPages: Math.min(25, Math.max(0, e.OPPORTUNITY_MAX_NEW_PAGES)),
      homzFeedBase: e.HOMZ_FEED_BASE.replace(/\/$/, ''),
      searchConsoleWrite: e.SEARCH_CONSOLE_WRITE,
      indexNowKey: e.INDEXNOW_KEY || undefined,
      indexNowKeyPath: e.INDEXNOW_KEY_PATH,
    },
    research: {
      provider: e.SEO_RESEARCH_PROVIDER,
      serp: {
        chain: list(e.SERP_CHAIN).map((x) => x.toLowerCase()),
        crossCheckEvery: e.SERP_CROSSCHECK_EVERY,
        serperKey: e.SERPER_API_KEY || undefined,
        serpapiKey: e.SERPAPI_API_KEY || undefined,
        searxngUrl: e.SEARXNG_URL || undefined,
        searxngEngines: e.SEARXNG_ENGINES,
        braveKey: e.BRAVE_SEARCH_API_KEY || undefined,
      },
      keywords: {
        chain: list(e.KEYWORD_CHAIN).map((x) => x.toLowerCase()),
        ideasChain: list(e.KEYWORD_IDEAS_CHAIN).map((x) => x.toLowerCase()),
        ttlDays: e.KEYWORD_VOLUME_TTL_DAYS,
        bingRatio: e.KEYWORD_BING_RATIO,
        bingMax: e.KEYWORD_BING_MAX,
        suggestMaxRequests: e.KEYWORD_SUGGEST_MAX_REQUESTS,
        googleAds: {
          customerId: e.GOOGLE_ADS_CUSTOMER_ID?.replace(/-/g, '') || undefined,
          loginCustomerId: e.GOOGLE_ADS_LOGIN_CUSTOMER_ID?.replace(/-/g, '') || undefined,
          refreshToken: e.GOOGLE_ADS_REFRESH_TOKEN || undefined,
          developerToken: e.GOOGLE_ADS_DEVELOPER_TOKEN || undefined,
          version: e.GOOGLE_ADS_API_VERSION,
        },
        apify: { token: e.APIFY_TOKEN || undefined, actor: e.APIFY_KEYWORD_ACTOR },
      },
      maxKeywords: e.RESEARCH_MAX_KEYWORDS,
      maxSerpRequests: e.RESEARCH_MAX_SERP_REQUESTS,
      providerTimeoutMs: e.RESEARCH_PROVIDER_TIMEOUT_MS,
      providerRetries: e.RESEARCH_PROVIDER_RETRIES,
      cacheTtlDaysMetrics: e.RESEARCH_CACHE_TTL_DAYS_METRICS,
      cacheTtlDaysSerp: e.RESEARCH_CACHE_TTL_DAYS_SERP,
      fetchCompetitorPages: e.RESEARCH_FETCH_COMPETITOR_PAGES,
      maxCompetitorPages: e.RESEARCH_MAX_COMPETITOR_PAGES,
      dataforseo: {
        username: e.DATAFORSEO_USERNAME || undefined,
        password: e.DATAFORSEO_PASSWORD || undefined,
        baseUrl: e.DATAFORSEO_BASE_URL,
        usdPerRequest: e.DATAFORSEO_USD_PER_REQUEST ? Number.parseFloat(e.DATAFORSEO_USD_PER_REQUEST) : undefined,
      },
      google: {
        clientId: e.GOOGLE_CLIENT_ID || undefined,
        clientSecret: e.GOOGLE_CLIENT_SECRET || undefined,
        redirectUri,
        redirectUriSource: (e.GOOGLE_REDIRECT_URI ? 'GOOGLE_REDIRECT_URI' : publicBase ? 'PUBLIC_BASE_URL' : null) as 'GOOGLE_REDIRECT_URI' | 'PUBLIC_BASE_URL' | null,
        refreshToken: e.GOOGLE_REFRESH_TOKEN || undefined,
        encryptionKey: e.GSC_ENCRYPTION_KEY || undefined,
      },
    },
    competitors: {
      serpProvider: e.COMPETITOR_SERP_PROVIDER,
      market: { country: e.COMPETITOR_COUNTRY.toUpperCase(), language: e.COMPETITOR_LANGUAGE.toLowerCase(), location: e.COMPETITOR_LOCATION?.trim() || null },
      topN: Math.max(1, Math.min(10, e.COMPETITOR_TOP_N)),
      serpDepth: Math.max(10, Math.min(30, e.COMPETITOR_SERP_DEPTH)),
      onePerDomain: e.COMPETITOR_ONE_PER_DOMAIN,
      maxUserUrls: Math.max(0, Math.min(10, e.COMPETITOR_MAX_USER_URLS)),
      maxPages: Math.max(1, Math.min(10, e.COMPETITOR_MAX_PAGES)),
      fetchTimeoutMs: Math.max(3000, Math.min(30000, e.COMPETITOR_FETCH_TIMEOUT_MS)),
      fetchConcurrency: Math.max(1, Math.min(6, e.COMPETITOR_FETCH_CONCURRENCY)),
      pageBudgetMs: Math.max(15000, Math.min(150000, e.COMPETITOR_PAGE_BUDGET_MS)),
      useFirecrawl: e.COMPETITOR_USE_FIRECRAWL,
      pageCacheHours: e.COMPETITOR_PAGE_CACHE_HOURS,
      reuseHours: e.COMPETITOR_REUSE_HOURS,
      gapMajority: Math.max(0.3, Math.min(1, e.COMPETITOR_GAP_MAJORITY)),
      gapMinPages: Math.max(1, Math.min(5, e.COMPETITOR_GAP_MIN_PAGES)),
      depthRatio: Math.max(0.1, Math.min(0.9, e.COMPETITOR_DEPTH_RATIO)),
    },
    ai: {
      chainBrain: e.AI_CHAIN_BRAIN,
      chainWriter: e.AI_CHAIN_WRITER,
      freeOnly: e.AI_FREE_ONLY,
      waitMs: e.AI_CHAIN_WAIT_MS,
      gemini: { apiKey: e.GEMINI_API_KEY || undefined, baseUrl: e.GEMINI_BASE_URL },
      openrouter: { apiKey: e.OPENROUTER_API_KEY || undefined, baseUrl: e.OPENROUTER_BASE_URL },
      ollama: { apiKey: e.OLLAMA_API_KEY || undefined, baseUrl: e.OLLAMA_BASE_URL || undefined },
    },
    backlinks: {
      bingKey: e.BING_WEBMASTER_API_KEY || undefined,
      verifyMax: Math.min(200, e.BACKLINKS_VERIFY_MAX),
    },
    content: {
      provider: e.CONTENT_AI_PROVIDER,
      openai: { apiKey: e.OPENAI_API_KEY || undefined, model: e.OPENAI_MODEL || undefined, baseUrl: e.OPENAI_BASE_URL || undefined },
      anthropic: { apiKey: e.ANTHROPIC_API_KEY || undefined, model: e.ANTHROPIC_MODEL || undefined },
      groq: { apiKey: groqKeys[0] || undefined, keys: groqKeys, model: e.GROQ_MODEL || undefined, baseUrl: e.GROQ_BASE_URL, keySetAt: e.GROQ_KEY_SET_AT || null },
      maxTokens: Math.max(500, e.CONTENT_MAX_TOKENS),
      temperature: e.CONTENT_TEMPERATURE ? Number.parseFloat(e.CONTENT_TEMPERATURE) : undefined,
      providerTimeoutMs: e.CONTENT_PROVIDER_TIMEOUT_MS,
      providerRetries: e.CONTENT_PROVIDER_RETRIES,
      structuredRetries: e.CONTENT_STRUCTURED_RETRIES,
      cacheTtlDays: e.CONTENT_CACHE_TTL_DAYS,
      maxJobsPerProjectPerDay: e.CONTENT_MAX_JOBS_PER_PROJECT_PER_DAY,
      projectTokenLimit: e.CONTENT_PROJECT_TOKEN_LIMIT,
      projectBudgetUsd: e.CONTENT_PROJECT_BUDGET_USD ? Number.parseFloat(e.CONTENT_PROJECT_BUDGET_USD) : undefined,
      usdPerMTokInput: e.CONTENT_USD_PER_MTOK_INPUT ? Number.parseFloat(e.CONTENT_USD_PER_MTOK_INPUT) : undefined,
      usdPerMTokOutput: e.CONTENT_USD_PER_MTOK_OUTPUT ? Number.parseFloat(e.CONTENT_USD_PER_MTOK_OUTPUT) : undefined,
      maxStrategyTopics: e.CONTENT_MAX_STRATEGY_TOPICS,
      maxRefreshPages: e.CONTENT_MAX_REFRESH_PAGES,
    },
    validation: {
      aiProvider: e.VALIDATION_AI_PROVIDER,
      openaiModel: e.VALIDATION_OPENAI_MODEL || undefined,
      anthropicModel: e.VALIDATION_ANTHROPIC_MODEL || undefined,
      aiMaxTokens: Math.max(300, e.VALIDATION_AI_MAX_TOKENS),
      aiMaxContentChars: Math.max(1000, e.VALIDATION_AI_MAX_CONTENT_CHARS),
      jobTimeoutMs: e.VALIDATION_JOB_TIMEOUT_MS,
      maxAiRunsPerProjectPerDay: e.VALIDATION_MAX_AI_RUNS_PER_PROJECT_PER_DAY,
      projectTokenLimit: e.VALIDATION_PROJECT_TOKEN_LIMIT,
      projectBudgetUsd: e.VALIDATION_PROJECT_BUDGET_USD ? Number.parseFloat(e.VALIDATION_PROJECT_BUDGET_USD) : undefined,
      usdPerMTokInput: e.VALIDATION_USD_PER_MTOK_INPUT ? Number.parseFloat(e.VALIDATION_USD_PER_MTOK_INPUT) : undefined,
      usdPerMTokOutput: e.VALIDATION_USD_PER_MTOK_OUTPUT ? Number.parseFloat(e.VALIDATION_USD_PER_MTOK_OUTPUT) : undefined,
      categoryWeights: e.VALIDATION_CATEGORY_WEIGHTS,
      siteTextMaxChars: e.VALIDATION_SITE_TEXT_MAX_CHARS,
    },
    audit: {
      maxConcurrent: Math.max(1, e.AUDIT_MAX_CONCURRENT),
      fetchTimeoutMs: Math.max(5000, e.AUDIT_FETCH_TIMEOUT_MS),
      linkCheckEnabled: e.AUDIT_LINK_CHECK_ENABLED,
      linkCheckMax: Math.min(100, e.AUDIT_LINK_CHECK_MAX),
      linkCheckTimeoutMs: Math.max(1000, e.AUDIT_LINK_CHECK_TIMEOUT_MS),
      linkCheckConcurrency: Math.max(1, Math.min(8, e.AUDIT_LINK_CHECK_CONCURRENCY)),
      siteMaxPages: Math.max(1, Math.min(10, e.AUDIT_SITE_MAX_PAGES)),
      siteDefaultPages: Math.max(1, Math.min(e.AUDIT_SITE_MAX_PAGES, e.AUDIT_SITE_DEFAULT_PAGES)),
      siteSitemapMaxUrls: Math.max(10, e.AUDIT_SITE_SITEMAP_MAX_URLS),
      siteSitemapMaxFiles: Math.max(1, e.AUDIT_SITE_SITEMAP_MAX_FILES),
      linkCheckBudgetMs: Math.max(2000, e.AUDIT_LINK_CHECK_BUDGET_MS),
      psiEnabled: e.AUDIT_PSI_ENABLED,
      psiApiKey: e.PAGESPEED_API_KEY || undefined,
      psiTimeoutMs: e.AUDIT_PSI_TIMEOUT_MS,
      aiProvider: e.AUDIT_AI_PROVIDER,
      openaiModel: e.AUDIT_OPENAI_MODEL || undefined,
      anthropicModel: e.AUDIT_ANTHROPIC_MODEL || undefined,
      aiMaxTokens: Math.max(300, e.AUDIT_AI_MAX_TOKENS),
      aiMaxContentChars: Math.max(1000, e.AUDIT_AI_MAX_CONTENT_CHARS),
      usdPerMTokInput: e.AUDIT_USD_PER_MTOK_INPUT ? Number.parseFloat(e.AUDIT_USD_PER_MTOK_INPUT) : undefined,
      usdPerMTokOutput: e.AUDIT_USD_PER_MTOK_OUTPUT ? Number.parseFloat(e.AUDIT_USD_PER_MTOK_OUTPUT) : undefined,
      retentionDays: e.AUDIT_RETENTION_DAYS,
      evidenceMaxTextChars: Math.max(2000, e.AUDIT_EVIDENCE_MAX_TEXT_CHARS),
    },
    github: {
      appId: e.GITHUB_APP_ID || undefined,
      slug: e.GITHUB_APP_SLUG || undefined,
      clientId: e.GITHUB_APP_CLIENT_ID || undefined,
      clientSecret: e.GITHUB_APP_CLIENT_SECRET || undefined,
      /** PEM; a single-line value with literal \n is accepted (hosting dashboards often store it that way) */
      privateKey: e.GITHUB_APP_PRIVATE_KEY ? e.GITHUB_APP_PRIVATE_KEY.replace(/\\n/g, '\n') : undefined,
      apiBaseUrl: e.GITHUB_API_BASE_URL.replace(/\/$/, ''),
      sessionSecret: e.SESSION_SECRET || undefined,
      publicBaseUrl: publicBase || `http://localhost:${e.PORT}`,
      /** where publicBaseUrl came from: the setting, Vercel's own address (setting missing or localhost), or the default */
      publicBaseSource: (publicBase && publicBase === explicitBase ? 'PUBLIC_BASE_URL' : publicBase ? 'vercel' : 'default') as 'PUBLIC_BASE_URL' | 'vercel' | 'default',
    },
    firecrawl: {
      apiKey: e.FIRECRAWL_API_KEY || undefined,
      baseUrl: e.FIRECRAWL_BASE_URL,
      creditsPerPage: e.FIRECRAWL_CREDITS_PER_PAGE,
      usdPerCredit: e.FIRECRAWL_USD_PER_CREDIT,
    },
  };
}

export type AppConfig = ReturnType<typeof load>;

/** Mutable on purpose so tests can flip flags (e.g. allowPrivateNetworks) for local fixture servers. */
export const config: AppConfig = load();
