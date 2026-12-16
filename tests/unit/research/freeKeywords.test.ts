import { afterAll, beforeEach, describe, expect, it } from 'vitest';
import { config } from '../../../src/config';
import { createProviders } from '../../../src/modules/seo-research/providers/factory';
import { bingMonthly, buildVolumeSource, FreeKeywordChain, freeKeywordDeps, freeKeywordStatus, keywordRestMs, kwKey, resetAdsToken, SuggestSource, type VolumeSourceName } from '../../../src/modules/seo-research/providers/freeKeywords';
import type { FetchLike } from '../../../src/modules/seo-research/providers/http';
import { ProviderError } from '../../../src/modules/seo-research/providers/interfaces';
import { calibrate, combine, compare, parseKeywordExport, parseVolumeCell, tailOf } from '../../../src/modules/seo-research/services/keywordVolumes';
import { resetServiceHealth, restingUntil } from '../../../src/shared/quota/serviceHealth';

const target = { country: 'IN', language: 'en' };
const at = '2026-12-01T00:00:00.000Z';
const obs = (source: string, value: number | null, low: number | null = null, high: number | null = null) => ({ source, value, low, high, measuredAt: at });

describe('tail, comparing and combining figures', () => {
  it('labels short, medium and long tail (questions count as long)', () => {
    expect(tailOf('flats pune')).toBe('short');
    // filler words and the number of "2 bhk" do not make a search more specific
    expect(tailOf('flats in wakad')).toBe('short');
    expect(tailOf('2 bhk wakad')).toBe('short');
    expect(tailOf('2 bhk flats in wakad')).toBe('medium');
    expect(tailOf('flats in wakad for rent')).toBe('medium');
    expect(tailOf('2 bhk flats in wakad pune')).toBe('long');
    expect(tailOf('is wakad safe')).toBe('long');
  });

  it('treats Keyword Planner buckets 1.5x apart as the same figure', () => {
    expect(compare(obs('googleads', 1000), obs('dataforseo', 1300))).toBe('agree');
    expect(compare(obs('googleads', 1000), obs('import:keyword_planner', null, 1000, 10000))).toBe('agree');
    expect(compare(obs('googleads', 1000), obs('apify', 2500))).toBe('close');
    expect(compare(obs('googleads', 1000), obs('apify', 9000))).toBe('disagree');
  });

  it("uses Google's figure and says when a second source confirms it", () => {
    const r = combine([obs('dataforseo', 1300), obs('googleads', 1000)], 88);
    expect(r).toMatchObject({ searchVolume: 1000, source: 'googleads', volume: { kind: 'measured', agreement: 'agree' } });
    expect(r.volume.detail).toContain('confirmed by DataForSEO');
  });

  it('an uploaded Keyword Planner export comes first; an exact Google figure beats a range, which then confirms it', () => {
    expect(combine([obs('dataforseo', 4000), obs('import:keyword_planner', 3600)], 88)).toMatchObject({ searchVolume: 3600, source: 'import:keyword_planner' });
    const r = combine([obs('googleads', 4000), obs('import:keyword_planner', null, 1000, 10000)], 88);
    expect(r).toMatchObject({ searchVolume: 4000, source: 'googleads', volume: { kind: 'measured', agreement: 'agree' } });
    expect(combine([obs('import:keyword_planner', null, 1000, 10000)], 88)).toMatchObject({ searchVolume: 3162, volume: { kind: 'range', low: 1000, high: 10000 } });
  });

  it('reports a disagreement instead of averaging it away', () => {
    const r = combine([obs('googleads', 500), obs('apify', 20000)], 88);
    expect(r.volume.agreement).toBe('disagree');
    expect(r.searchVolume).toBe(500);
    expect(r.volume.detail).toMatch(/disagree/i);
  });

  it('Bing only: an estimate, clearly labelled; zero Bing searches is a range, not zero', () => {
    expect(combine([obs('bing', 12)], 88)).toMatchObject({ searchVolume: 1056, source: 'bing', volume: { kind: 'estimate', agreement: 'estimate_only' } });
    expect(combine([obs('bing', 0)], 88)).toMatchObject({ searchVolume: null, volume: { kind: 'estimate', low: 0, high: 88 } });
  });

  it('Bing is ignored when Google has a figure, but a far-off Bing figure is pointed out', () => {
    const r = combine([obs('googleads', 100), obs('bing', 200)], 88);
    expect(r.searchVolume).toBe(100);
    expect(r.volume.detail).toContain("Bing's figure");
  });

  it('no figure means null, never zero', () => {
    expect(combine([], 88)).toMatchObject({ searchVolume: null, source: null, volume: { kind: 'none', agreement: 'none' } });
    expect(combine([obs('googleads', null)], 88).volume.detail).toContain('no figure');
  });

  it('learns the Bing-to-Google ratio only from enough keywords that have both', () => {
    expect(calibrate([{ google: 1000, bing: 10 }], 88)).toEqual({ ratio: 88, pairs: 1, calibrated: false });
    const pairs = [60, 70, 80, 90, 100, 110, 120, 130].map((r) => ({ google: r * 10, bing: 10 }));
    expect(calibrate(pairs, 88)).toEqual({ ratio: 95, pairs: 8, calibrated: true });
  });
});

