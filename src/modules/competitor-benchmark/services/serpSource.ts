import { config } from '../../../config';
import { DataForSeoSerpProvider } from '../../seo-research/providers/dataForSeoProvider';
import { instrumentProviders, type CacheStore, type UsageTracker } from '../../seo-research/providers/instrument';
import type { SerpProvider } from '../../seo-research/providers/interfaces';

export interface CompetitorSerpStatus {
  /** the provider that finds the pages ranking for a keyword; null = discovery is off and only pasted URLs are compared */
  provider: 'dataforseo' | null;
  configured: boolean;
  /** why discovery is off, in words the form can show; null when it is on */
  reason: string | null;
  market: { country: string; language: string; location: string | null };
  topN: number;
}

function hasCredentials(): boolean {
  const d = config.research.dataforseo;
  return !!(d.username && d.password);
}

/**
 * Who finds the competitors. Only real Google results are used here: the research module's mock provider is never
 * built for this step, whatever SEO_RESEARCH_PROVIDER says, so made-up rankings can never reach a recommendation.
 */
export function competitorSerpStatus(): CompetitorSerpStatus {
  const c = config.competitors;
  const base = { market: c.market, topN: c.topN };
  if (c.serpProvider === 'off') {
    return { ...base, provider: null, configured: false, reason: 'Automatic competitor discovery is turned off (COMPETITOR_SERP_PROVIDER=off). Only the competitor URLs you paste are compared.' };
  }
  if (!hasCredentials()) {
    const reason =
      c.serpProvider === 'dataforseo'
        ? 'COMPETITOR_SERP_PROVIDER=dataforseo but DATAFORSEO_USERNAME and DATAFORSEO_PASSWORD are not set, so the pages ranking on Google cannot be looked up. Only the competitor URLs you paste are compared.'
        : 'Finding the pages that rank on Google needs a DataForSEO account: set DATAFORSEO_USERNAME and DATAFORSEO_PASSWORD. Until then only the competitor URLs you paste are compared.';
    return { ...base, provider: null, configured: false, reason };
  }
  return { ...base, provider: 'dataforseo', configured: true, reason: null };
}

/**
 * The live DataForSEO SERP adapter with the research module's caching (same keyword + market within
 * RESEARCH_CACHE_TTL_DAYS_SERP costs nothing), request counting and a per-run request ceiling. Null when discovery is off.
 */
export function createCompetitorSerp(deps: { tracker: UsageTracker; cache: CacheStore; maxSerpRequests: number }): SerpProvider | null {
  if (!competitorSerpStatus().configured) return null;
  return instrumentProviders({ serp: new DataForSeoSerpProvider() }, deps).serp ?? null;
}
