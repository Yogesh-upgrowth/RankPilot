import { config } from '../../../config';
import { ServiceUnavailableError } from '../../../shared/errors';
import { DataForSeoCompetitorProvider, DataForSeoKeywordProvider, DataForSeoSerpProvider } from './dataForSeoProvider';
import { FreeKeywordChain } from './freeKeywords';
import { FreeSerpChain } from './freeSerp';
import type { ResearchProviders } from './interfaces';
import { MockCompetitorProvider, MockKeywordProvider, MockSerpProvider } from './mockProvider';
import { SearchConsoleProvider } from './searchConsoleProvider';

export interface ProviderContext {
  targetDomain: string;
  competitors: string[];
  seeds: string[];
  useSearchConsole: boolean;
}

export function providerStatus() {
  const d = config.research.dataforseo;
  return {
    selected: config.research.provider,
    dataforseoConfigured: Boolean(d.username && d.password),
    freeSerpConfigured: new FreeSerpChain().configured(),
    freeKeywordSources: config.research.keywords.chain,
    searchConsoleConfigured: SearchConsoleProvider.isConfigured(),
  };
}

/**
 * Chooses providers from configuration. Paid providers are opt-in: `dataforseo` is only built when explicitly
 * selected AND credentials exist; otherwise the request fails fast with a clear message instead of silently
 * falling back to synthetic data (which could be mistaken for real data).
 */
export function createProviders(ctx: ProviderContext, overrides?: ResearchProviders): ResearchProviders {
  if (overrides) return overrides;
  let base: ResearchProviders;

  switch (config.research.provider) {
    case 'dataforseo': {
      const d = config.research.dataforseo;
      if (!d.username || !d.password) {
        throw new ServiceUnavailableError('SEO_RESEARCH_PROVIDER=dataforseo but DATAFORSEO_USERNAME / DATAFORSEO_PASSWORD are not set. Configure them or use SEO_RESEARCH_PROVIDER=mock.');
      }
      base = { keyword: new DataForSeoKeywordProvider(), serp: new DataForSeoSerpProvider(), competitor: new DataForSeoCompetitorProvider() };
      break;
    }
    case 'free': {
      // ₹0: Google results from the free search chain; keyword volumes and ideas from the free keyword chain (uploaded
      // Keyword Planner exports, Google Ads API, free credits, Bing, autocomplete). A keyword no source answers stays null.
      const serp = new FreeSerpChain();
      if (!serp.configured()) throw new ServiceUnavailableError('SEO_RESEARCH_PROVIDER=free but no search-results service is set: set SERPER_API_KEY, SERPAPI_API_KEY or SEARXNG_URL (docs/free-stack.md).');
      base = { serp, keyword: new FreeKeywordChain() };
      break;
    }
    case 'mock':
    default: {
      const opts = { domains: [ctx.targetDomain, ...ctx.competitors], seeds: ctx.seeds };
      base = { keyword: new MockKeywordProvider(), serp: new MockSerpProvider(opts), competitor: new MockCompetitorProvider(opts) };
    }
  }

  // First-party Search Console data is independent of the keyword provider and only used when authorised + requested.
  if (ctx.useSearchConsole && SearchConsoleProvider.isConfigured()) base.ownedSite = new SearchConsoleProvider();
  return base;
}