describe('keyword exports', () => {
  it('reads volume cells as numbers or ranges', () => {
    expect(parseVolumeCell('1,300')).toEqual({ value: 1300, low: null, high: null });
    expect(parseVolumeCell('1K – 10K')).toEqual({ value: null, low: 1000, high: 10000 });
    expect(parseVolumeCell('1.5k')).toEqual({ value: 1500, low: null, high: null });
    expect(parseVolumeCell('--')).toBeNull();
    expect(parseVolumeCell('abc')).toBeNull();
  });

  it("reads Keyword Planner's tab-separated export with its title lines and monthly columns", () => {
    const tsv = [
      'Keyword Stats 2026-12-01 at 10_00_00',
      'December 1, 2025 - November 30, 2026',
      'Keyword\tCurrency\tAvg. monthly searches\tThree month change\tCompetition\tCompetition (indexed value)\tTop of page bid (low range)\tSearches: Oct 2026\tSearches: Nov 2026',
      'flats in wakad\tINR\t1K – 10K\t0%\tHigh\t85\t12.50\t1K – 10K\t1K – 10K',
      '2 bhk flats in wakad\tINR\t880\t+22%\tHigh\t90\t15.00\t720\t1,000',
      '\tINR\t10\t\t\t\t\t\t',
    ].join('\n');
    const r = parseKeywordExport(tsv, 'import:keyword_planner');
    expect(r.skipped).toBe(1);
    expect(r.columns).toEqual({ keyword: 'Keyword', volume: 'Avg. monthly searches' });
    expect(r.rows[0]).toMatchObject({ keyword: 'flats in wakad', value: null, low: 1000, high: 10000, competition: 0.85, cpc: 12.5 });
    expect(r.rows[1]).toMatchObject({ keyword: '2 bhk flats in wakad', value: 880, monthly: [{ year: 2026, month: 10, searches: 720 }, { year: 2026, month: 11, searches: 1000 }] });
  });

  it('reads other tools (Semrush-style comma-separated) and refuses a file without the columns', () => {
    const r = parseKeywordExport('Keyword,Volume,Keyword Difficulty,CPC (USD)\nflats in baner,590,32,0.4', 'import:semrush');
    expect(r.rows[0]).toMatchObject({ keyword: 'flats in baner', value: 590, source: 'import:semrush' });
    expect(() => parseKeywordExport('a,b\n1,2', 'import:x')).toThrow(/Keyword/);
  });
});

