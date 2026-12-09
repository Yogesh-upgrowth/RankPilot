import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { config } from '../../../src/config';
import { competitorSerpStatus, createCompetitorSerp } from '../../../src/modules/competitor-benchmark/services/serpSource';
import { MemoryCacheStore, UsageTracker } from '../../../src/modules/seo-research/providers/instrument';

const saved = {
  provider: config.competitors.serpProvider,
  research: config.research.provider,
  dfs: { ...config.research.dataforseo },
  serp: { ...config.research.serp, chain: [...config.research.serp.chain] },
};
const deps = () => ({ tracker: new UsageTracker(), cache: new MemoryCacheStore(), maxSerpRequests: 5 });

function set(o: { provider?: 'auto' | 'dataforseo' | 'free' | 'off'; dataforseo?: boolean; serper?: boolean; serpapi?: boolean; searxng?: boolean; brave?: boolean; chain?: string[] }) {
  config.competitors.serpProvider = o.provider ?? 'auto';
  config.research.provider = 'free';
  config.research.dataforseo.username = o.dataforseo ? 'login' : undefined;
  config.research.dataforseo.password = o.dataforseo ? 'secret' : undefined;
  config.research.serp.serperKey = o.serper ? 'k1' : undefined;
  config.research.serp.serpapiKey = o.serpapi ? 'k2' : undefined;
  config.research.serp.searxngUrl = o.searxng ? 'https://searx.example' : undefined;
  config.research.serp.braveKey = o.brave ? 'k3' : undefined;
  config.research.serp.chain = o.chain ?? ['serper', 'serpapi', 'searxng'];
}

describe('competitor discovery: where the Google results come from', () => {
  beforeEach(() => set({}));
  afterEach(() => {
    config.competitors.serpProvider = saved.provider;
    config.research.provider = saved.research;
    Object.assign(config.research.dataforseo, saved.dfs);
    Object.assign(config.research.serp, saved.serp);
  });

  it('on the free stack, prefers the free chain even when a DataForSEO login exists (its credit is for keyword volumes)', () => {
    set({ dataforseo: true, serper: true });
    expect(competitorSerpStatus()).toMatchObject({ provider: 'free', services: ['serper'] });
  });

  it('uses DataForSEO when someone chose to pay for it, when it is forced, or when no free service is set up', () => {
    set({ dataforseo: true, serper: true });
    config.research.provider = 'dataforseo';
    expect(competitorSerpStatus()).toMatchObject({ provider: 'dataforseo', configured: true, services: ['dataforseo'], label: 'DataForSEO', reason: null });
    expect(createCompetitorSerp(deps())?.name).toBe('dataforseo');
    config.research.provider = saved.research;

    set({ provider: 'dataforseo', dataforseo: true, serper: true });
    expect(competitorSerpStatus().provider).toBe('dataforseo');

    set({ dataforseo: true });
    expect(competitorSerpStatus().provider).toBe('dataforseo');
  });

  it('uses the free search chain when only Serper or SerpAPI keys are set, in SERP_CHAIN order', () => {
    set({ serper: true });
    expect(competitorSerpStatus()).toMatchObject({ provider: 'free', configured: true, services: ['serper'], label: 'Serper' });
    expect(createCompetitorSerp(deps())?.name).toBe('free');

    set({ serper: true, serpapi: true, chain: ['serpapi', 'serper'] });
    expect(competitorSerpStatus()).toMatchObject({ provider: 'free', services: ['serpapi', 'serper'], label: 'SerpAPI, then Serper' });
  });

  it('COMPETITOR_SERP_PROVIDER=free uses the free chain even when DataForSEO is set', () => {
    set({ provider: 'free', dataforseo: true, searxng: true });
    expect(competitorSerpStatus()).toMatchObject({ provider: 'free', services: ['searxng'] });
  });

  it('never lets Brave Search stand in for Google', () => {
    set({ brave: true, chain: ['brave', 'serper'] });
    const s = competitorSerpStatus();
    expect(s.configured).toBe(false);
    expect(s.provider).toBeNull();
    expect(createCompetitorSerp(deps())).toBeNull();
  });

  it('with no service it is off, says how to turn it on, and builds nothing (never the mock)', () => {
    const s = competitorSerpStatus();
    expect(s).toMatchObject({ provider: null, configured: false, services: [], label: null });
    expect(s.reason).toMatch(/SERPER_API_KEY or SERPAPI_API_KEY \(free/);
    expect(s.reason).toMatch(/Only the competitor URLs you paste|only the competitor URLs you paste/);
    expect(createCompetitorSerp(deps())).toBeNull();
  });

  it('explicit choices that cannot be met are off with the specific reason', () => {
    set({ provider: 'dataforseo', serper: true });
    expect(competitorSerpStatus()).toMatchObject({ configured: false });
    expect(competitorSerpStatus().reason).toMatch(/COMPETITOR_SERP_PROVIDER=dataforseo/);

    set({ provider: 'free', dataforseo: true });
    expect(competitorSerpStatus().reason).toMatch(/COMPETITOR_SERP_PROVIDER=free/);

    set({ provider: 'off', dataforseo: true, serper: true });
    expect(competitorSerpStatus()).toMatchObject({ configured: false, provider: null });
    expect(competitorSerpStatus().reason).toMatch(/turned off/);
  });
});
