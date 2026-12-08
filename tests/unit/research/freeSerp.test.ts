import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { config } from '../../../src/config';
import { createProviders } from '../../../src/modules/seo-research/providers/factory';
import { buildFreeSerp, FreeSerpChain, freeSerpDeps, freeSerpStatus, searxngTarget, type FreeSerpName } from '../../../src/modules/seo-research/providers/freeSerp';
import type { FetchLike } from '../../../src/modules/seo-research/providers/http';
import { ProviderError } from '../../../src/modules/seo-research/providers/interfaces';
import { resetServiceHealth, restingUntil } from '../../../src/shared/quota/serviceHealth';

const req = { keyword: 'flats in wakad', target: { country: 'IN', language: 'en' }, depth: 10 };
const saved = { serp: { ...config.research.serp }, provider: config.research.provider, build: freeSerpDeps.build };
type Seen = { url: string; method: string; headers: Record<string, string>; body?: string };
let seen: Seen[];
let answers: Record<string, () => { status: number; body: unknown }>;

const fakeFetch: FetchLike = async (url, init) => {
  seen.push({ url, method: init.method, headers: init.headers, body: init.body });
  const host = new URL(url).host;
  const a = answers[host]?.() ?? { status: 500, body: {} };
  return { ok: a.status < 400, status: a.status, text: async () => JSON.stringify(a.body) };
};

beforeEach(() => {
  resetServiceHealth();
  seen = [];
  answers = {};
  Object.assign(config.research.serp, { chain: ['serper', 'serpapi', 'searxng'], serperKey: 'sk', serpapiKey: 'ak', searxngUrl: 'https://rankpilot:pa%40ss@home.example.org/searxng', braveKey: undefined, searxngEngines: 'google', crossCheckEvery: 0 });
  freeSerpDeps.build = (n: FreeSerpName) => buildFreeSerp(n, { fetchImpl: fakeFetch, retries: 0 });
});
afterAll(() => {
  Object.assign(config.research.serp, saved.serp);
  (config.research as any).provider = saved.provider;
  freeSerpDeps.build = saved.build;
});

const serperBody = {
  organic: [
    { title: 'Flats in Wakad', link: 'https://www.99acres.com/flats-in-wakad', snippet: '1,200 flats', position: 1 },
    { title: 'Wakad homes', link: 'https://homzrealtor.com/wakad', snippet: null, position: 2 },
    { title: 'bad', link: 'javascript:alert(1)', position: 3 },
  ],
  peopleAlsoAsk: [{ question: 'Is Wakad a good area?' }],
  relatedSearches: [{ query: '2 bhk wakad' }],
  answerBox: { title: 'Wakad', link: 'https://en.wikipedia.org/wiki/Wakad', snippet: 'Wakad is a suburb' },
};

describe('each free service', () => {
  it('Serper: Indian Google results with questions, related searches and the answer box', async () => {
    answers['google.serper.dev'] = () => ({ status: 200, body: serperBody });
    const r = await buildFreeSerp('serper', { fetchImpl: fakeFetch }).getSearchResults(req);
    expect(seen[0]).toMatchObject({ url: 'https://google.serper.dev/search', method: 'POST' });
    expect(seen[0]!.headers['X-API-KEY']).toBe('sk');
    expect(JSON.parse(seen[0]!.body!)).toMatchObject({ q: 'flats in wakad', gl: 'in', hl: 'en' });
    expect(r.results.map((x) => [x.position, x.domain])).toEqual([
      [1, '99acres.com'],
      [2, 'homzrealtor.com'],
    ]);
    expect(r).toMatchObject({ source: 'serper', searchEngine: 'google', relatedQuestions: ['Is Wakad a good area?'], relatedSearches: ['2 bhk wakad'] });
    expect(r.featuredSnippet!.url).toBe('https://en.wikipedia.org/wiki/Wakad');
  });

  it('SerpApi: google.co.in, and "run out of searches" counts as a limit', async () => {
    answers['serpapi.com'] = () => ({ status: 200, body: { organic_results: [{ position: 1, title: 'A', link: 'https://a.in/x', snippet: 's' }], related_questions: [{ question: 'q?' }], related_searches: [{ query: 'r' }] } });
    const p = buildFreeSerp('serpapi', { fetchImpl: fakeFetch });
    const r = await p.getSearchResults(req);
    const u = new URL(seen[0]!.url);
    expect(u.pathname).toBe('/search.json');
    expect(Object.fromEntries(u.searchParams)).toMatchObject({ engine: 'google', gl: 'in', hl: 'en', google_domain: 'google.co.in', api_key: 'ak' });
    expect(r).toMatchObject({ source: 'serpapi', relatedQuestions: ['q?'], relatedSearches: ['r'] });
    answers['serpapi.com'] = () => ({ status: 200, body: { error: 'Your account has run out of searches.' } });
    await expect(p.getSearchResults(req)).rejects.toMatchObject({ status: 429 });
    answers['serpapi.com'] = () => ({ status: 200, body: { error: "Google hasn't returned any results for this query." } });
    expect((await p.getSearchResults(req)).results).toEqual([]);
  });

  it('SearXNG: password from the address sent as Basic auth, JSON format, Google only; a blocked engine is a limit', async () => {
    expect(searxngTarget('https://rankpilot:pa%40ss@home.example.org/searxng/')).toEqual({ base: 'https://home.example.org/searxng', headers: { authorization: `Basic ${Buffer.from('rankpilot:pa@ss').toString('base64')}` } });
    answers['home.example.org'] = () => ({ status: 200, body: { results: [{ title: 'T', url: 'https://t.in/', content: 'c', positions: [1] }], suggestions: ['s'] } });
    const p = buildFreeSerp('searxng', { fetchImpl: fakeFetch });
    const r = await p.getSearchResults(req);
    const u = new URL(seen[0]!.url);
    expect(u.pathname).toBe('/searxng/search');
    expect(u.username).toBe('');
    expect(Object.fromEntries(u.searchParams)).toMatchObject({ format: 'json', engines: 'google', language: 'en-IN' });
    expect(seen[0]!.headers.authorization).toMatch(/^Basic /);
    expect(r).toMatchObject({ source: 'searxng', relatedSearches: ['s'] });
    answers['home.example.org'] = () => ({ status: 200, body: { results: [], unresponsive_engines: [['google', 'CAPTCHA']] } });
    await expect(p.getSearchResults(req)).rejects.toMatchObject({ status: 429 });
  });

  it('Brave: its own index, labelled as such', async () => {
    config.research.serp.braveKey = 'bk';
    answers['api.search.brave.com'] = () => ({ status: 200, body: { web: { results: [{ title: 'B', url: 'https://b.in/', description: 'd' }] } } });
    const r = await buildFreeSerp('brave', { fetchImpl: fakeFetch }).getSearchResults(req);
    expect(seen[0]!.headers['X-Subscription-Token']).toBe('bk');
    expect(r).toMatchObject({ source: 'brave', searchEngine: 'brave' });
  });
});