// ------------------------------------------------------------------------------------------------ services
const saved = { kw: JSON.parse(JSON.stringify(config.research.keywords)), google: { ...config.research.google }, dfs: { ...config.research.dataforseo }, bing: config.backlinks.bingKey, provider: config.research.provider, serp: { ...config.research.serp }, deps: { ...freeKeywordDeps } };
type Seen = { url: string; method: string; headers: Record<string, string>; body?: string };
let seen: Seen[];
let answers: Record<string, (u: URL, body: any) => { status: number; body: unknown }>;
const fakeFetch: FetchLike = async (url, init) => {
  seen.push({ url, method: init.method, headers: init.headers, body: init.body });
  const u = new URL(url);
  const a = answers[u.host]?.(u, init.body ? JSON.parse(init.body) : null) ?? { status: 500, body: {} };
  return { ok: a.status < 400, status: a.status, text: async () => JSON.stringify(a.body) };
};
const http = { fetchImpl: fakeFetch, retries: 0 };

beforeEach(() => {
  resetServiceHealth();
  resetAdsToken();
  seen = [];
  answers = {};
  Object.assign(config.research.keywords, { chain: ['googleads', 'dataforseo', 'apify', 'bing'], ideasChain: ['googleads', 'google_suggest'], bingMax: 60, suggestMaxRequests: 6, googleAds: { customerId: '1234567890', loginCustomerId: undefined, refreshToken: 'rt', developerToken: 'dt', version: 'v26' }, apify: { token: 'ap', actor: 'pomlabs~keyword-search-volume' } });
  Object.assign(config.research.google, { clientId: 'cid', clientSecret: 'cs' });
  Object.assign(config.research.dataforseo, { username: 'u', password: 'p' });
  config.backlinks.bingKey = 'bk';
  freeKeywordDeps.build = (n: VolumeSourceName) => buildVolumeSource(n, http);
  freeKeywordDeps.suggest = (n) => new SuggestSource(n, http);
  freeKeywordDeps.sleep = async () => undefined;
  answers['oauth2.googleapis.com'] = () => ({ status: 200, body: { access_token: 'at', expires_in: 3600 } });
});
afterAll(() => {
  Object.assign(config.research.keywords, saved.kw);
  Object.assign(config.research.google, saved.google);
  Object.assign(config.research.dataforseo, saved.dfs);
  config.backlinks.bingKey = saved.bing;
  (config.research as any).provider = saved.provider;
  Object.assign(config.research.serp, saved.serp);
  Object.assign(freeKeywordDeps, saved.deps);
});

