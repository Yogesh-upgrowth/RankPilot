import mongoose from 'mongoose';
import type { Request } from 'express';
import { config } from '../../../config';
import { selfTarget } from '../../../shared/runtime/continuation';
import { accessMode, authenticate } from '../../../shared/security/access';
import { heartbeatPolicy } from '../../../shared/security/githubOidc';
import { egressSummary } from '../../../shared/security/egress';
import { providerStatus } from '../../content-generation/providers/factory';
import { competitorSerpStatus } from '../../competitor-benchmark/services/serpSource';
import { chainStatus } from '../../content-generation/providers/chainProvider';
import { freeKeywordStatus } from '../../seo-research/providers/freeKeywords';
import { freeSerpStatus } from '../../seo-research/providers/freeSerp';
import { keywordStoreSummary } from '../../seo-research/services/keywordVolumes';
import { backlinkStatus } from '../../backlinks/services/jobs';
import { parseChain, entryBlocker, type ChainEntry } from '../../content-generation/providers/chain/spec';
import { appJwt, ghRequest, githubConfigured } from '../../github/services/githubApi';
import { getStatus as gscStatus } from '../../search-console/services/gscService';
import { queueStats } from '../../../shared/jobs/queue';
import { Approval } from '../../approvals/models';
import { Opportunity } from '../../opportunities/models';
import { SeoLoop } from '../../seo-loop/models';
import { InventorySite } from '../../url-inventory/models';
import { SystemState } from '../models';

/**
 * A self-check of the deployment, for the person running it: every integration, whether it works, and what is left to
 * do. Read-only, and it never returns a secret. The AI check lists the provider's models (no prompt is sent).
 */

export interface Action {
  severity: 'required' | 'recommended';
  text: string;
}

interface AiCheck {
  provider: string;
  model: string | null;
  configured: boolean;
  keyAccepted: boolean | null;
  modelAvailable: boolean | null;
  /** a few model ids the key can use, when the configured one is missing */
  suggestions: string[];
  note: string | null;
  /** CONTENT_AI_PROVIDER=chain: each service of the chain, checked the same way */
  chain?: { id: string; ready: boolean; note: string }[];
}

let aiCache: { at: number; key: string; value: AiCheck } | null = null;

/** Replaceable in tests. */
export const statusDeps = { fetch: (url: string, init: RequestInit) => fetch(url, init) };