describe('the chain', () => {
  it('uses the first service; when it is out of searches it rests and the next one answers', async () => {
    answers['google.serper.dev'] = () => ({ status: 403, body: { message: 'Not enough credits' } });
    answers['serpapi.com'] = () => ({ status: 200, body: { organic_results: [{ position: 1, title: 'A', link: 'https://a.in/', snippet: 's' }] } });
    const chain = new FreeSerpChain();
    expect((await chain.getSearchResults(req)).source).toBe('serpapi');
    expect((await restingUntil('serp:serper'))!.reason).toBe('key rejected or credits used up');
    seen = [];
    expect((await chain.getSearchResults(req)).source).toBe('serpapi');
    expect(seen.map((s) => new URL(s.url).host)).toEqual(['serpapi.com']);
  });

  it('skips services without a key, and says what is missing when nothing can answer', async () => {
    config.research.serp.serperKey = undefined;
    answers['serpapi.com'] = () => ({ status: 429, body: {} });
    answers['home.example.org'] = () => ({ status: 503, body: {} });
    const err = (await new FreeSerpChain().getSearchResults(req).catch((e) => e)) as ProviderError;
    expect(err).toBeInstanceOf(ProviderError);
    expect(err.message).toMatch(/serper: SERPER_API_KEY is not set; serpapi: out of free searches or rate-limited; searxng: unreachable or failed/);
  });

  it('is what SEO_RESEARCH_PROVIDER=free builds, with the free keyword chain beside it (volumes from Google sources or null, never invented)', () => {
    (config.research as any).provider = 'free';
    const p = createProviders({ targetDomain: 'homzrealtor.com', competitors: [], seeds: [], useSearchConsole: false });
    expect(p.serp!.name).toBe('free');
    expect(p.keyword!.name).toBe('free');
    expect(p.keyword!.cacheable).toBe(false);
    Object.assign(config.research.serp, { serperKey: undefined, serpapiKey: undefined, searxngUrl: undefined });
    expect(() => createProviders({ targetDomain: 'x.com', competitors: [], seeds: [], useSearchConsole: false })).toThrow(/SERPER_API_KEY/);
  });

  it('cross-checks one search in SERP_CROSSCHECK_EVERY with a second service, without failing the search', async () => {
    config.research.serp.crossCheckEvery = 1;
    answers['google.serper.dev'] = () => ({ status: 200, body: serperBody });
    answers['serpapi.com'] = () => ({ status: 500, body: {} });
    answers['home.example.org'] = () => ({ status: 200, body: { results: [{ title: 'A', url: 'https://www.99acres.com/x', content: '' }, { title: 'B', url: 'https://homzrealtor.com/y', content: '' }] } });
    const r = await new FreeSerpChain().getSearchResults(req);
    expect(r.source).toBe('serper');
    // serper answered; serpapi was asked for the cross-check, failed (and rests), searxng was not asked again for it
    expect(seen.map((s) => new URL(s.url).host)).toEqual(['google.serper.dev', 'serpapi.com']);
    expect(await restingUntil('serp:serpapi')).not.toBeNull();
    config.research.serp.crossCheckEvery = 0;
  });

  it('reports order, missing keys and rests for the status page', async () => {
    config.research.serp.serpapiKey = undefined;
    answers['google.serper.dev'] = () => ({ status: 429, body: {} });
    answers['home.example.org'] = () => ({ status: 200, body: { results: [{ title: 'T', url: 'https://t.in/' }] } });
    await new FreeSerpChain().getSearchResults(req);
    const s = await freeSerpStatus();
    expect(s.order.map((o) => [o.name, o.configured, o.missing])).toEqual([
      ['serper', true, null],
      ['serpapi', false, 'SERPAPI_API_KEY'],
      ['searxng', true, null],
    ]);
    expect(s.order[0]!.restingUntil).not.toBeNull();
  });
});