describe('each keyword service', () => {
  it("Google Ads API: India, English, Google Search; close variants share Google's figure; unknown keywords are answered with no figure", async () => {
    answers['googleads.googleapis.com'] = () => ({
      status: 200,
      body: { results: [{ text: 'flats in wakad', closeVariants: ['flat in wakad'], keywordMetrics: { avgMonthlySearches: '2400', competition: 'HIGH', competitionIndex: '84', lowTopOfPageBidMicros: '12500000', monthlySearchVolumes: [{ year: '2026', month: 'NOVEMBER', monthlySearches: '2900' }, { year: '2026', month: 'OCTOBER', monthlySearches: '1900' }] } }] },
    });
    const rows = await buildVolumeSource('googleads', http).volumes(['flats in wakad', 'flat in wakad', 'zzqq wakad'], target);
    expect(seen[0]!.url).toBe('https://oauth2.googleapis.com/token');
    const call = seen[1]!;
    expect(call.url).toBe('https://googleads.googleapis.com/v26/customers/1234567890:generateKeywordHistoricalMetrics');
    expect(call.headers.authorization).toBe('Bearer at');
    expect(call.headers['login-customer-id']).toBeUndefined();
    expect(JSON.parse(call.body!)).toMatchObject({ language: 'languageConstants/1000', geoTargetConstants: ['geoTargetConstants/2356'], keywordPlanNetwork: 'GOOGLE_SEARCH' });
    expect(rows).toEqual([
      expect.objectContaining({ keyword: 'flats in wakad', source: 'googleads', value: 2400, competition: 0.84, cpc: 12.5, monthly: [{ year: 2026, month: 10, searches: 1900 }, { year: 2026, month: 11, searches: 2900 }] }),
      expect.objectContaining({ keyword: 'flat in wakad', value: 2400 }),
      expect.objectContaining({ keyword: 'zzqq wakad', value: null }),
    ]);
  });

  it('Google Ads API: a refused refresh token and missing Basic access rest it for hours', async () => {
    answers['oauth2.googleapis.com'] = () => ({ status: 400, body: { error: 'invalid_grant' } });
    await expect(buildVolumeSource('googleads', http).volumes(['a b'], target)).rejects.toMatchObject({ status: 401 });
    expect(keywordRestMs('googleads', new ProviderError('x', 'googleads', false, 403)).reason).toMatch(/Basic access/);
  });

  it('DataForSEO: a used-up free credit is reported as 402', async () => {
    answers['api.dataforseo.com'] = () => ({ status: 200, body: { status_code: 20000, tasks: [{ status_code: 40200, status_message: 'Payment Required.' }] } });
    await expect(buildVolumeSource('dataforseo', http).volumes(['flats in wakad'], target)).rejects.toMatchObject({ status: 402 });
    answers['api.dataforseo.com'] = () => ({ status: 200, body: { status_code: 20000, tasks: [{ status_code: 20000, result: [{ keyword: 'flats in wakad', search_volume: 2400, cpc: 0.2, competition_index: 70, monthly_searches: [{ year: 2026, month: 11, search_volume: 2900 }] }] }] } });
    expect(await buildVolumeSource('dataforseo', http).volumes(['flats in wakad'], target)).toEqual([expect.objectContaining({ keyword: 'flats in wakad', source: 'dataforseo', value: 2400, competition: 0.7 })]);
  });

  it('Apify: runs the Actor synchronously; "no data" rows have no figure; used-up credit rests until next month', async () => {
    answers['api.apify.com'] = () => ({ status: 200, body: [{ keyword: 'flats in wakad', searchVolume: 2400, competitionIndex: 80, hasData: true }, { keyword: 'zzqq', searchVolume: 0, hasData: false }] });
    const rows = await buildVolumeSource('apify', http).volumes(['flats in wakad', 'zzqq'], target);
    expect(seen[0]!.url).toBe('https://api.apify.com/v2/acts/pomlabs~keyword-search-volume/run-sync-get-dataset-items?timeout=120');
    expect(seen[0]!.headers.authorization).toBe('Bearer ap');
    expect(JSON.parse(seen[0]!.body!)).toEqual({ keywords: ['flats in wakad', 'zzqq'], country: 'IN' });
    expect(rows.map((r) => [r.keyword, r.value])).toEqual([['flats in wakad', 2400], ['zzqq', null]]);
    const now = Date.UTC(2026, 11, 20);
    expect(keywordRestMs('apify', new ProviderError('x', 'apify', false, 402), now).restMs).toBe(Date.UTC(2027, 0, 1) - now);
  });

  it("Bing: weekly impressions become a month's searches", () => {
    const week = 7 * 86_400_000;
    const rows = [0, 1, 2, 3].map((i) => ({ Impressions: 70, Date: `/Date(${Date.UTC(2026, 9, 4) + i * week})/` }));
    expect(bingMonthly(rows)).toBe(304);
    expect(bingMonthly([])).toBe(0);
  });
});

