import { config } from '../../../config';
import { DataForSeoSerpProvider } from '../../seo-research/providers/dataForSeoProvider';
import { FreeSerpChain, type FreeSerpName } from '../../seo-research/providers/freeSerp';
import { instrumentProviders, type CacheStore, type UsageTracker } from '../../seo-research/providers/instrument';
import type { SerpProvider } from '../../seo-research/providers/interfaces';
import { SERP_SERVICE_LABEL, type SerpService } from '../types';

export interface CompetitorSerpStatus {
  /** who finds the pages ranking for a keyword: DataForSEO (paid), the free search chain, or null = discovery is off */
  provider: 'dataforseo' | 'free' | null;
  configured: boolean;
  /** the services that can answer, in the order they are tried (DataForSEO alone, or the free chain's members with a key) */
  services: SerpService[];
  /** the same, in words for the form and the notes, e.g. "Serper, then SerpAPI" */
  label: string | null;
  /** why discovery is off, in words the form can show; null when it is on */
  reason: string | null;
  market: { country: string; language: string; location: string | null };
  topN: number;
}

function hasDataForSeo(): boolean {
  const d = config.research.dataforseo;
  return !!(d.username && d.password);
}

/** The free chain's members that return Google results. Brave Search is its own index, so it never stands in for Google here. */
type GoogleFreeName = Extract<FreeSerpName, 'serper' | 'serpapi' | 'searxng'>;
function freeOrder(): GoogleFreeName[] {
  return config.research.serp.chain.filter((n): n is GoogleFreeName => n === 'serper' || n === 'serpapi' || n === 'searxng');
}

/** The members with a key, in chain order (the chain skips the others itself). */
function freeServices(): SerpService[] {
  const s = config.research.serp;
  const keyed: Record<string, boolean> = { serper: !!s.serperKey, serpapi: !!s.serpapiKey, searxng: !!s.searxngUrl };
  return freeOrder().filter((n) => keyed[n]);
}

const labelOf = (s: SerpService[]) => (s.length ? s.map((x) => SERP_SERVICE_LABEL[x]).join(', then ') : null);
const PASTE_ONLY = 'Only the competitor URLs you paste are compared.';
const HOW = 'set SERPER_API_KEY or SERPAPI_API_KEY (free, see docs/free-stack.md), or DATAFORSEO_USERNAME and DATAFORSEO_PASSWORD (paid)';

/**
 * Who finds the competitors. Only real Google results are used, and the research module's mock provider is never built
 * for this step (whatever SEO_RESEARCH_PROVIDER says), so made-up rankings can never reach a recommendation.
 *
 * auto: DataForSEO when someone chose to pay for it (SEO_RESEARCH_PROVIDER=dataforseo), otherwise the free search chain
 * (SERP_CHAIN: Serper, SerpAPI, your own SearXNG), and DataForSEO only when no free service is set up. On the free stack
 * the DataForSEO login exists for its one-time keyword-volume credit (docs/free-stack.md), which competitor searches
 * must not use up. COMPETITOR_SERP_PROVIDER=dataforseo or free forces one.
 */
export function competitorSerpStatus(): CompetitorSerpStatus {
  const c = config.competitors;
  const base = { market: c.market, topN: c.topN };
  const off = (reason: string): CompetitorSerpStatus => ({ ...base, provider: null, configured: false, services: [], label: null, reason });
  const dataForSeo = (): CompetitorSerpStatus => ({ ...base, provider: 'dataforseo', configured: true, services: ['dataforseo'], label: SERP_SERVICE_LABEL.dataforseo, reason: null });
  if (c.serpProvider === 'off') return off(`Automatic competitor discovery is turned off (COMPETITOR_SERP_PROVIDER=off). ${PASTE_ONLY}`);

  if (c.serpProvider === 'dataforseo') {
    return hasDataForSeo() ? dataForSeo() : off(`COMPETITOR_SERP_PROVIDER=dataforseo but DATAFORSEO_USERNAME and DATAFORSEO_PASSWORD are not set, so the pages ranking on Google cannot be looked up. ${PASTE_ONLY}`);
  }
  if (c.serpProvider === 'auto' && config.research.provider === 'dataforseo' && hasDataForSeo()) return dataForSeo();

  const services = freeServices();
  if (services.length) return { ...base, provider: 'free', configured: true, services, label: labelOf(services), reason: null };
  if (c.serpProvider === 'free') return off(`COMPETITOR_SERP_PROVIDER=free but no Google results service has its key: set SERPER_API_KEY or SERPAPI_API_KEY (docs/free-stack.md). ${PASTE_ONLY}`);
  if (hasDataForSeo()) return dataForSeo();
  return off(`Finding the pages that rank on Google needs a search results service: ${HOW}. Until then only the competitor URLs you paste are compared.`);
}

/**
 * The chosen Google results source with the research module's caching (same keyword + market within
 * RESEARCH_CACHE_TTL_DAYS_SERP costs nothing, and the free chain's cache is shared with research runs), request counting
 * and a per-run request ceiling. Null when discovery is off.
 */
export function createCompetitorSerp(deps: { tracker: UsageTracker; cache: CacheStore; maxSerpRequests: number }): SerpProvider | null {
  const s = competitorSerpStatus();
  if (!s.configured) return null;
  const serp: SerpProvider = s.provider === 'dataforseo' ? new DataForSeoSerpProvider() : new FreeSerpChain(freeOrder());
  return instrumentProviders({ serp }, deps).serp ?? null;
}