/** One chain service: the key is accepted and the model is offered (a model list is read; no prompt is sent). */
async function probeEntry(e: ChainEntry): Promise<{ id: string; ready: boolean; note: string }> {
  const blocked = entryBlocker(e);
  if (blocked) return { id: e.id, ready: false, note: blocked };
  const bearer = (k?: string) => ({ authorization: `Bearer ${k ?? ''}` });
  const trim = (u: string) => u.replace(/\/$/, '');
  const targets: Record<ChainEntry['brand'], { url: string; headers: Record<string, string>; keyUrl?: string }> = {
    anthropic: { url: 'https://api.anthropic.com/v1/models?limit=1000', headers: { 'x-api-key': config.content.anthropic.apiKey ?? '', 'anthropic-version': '2023-06-01' } },
    groq: { url: `${trim(config.content.groq.baseUrl)}/models`, headers: bearer(config.content.groq.apiKey) },
    gemini: { url: `${trim(config.ai.gemini.baseUrl)}/models`, headers: bearer(config.ai.gemini.apiKey) },
    // OpenRouter's model list is public, so the key is checked on its own endpoint first.
    openrouter: { url: `${trim(config.ai.openrouter.baseUrl)}/models`, headers: {}, keyUrl: `${trim(config.ai.openrouter.baseUrl)}/key` },
    ollama: { url: `${trim(config.ai.ollama.baseUrl ?? '')}/models`, headers: bearer(config.ai.ollama.apiKey ?? 'ollama') },
    openai: { url: `${trim(config.content.openai.baseUrl ?? 'https://api.openai.com/v1')}/models`, headers: bearer(config.content.openai.apiKey) },
  };
  const t = targets[e.brand];
  try {
    if (t.keyUrl) {
      const k = await statusDeps.fetch(t.keyUrl, { headers: bearer(config.ai.openrouter.apiKey), signal: AbortSignal.timeout(10_000) });
      if (k.status === 401 || k.status === 403) return { id: e.id, ready: false, note: 'key rejected' };
    }
    const res = await statusDeps.fetch(t.url, { headers: t.headers, signal: AbortSignal.timeout(10_000) });
    if (res.status === 401 || res.status === 403) return { id: e.id, ready: false, note: 'key rejected' };
    if (!res.ok) return { id: e.id, ready: false, note: `answered ${res.status} to the model list` };
    const ids = (((await res.json().catch(() => ({}))) as { data?: { id?: string }[]; models?: { name?: string; model?: string }[] }).data ?? []).map((m) => String(m.id ?? '').replace(/^models\//, ''));
    return ids.includes(e.model) ? { id: e.id, ready: true, note: 'key accepted, model offered' } : { id: e.id, ready: false, note: `model not offered to this key${ids.length ? ` (e.g. ${ids.slice(0, 4).join(', ')})` : ''}` };
  } catch {
    return { id: e.id, ready: false, note: e.brand === 'ollama' ? 'not reachable (is the computer, Ollama and the tunnel on?)' : 'not reachable' };
  }
}

async function checkChain(base: AiCheck): Promise<AiCheck> {
  const entries = new Map<string, ChainEntry>();
  for (const spec of [config.ai.chainBrain, config.ai.chainWriter]) for (const e of parseChain(spec).entries) entries.set(e.id, e);
  const chain = await Promise.all([...entries.values()].map(probeEntry));
  const ready = chain.filter((c) => c.ready);
  return {
    ...base,
    keyAccepted: ready.length > 0 ? true : chain.some((c) => c.note === 'key rejected') ? false : null,
    modelAvailable: ready.length > 0,
    chain,
    note: ready.length ? `${ready.length} of ${chain.length} AI services ready: ${ready.map((c) => c.id).join(', ')}.` : `No AI service in the chain is ready: ${chain.map((c) => `${c.id} (${c.note})`).join('; ') || 'AI_CHAIN_BRAIN is empty'}.`,
  };
}

async function checkAi(): Promise<AiCheck> {
  const st = providerStatus();
  const base: AiCheck = { provider: st.provider, model: st.model, configured: st.configured, keyAccepted: null, modelAvailable: null, suggestions: [], note: st.note };
  if (st.provider === 'mock') return { ...base, note: 'Mock provider: no AI text is written and nothing is sent anywhere.' };
  if (!config.privacy.aiEgress) return { ...base, note: 'AI is turned off by the data policy (AI_EGRESS=off).' };
  if (st.provider === 'chain') {
    const chainKey = `chain|${config.ai.chainBrain}|${config.ai.chainWriter}`;
    if (aiCache && aiCache.key === chainKey && Date.now() - aiCache.at < 10 * 60_000) return aiCache.value;
    const value = await checkChain(base);
    aiCache = { at: Date.now(), key: chainKey, value };
    return value;
  }
  if (!st.configured) return base;
  const cacheKey = `${st.provider}|${st.model}`;
  if (aiCache && aiCache.key === cacheKey && Date.now() - aiCache.at < 10 * 60_000) return aiCache.value;
  let url: string;
  let headers: Record<string, string>;
  if (st.provider === 'groq') {
    url = `${config.content.groq.baseUrl.replace(/\/$/, '')}/models`;
    headers = { authorization: `Bearer ${config.content.groq.apiKey}` };
  } else if (st.provider === 'openai') {
    url = `${(config.content.openai.baseUrl ?? 'https://api.openai.com/v1').replace(/\/$/, '')}/models`;
    headers = { authorization: `Bearer ${config.content.openai.apiKey}` };
  } else {
    url = 'https://api.anthropic.com/v1/models?limit=100';
    headers = { 'x-api-key': config.content.anthropic.apiKey ?? '', 'anthropic-version': '2023-06-01' };
  }
  let value: AiCheck;
  try {
    const res = await statusDeps.fetch(url, { headers, signal: AbortSignal.timeout(10_000) });
    if (res.status === 401 || res.status === 403) value = { ...base, keyAccepted: false, note: `${st.provider} rejected the API key. Create a new key in your own ${st.provider} account and set it in the hosting settings.` };
    else if (!res.ok) value = { ...base, note: `${st.provider} answered ${res.status} to the model list; try again later.` };
    else {
      const ids = (((await res.json().catch(() => ({}))) as { data?: { id?: string }[] }).data ?? []).map((m) => String(m.id ?? '')).filter(Boolean);
      const available = st.model ? ids.includes(st.model) : false;
      value = { ...base, keyAccepted: true, modelAvailable: available, suggestions: available ? [] : ids.slice(0, 8), note: available ? null : `The model "${st.model}" is not offered to this key. Pick one of the suggestions.` };
    }
  } catch {
    value = { ...base, note: `${st.provider} could not be reached to check the key.` };
  }
  aiCache = { at: Date.now(), key: cacheKey, value };
  return value;
}

async function checkGithub() {
  if (!githubConfigured()) return { configured: false as const, note: 'Set the GITHUB_APP_* settings and SESSION_SECRET.' };
  try {
    const jwt = appJwt();
    const app = await ghRequest<{ slug: string; permissions?: Record<string, string> }>(jwt, 'GET', '/app');
    const inst = await ghRequest<{ id: number; account?: { login?: string }; repository_selection?: string }[]>(jwt, 'GET', '/app/installations?per_page=20');
    const p = app.permissions ?? {};
    return {
      configured: true as const,
      slug: app.slug,
      installUrl: `https://github.com/apps/${app.slug}/installations/new`,
      permissions: { contents: p.contents ?? null, pullRequests: p.pull_requests ?? null, statuses: p.statuses ?? null, checks: p.checks ?? null, deployments: p.deployments ?? null },
      installations: inst.map((i) => ({ id: i.id, account: i.account?.login ?? '', repositorySelection: i.repository_selection ?? 'selected' })),
    };
  } catch (e) {
    return { configured: true as const, error: (e as Error).message.slice(0, 200) };
  }
}

export async function buildStatus(req: Request) {
  const a = authenticate(req);
  const dbStart = Date.now();
  const dbOk = await mongoose.connection.db?.admin().ping().then(() => true).catch(() => false);
  const [gsc, github, ai, tick, recurring, egress, loops, jobs, approvals, inventories, opportunities, freeAi, freeSerp, backlinks, freeKw, kwStore] = await Promise.all([
    gscStatus().catch((e) => ({ error: (e as Error).message })),
    checkGithub(),
    checkAi(),
    SystemState.findOne({ key: 'tick' }).lean().then((d) => d as { value?: Record<string, unknown>; updatedAt?: Date } | null).catch(() => null),
    SystemState.find({ key: { $in: ['tick:heartbeat', 'tick:worker'] } }).lean().then((d) => d as unknown as { key: string; updatedAt?: Date }[]).catch(() => []),
    egressSummary(7).catch(() => null),
    SeoLoop.find({}, { siteUrl: 1, enabled: 1, nextRunAt: 1, github: 1, autoMerge: 1, previewCheck: 1, discovery: 1 }).lean().catch(() => []),
    queueStats().catch(() => null),
    Approval.countDocuments({ status: 'pending' }).catch(() => 0),
    InventorySite.find({}, { siteUrl: 1, lastRunAt: 1, summary: 1, quota: 1 }).lean().catch(() => []),
    Opportunity.aggregate([{ $match: { status: { $in: ['open', 'accepted', 'in_review'] } } }, { $group: { _id: '$kind', n: { $sum: 1 } } }]).catch(() => []),
    chainStatus().catch(() => null),
    freeSerpStatus().catch(() => null),
    backlinkStatus().catch(() => null),
    freeKeywordStatus().catch(() => null),
    keywordStoreSummary().catch(() => null),
  ]);
  const actions: Action[] = [];
  const mode = accessMode();
  if (mode === 'unconfigured') actions.push({ severity: 'required', text: 'Access control is not configured, so the server refuses every request. Set API_KEYS and/or ADMIN_GITHUB_LOGINS.' });
  if (mode === 'open') actions.push({ severity: 'recommended', text: 'The API is open (developer mode). Set ADMIN_GITHUB_LOGINS and API_KEYS before exposing this server.' });
  const g = gsc as { configured?: boolean; connected?: boolean; needsReconnect?: boolean; redirectUri?: string | null };
  if (!g.configured) actions.push({ severity: 'required', text: 'Search Console is not configured: set GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and PUBLIC_BASE_URL (or GOOGLE_REDIRECT_URI).' });
  else if (g.needsReconnect) actions.push({ severity: 'required', text: 'The Search Console sign-in expired: press "Reconnect Search Console". To stop this every 7 days, publish the OAuth app in Google Cloud (OAuth consent screen > Publish app).' });
  else if (!g.connected) actions.push({ severity: 'required', text: `Connect Search Console. The Google OAuth client must list exactly this redirect URI: ${g.redirectUri}` });
  else actions.push({ severity: 'recommended', text: 'If the Google OAuth app is still in "Testing", publish it (Google Cloud > OAuth consent screen > Publish app); otherwise Google ends the Search Console sign-in every 7 days and the loop stops.' });
  if (!github.configured) actions.push({ severity: 'required', text: 'GitHub is not configured, so the loop cannot open pull requests.' });
  else if ('permissions' in github && github.permissions) {
    if (!github.permissions.statuses || !github.permissions.checks) actions.push({ severity: 'recommended', text: 'For automatic merging, give the GitHub App read access to "Commit statuses" and "Checks" (GitHub > Settings > Developer settings > GitHub Apps > Permissions), then accept the new permissions on the installation.' });
    if (!github.permissions.deployments) actions.push({ severity: 'recommended', text: 'For the preview check before an automatic merge, give the GitHub App read access to "Deployments" (same Permissions page), then accept it on the installation.' });
    if (!github.installations?.length) actions.push({ severity: 'required', text: `Install the GitHub App on your website's repository: ${github.installUrl}` });
  }
  if (ai.provider !== 'mock' && (!ai.configured || ai.keyAccepted === false || ai.modelAvailable === false)) actions.push({ severity: 'recommended', text: `AI writing is not ready: ${ai.note ?? 'set the API key and model'}. Rules-only drafting still works.` });
  if (!config.auth.cronSecret) actions.push({ severity: 'required', text: 'Set CRON_SECRET so the daily schedule and long runs can continue on their own.' });
  if (config.deployed && config.github.publicBaseSource !== 'PUBLIC_BASE_URL') actions.push({ severity: 'recommended', text: `PUBLIC_BASE_URL is ${config.github.publicBaseSource === 'vercel' ? "missing or points at localhost, so Vercel's own address is used" : 'not set'}: set it to ${config.github.publicBaseUrl}.` });
  if (github.configured) actions.push({ severity: 'recommended', text: `The GitHub App's callback URL list must include ${config.github.publicBaseUrl}/api/v1/github/callback (GitHub > Settings > Developer settings > GitHub Apps > your app > General).` });
  if (!(loops as unknown[]).length) actions.push({ severity: 'recommended', text: 'Set up the closed loop (below) so RankPilot improves the site every week on its own.' });
  const autoMergeLoops = (loops as { autoMerge?: boolean; previewCheck?: boolean }[]).filter((l) => l.autoMerge && l.previewCheck !== false);
  if (autoMergeLoops.length && !config.preview.bypassSecret) actions.push({ severity: 'recommended', text: 'Automatic merging opens each pull request\'s preview first. If your website\'s Vercel previews are protected (the default), run npm run setup:vercel: it creates that project\'s "Protection Bypass for Automation" and saves it here as SITE_PREVIEW_BYPASS_SECRET (Sensitive).' });
  if ((approvals as number) > 0) actions.push({ severity: 'recommended', text: `${approvals} change${approvals === 1 ? '' : 's'} with a price, RERA number or distance wait${approvals === 1 ? 's' : ''} for your approval (Approvals, below).` });
  const lastTickAt = tick?.updatedAt ? new Date(tick.updatedAt).getTime() : 0;
  // the heartbeat runs every 15 minutes, but GitHub delays and sometimes skips scheduled runs, so two hours without one is the alarm
  const lastRecurring = recurring.map((d) => ({ source: d.key.slice('tick:'.length), at: d.updatedAt ? new Date(d.updatedAt).getTime() : 0 })).sort((x, y) => y.at - x.at)[0];
  const heartbeatRecent = Boolean(lastRecurring && Date.now() - lastRecurring.at < 2 * 3600_000);
  if (config.runtime.onVercel && Date.now() - lastTickAt > 3 * 3600_000) actions.push({ severity: 'recommended', text: 'No tick in the last 3 hours. The GitHub Actions heartbeat (.github/workflows/heartbeat.yml) runs every 15 minutes once this code is on the default branch, with nothing to set up; check it is enabled under the repository\'s Actions tab.' });
  const target = selfTarget();
  const perms = 'permissions' in github && github.permissions ? github.permissions : null;
  const loopList = loops as { github?: unknown }[];
  const aiOk = ai.provider !== 'mock' && ai.keyAccepted === true && ai.modelAvailable !== false;
  const groqReplaced = ai.provider !== 'groq' || Boolean(config.content.groq.keySetAt);
  const serp = competitorSerpStatus();
  /** The setup tasks of the pull request, lettered the same way, each with whether this server can see it done. */
  const setup = [
    {
      id: 'A',
      title: ai.provider === 'chain' ? 'AI writing has free services in its fallback chain' : 'AI writing uses a new key from your own account',
      done: aiOk && groqReplaced,
      detail: ai.provider === 'chain'
        ? `${ai.note ?? ''} Keys and order: docs/free-stack.md.`
        : !aiOk
        ? `${ai.note ?? 'The AI key is not working.'} Create a key in your own Groq account (console.groq.com > API Keys) and save it with npm run setup:vercel.`
        : !groqReplaced
          ? 'The current key works, but it has not been replaced since setup. Create a new key in your own Groq account (console.groq.com > API Keys), save it with npm run setup:vercel, then delete the old key in Groq.'
          : `Key accepted, model ${ai.model} available${config.content.groq.keySetAt ? `; replaced on ${config.content.groq.keySetAt}` : ''}.`,
    },
    { id: 'B', title: "The closed loop can open the website's protected previews", done: Boolean(config.preview.bypassSecret), detail: config.preview.bypassSecret ? 'SITE_PREVIEW_BYPASS_SECRET is set.' : 'Run npm run setup:vercel: it creates the bypass on the website project and saves it here.' },
    { id: 'C', title: 'The GitHub App can read build checks, statuses and deployments', done: Boolean(perms?.statuses && perms?.checks && perms?.deployments), detail: perms ? `Commit statuses: ${perms.statuses ?? 'none'}, Checks: ${perms.checks ?? 'none'}, Deployments: ${perms.deployments ?? 'none'}.` : 'The GitHub App could not be read.' },
    { id: 'C', title: 'The GitHub App is installed on the website repository', done: Boolean('installations' in github && github.installations?.length && loopList.some((l) => l.github)), detail: loopList.some((l) => l.github) ? 'A repository is connected to the loop.' : 'Install the app on the website repository, then choose it in the Closed loop settings.' },
    { id: 'D', title: 'Search Console is connected', done: Boolean(g.connected && !g.needsReconnect), detail: g.needsReconnect ? 'The sign-in expired: reconnect, and publish the Google OAuth app so it lasts.' : g.connected ? 'Connected (read-only). If the Google OAuth app is still in Testing, publish it so the sign-in does not expire after 7 days.' : 'Press Connect Search Console below.' },
    { id: 'E', title: 'The heartbeat runs every 15 minutes', done: heartbeatRecent, detail: heartbeatRecent ? `Last run: ${new Date(lastRecurring!.at).toISOString()} (${lastRecurring!.source}).` : !heartbeatPolicy() ? 'This server does not know its repository. On Vercel, keep "Automatically expose System Environment Variables" on (project Settings > Environment Variables), or set TICK_OIDC_REPOSITORY=owner/name.' : lastRecurring ? `No heartbeat since ${new Date(lastRecurring.at).toISOString()}: open the repository's Actions tab, Heartbeat, and enable it or read the last run's log.` : 'Starts by itself once the pull request is merged (GitHub Actions, no secret needed).' },
    { id: 'E', title: 'The closed loop is set up', done: loopList.length > 0, detail: loopList.length ? `${loopList.length} loop${loopList.length === 1 ? '' : 's'}.` : 'Set it up in the Closed loop card below.' },
    {
      id: 'F',
      title: "Audits of your own site get past its firewall",
      done: Boolean(config.siteFetch.token && config.siteFetch.hosts.length),
      detail: config.siteFetch.token && config.siteFetch.hosts.length
        ? `SITE_FETCH_TOKEN is set; it is sent only to ${config.siteFetch.hosts.join(', ')} (and their subdomains), over https.`
        : config.siteFetch.token
          ? 'SITE_FETCH_TOKEN is set, but SITE_FETCH_HOSTS is empty, so it is never sent. Set SITE_FETCH_HOSTS to the website\'s domain.'
          : "Add a firewall rule on the website's Vercel project (request header x-rankpilot-token equals a random secret: Bypass), then save the same secret here as SITE_FETCH_TOKEN (Sensitive) and the domain as SITE_FETCH_HOSTS. Steps: docs/ops/handoff-access.md.",
    },
    {
      id: 'G',
      title: 'Google results come from the free search chain',
      done: config.research.provider === 'free' && Boolean(freeSerp?.order.some((o) => o.configured)),
      detail:
        config.research.provider !== 'free'
          ? `SEO_RESEARCH_PROVIDER is ${config.research.provider}: set it to free, and set SERPER_API_KEY and SERPAPI_API_KEY (docs/free-stack.md).`
          : freeSerp?.order.some((o) => o.configured)
            ? `In order: ${freeSerp.order.map((o) => `${o.name} (${o.configured ? (o.restingUntil ? `resting: ${o.reason}` : 'ready') : `${o.missing} not set`})`).join(', ')}.`
            : 'No search service has its key: set SERPER_API_KEY and SERPAPI_API_KEY (docs/free-stack.md).',
    },
    {
      id: 'H',
      title: 'Bing Webmaster Tools reports who links to us',
      done: Boolean(config.backlinks.bingKey),
      detail: config.backlinks.bingKey ? 'BING_WEBMASTER_API_KEY is set; the sync runs weekly for each loop site.' : 'In Bing Webmaster Tools (signed in, site verified): Settings > API access > API key, then save it here as BING_WEBMASTER_API_KEY (Sensitive).',
    },
    {
      id: 'I',
      title: 'Competitor backlinks come from the Common Crawl web graph',
      done: Boolean(backlinks?.targets.competitors.length && backlinks.sources.find((s) => s.name === 'commoncrawl')?.lastRun),
      detail: !backlinks?.targets.competitors.length
        ? 'List the competitor domains (PUT /api/v1/backlinks/settings, or the Backlinks card), then run the "Backlinks (Common Crawl)" GitHub Action once.'
        : backlinks.sources.find((s) => s.name === 'commoncrawl')?.lastRun
          ? `Last import: ${new Date(backlinks.sources.find((s) => s.name === 'commoncrawl')!.lastRun!.at).toISOString()}.`
          : 'Add the repository secret RANKPILOT_API_KEY and the variable RANKPILOT_URL, then run the "Backlinks (Common Crawl)" GitHub Action once (it then runs monthly).',
    },
    {
      id: 'J',
      title: 'Keyword volumes come from Google (Keyword Planner)',
      done: Boolean(kwStore?.bySource.some((x) => x.source === 'import:keyword_planner' || x.source === 'googleads') || freeKw?.volumes.some((v) => v.name !== 'bing' && v.configured && !v.restingUntil)),
      detail: kwStore?.bySource.length
        ? `Stored: ${kwStore.bySource.map((x) => `${x.keywords} from ${x.source}`).join(', ')}. ${freeKw?.volumes.map((v) => `${v.name}: ${v.configured ? (v.restingUntil ? `resting (${v.reason})` : 'ready') : 'not set'}`).join(', ') ?? ''}.`
        : 'No volumes yet. Quickest: in Google Ads > Keyword Planner, download the keyword ideas for your topics and upload the file in the Keywords card. For it to run on its own: the Google Ads API (docs/ops/handoff-access.md, task 10).',
    },
    {
      id: 'K',
      title: 'The competitor analysis can find the pages that rank on Google',
      done: serp.configured,
      detail: serp.configured
        ? `On, via ${serp.label}: the top ${serp.topN} Google results for ${serp.market.location ?? serp.market.country} (${serp.market.language}) are compared with each analysed page (one search per page, kept for ${config.research.cacheTtlDaysSerp} days).${serp.provider === 'dataforseo' ? ' Check the account with npm run check:dataforseo.' : ' The free searches are shared with research runs (docs/free-stack.md).'}`
        : `${serp.reason ?? 'Off.'} Without it, only competitor URLs you paste are compared.`,
    },
  ];
  return {
    generatedAt: new Date().toISOString(),
    setup,
    access: { mode, apiKeys: config.auth.apiKeys.length, adminLogins: config.auth.adminLogins, you: { via: a.via, login: a.login } },
    database: { ok: Boolean(dbOk), latencyMs: Date.now() - dbStart },
    searchConsole: gsc,
    github,
    ai,
    schedule: { cronSecretConfigured: Boolean(config.auth.cronSecret), heartbeat: heartbeatPolicy() ? { repository: config.heartbeat.repository, branch: config.heartbeat.branch } : null, continuations: target ? 'available' : 'unavailable', lastTick: tick ? { ...(tick.value ?? {}), recordedAt: tick.updatedAt } : null },
    jobs,
    approvals: { pending: approvals },
    free: { ai: freeAi, search: freeSerp, backlinks, keywords: freeKw ? { ...freeKw, stored: kwStore } : null },
    discovery: {
      inventories: (inventories as { siteUrl: string; lastRunAt?: Date; summary?: Record<string, number>; quota?: { day: string; used: number } }[]).map((i) => ({ siteUrl: i.siteUrl, lastRunAt: i.lastRunAt ?? null, total: i.summary?.total ?? 0, inspected: i.summary?.inspected ?? 0, quotaToday: i.quota?.day === new Date().toISOString().slice(0, 10) ? i.quota.used : 0 })),
      opportunities: Object.fromEntries((opportunities as { _id: string; n: number }[]).map((o) => [o._id, o.n])),
      previewBypassConfigured: Boolean(config.preview.bypassSecret),
      siteFetchTokenConfigured: Boolean(config.siteFetch.token && config.siteFetch.hosts.length),
    },
    loops: (loops as { siteUrl: string; enabled: boolean; nextRunAt: Date | null; github: unknown; autoMerge: boolean; previewCheck?: boolean; discovery?: boolean }[]).map((l) => ({ siteUrl: l.siteUrl, enabled: l.enabled, nextRunAt: l.nextRunAt, repository: (l.github as { repo?: string } | null)?.repo ?? null, autoMerge: l.autoMerge, previewCheck: l.previewCheck !== false, discovery: l.discovery !== false })),
    dataPolicy: {
      aiEgress: config.privacy.aiEgress,
      aiCodeEdits: config.privacy.aiCodeEdits,
      removedFromPrompts: ['credentials and tokens', 'e-mail addresses', 'phone numbers', 'Search Console figures (impressions, clicks, position, CTR)'],
      humanApproval: 'Proposed text with a price, a listing count, a RERA number or status, a distance, a return or a possession date is never published until a person approves it.',
      ledger: egress,
      outbound: [
        { name: 'Your website', when: 'audits and re-audits fetch your public pages', enabled: true },
        { name: 'Google Search Console', when: 'read-only (webmasters.readonly) syncs and impact checks', enabled: Boolean(g.configured) },
        { name: 'GitHub', when: 'pull requests on the repository you chose', enabled: Boolean(github.configured) },
        ...(ai.provider === 'chain'
          ? [...new Set((freeAi?.roles ?? []).flatMap((r) => r.entries.filter((e) => e.usable).map((e) => e.brand)))].map((b) => ({ name: `AI service: ${b}${b === 'ollama' ? ' (your own computer)' : ''}`, when: 'only when a run asks for AI, and only when the services before it in the chain are at their limits; page text, never source code unless AI_CODE_EDITS=true', enabled: config.privacy.aiEgress }))
          : [{ name: `AI provider (${ai.provider})`, when: 'only when a run asks for AI; page text, never source code unless AI_CODE_EDITS=true', enabled: ai.provider !== 'mock' && config.privacy.aiEgress }]),
        { name: 'Firecrawl', when: 'fallback page fetching', enabled: Boolean(config.firecrawl.apiKey && config.extraction.enableFirecrawl) },
        { name: 'DataForSEO', when: 'keyword research module, and Google results for the competitor analysis when its login is set (the keyword and market are sent)', enabled: serp.provider === 'dataforseo' || config.research.provider === 'dataforseo' },
        ...(freeSerp?.order ?? []).map((o) => ({ name: `Search results: ${o.name}`, when: 'research runs and the competitor analysis: the keyword (and the country) is sent', enabled: o.configured && (config.research.provider === 'free' || (serp.provider === 'free' && serp.services.includes(o.name as never))) })),
        ...(freeKw?.volumes ?? []).filter((v) => v.name !== 'bing').map((v) => ({ name: `Keyword volumes: ${v.name}`, when: 'research runs: the keywords without a stored volume (and the country) are sent', enabled: config.research.provider === 'free' && v.configured })),
        ...(freeKw?.ideas ?? []).filter((v) => v.name === 'google_suggest' || v.name === 'ddg_suggest').map((v) => ({ name: `Keyword ideas: ${v.name === 'google_suggest' ? 'Google autocomplete' : 'DuckDuckGo autocomplete'}`, when: 'research runs: the seed keywords are sent, one short query at a time', enabled: config.research.provider === 'free' })),
        { name: 'Bing Webmaster Tools', when: "weekly: reads who links to our site (our site's address is sent); in research runs, keywords without a Google volume are sent", enabled: Boolean(config.backlinks.bingKey) },
        { name: 'Pages that link to us', when: 'daily re-check: reads each known linking page once (nothing is sent)', enabled: Boolean(backlinks?.held.links && Object.keys(backlinks.held.links).length) },
        { name: 'Competitor websites', when: 'the competitor analysis reads the public pages that rank, and any you paste (robots.txt respected; only headings, counts and markup types are kept)', enabled: true },
        { name: 'PageSpeed Insights', when: 'Core Web Vitals in audits', enabled: config.audit.psiEnabled },
        { name: "Your website's listings feed", when: 'reads the public feed to count listings for proposed pages (nothing is sent)', enabled: (loops as { siteUrl: string }[]).some((l) => /homzrealtor\.com/i.test(l.siteUrl)) },
        { name: 'GitHub Actions (public keys)', when: "reads GitHub's published signing keys to check a heartbeat's token (nothing is sent)", enabled: Boolean(heartbeatPolicy()) },
        { name: "Your website's preview deployments", when: 'before an automatic merge, reads the changed pages on the preview (the bypass secret is sent only to allowed preview hosts)', enabled: (loops as { autoMerge?: boolean }[]).some((l) => l.autoMerge) },
      ],
    },
    runtime: { vercel: config.runtime.onVercel, environment: config.runtime.vercelEnv ?? config.env },
    actions,
  };
}