describe('the chain', () => {
  it('asks Google sources first, moves on when one is out of credit, and uses Bing only for what Google could not answer', async () => {
    answers['googleads.googleapis.com'] = () => ({ status: 403, body: {} });
    answers['api.dataforseo.com'] = () => ({ status: 200, body: { status_code: 20000, tasks: [{ status_code: 40200, status_message: 'Payment Required.' }] } });
    answers['api.apify.com'] = (_u, b) => ({ status: 200, body: (b.keywords as string[]).filter((k) => k !== 'very rare long keyword here').map((k) => ({ keyword: k, searchVolume: 1000, hasData: true })) });
    answers['ssl.bing.com'] = () => ({ status: 200, body: { d: [{ Query: 'x', Impressions: 7, Date: '/Date(1790000000000)/' }, { Query: 'x', Impressions: 7, Date: `/Date(${1790000000000 + 7 * 86_400_000})/` }] } });
    const chain = new FreeKeywordChain();
    const res = await chain.getKeywordMetrics(['Flats in Wakad', 'very rare long keyword here'], { target });
    expect(res[0]).toMatchObject({ keyword: 'Flats in Wakad', searchVolume: 1000, source: 'apify', tail: 'short', volume: { kind: 'measured', agreement: 'single' } });
    expect(res[1]).toMatchObject({ source: 'bing', tail: 'long', volume: { kind: 'estimate' } });
    expect(await restingUntil(kwKey('googleads'))).toMatchObject({ reason: expect.stringMatching(/Basic access/) });
    expect(await restingUntil(kwKey('dataforseo'))).toMatchObject({ reason: 'credit used up' });
    expect(chain.notes.join(' ')).toMatch(/googleads.*dataforseo/);
    // a resting service is not asked again
    seen = [];
    await new FreeKeywordChain().getKeywordMetrics(['flats in baner'], { target });
    expect(seen.some((s) => s.url.includes('googleads') || s.url.includes('dataforseo'))).toBe(false);
  });

  it('ideas: Google Ads ideas first (with their figures), then autocomplete; each labelled question, long tail or related', async () => {
    answers['googleads.googleapis.com'] = () => ({ status: 200, body: { results: [{ text: 'flats in wakad pune for rent', keywordIdeaMetrics: { avgMonthlySearches: '320' } }] } });
    answers['suggestqueries.google.com'] = (u) => ({ status: 200, body: [u.searchParams.get('q'), [`${u.searchParams.get('q')} price`, 'is wakad a good place to live']] });
    const chain = new FreeKeywordChain();
    const ideas = await chain.getKeywordSuggestions({ seeds: ['flats in wakad'], target, limit: 5 });
    expect(seen.find((s) => s.url.includes('generateKeywordIdeas'))).toBeTruthy();
    expect(ideas[0]).toMatchObject({ keyword: 'flats in wakad pune for rent', source: 'googleads', kind: 'long_tail' });
    expect(ideas.find((i) => i.keyword === 'is wakad a good place to live')).toMatchObject({ source: 'google_suggest', kind: 'question' });
    expect(ideas.length).toBeLessThanOrEqual(5);
    const sug = new URL(seen.find((s) => s.url.includes('suggestqueries'))!.url);
    expect(Object.fromEntries(sug.searchParams)).toMatchObject({ client: 'firefox', hl: 'en', gl: 'in' });
  });

  it('is used for SEO_RESEARCH_PROVIDER=free and reports its services without calling them', async () => {
    (config.research as any).provider = 'free';
    config.research.serp.serperKey = 'sk';
    expect(createProviders({ targetDomain: 'homzrealtor.com', competitors: [], seeds: [], useSearchConsole: false }).keyword).toBeInstanceOf(FreeKeywordChain);
    config.research.keywords.apify.token = undefined;
    const st = await freeKeywordStatus();
    expect(st.volumes.map((v) => [v.name, v.configured])).toEqual([['googleads', true], ['dataforseo', true], ['apify', false], ['bing', true]]);
    expect(st.volumes.find((v) => v.name === 'apify')!.missing).toBe('APIFY_TOKEN');
    expect(seen).toEqual([]);
  });
});
