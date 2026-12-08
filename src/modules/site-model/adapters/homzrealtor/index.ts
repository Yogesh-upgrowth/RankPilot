import { facetKey } from '../../engine/queryParser';
import type { Facets } from '../../types';
import type { SiteAdapter } from '../types';
import { loadProjects, loadSupply } from './feed';
import { SITE_MIN_HUB_LISTINGS, baseLexicon, budgetBand, hubSpec, normalizeFacets, parentOf, pathFor, rowMatches } from './grammar';

/** RankPilot asks for this many listings before proposing a hub: a margin above the site's own floor of 8, so a hub
 *  that goes live does not fall below the floor (and 404) the next week. */
export const PROPOSAL_MIN_LISTINGS = Math.max(12, SITE_MIN_HUB_LISTINGS + 4);

export const homzrealtorAdapter: SiteAdapter = {
  id: 'homzrealtor',
  name: 'HomzRealtor',
  matches: (siteUrl: string) => /(^|[/.:])homzrealtor\.com/i.test(siteUrl),
  defaultTransaction: 'sale',
  minListings: PROPOSAL_MIN_LISTINGS,
  // the site's compare pages answer 410 on purpose (SEO audit 2026-09-30): never "restore" them because old data lists them
  ignoredPaths: [/^\/project-listing\/compare(?:\/|$)/],
  lexicon: async () => baseLexicon(await loadProjects().catch(() => [])),
  normalize: (f: Facets) => normalizeFacets(f, 'sale'),
  keyOf: (f: Facets) => facetKey(f, budgetBand(f.budget, f.transaction === 'rent')),
  pathFor,
  parentOf,
  hubSpec,
  async supply(sets: Facets[]) {
    const out = new Map<string, number>();
    for (const category of ['sale', 'rent'] as const) {
      const mine = sets.filter((f) => (f.transaction ?? 'sale') === category);
      if (!mine.length) continue;
      const rows = await loadSupply(category);
      for (const f of mine) {
        const band = budgetBand(f.budget, category === 'rent');
        let n = 0;
        for (const r of rows) if (rowMatches(r, f, band)) n++;
        out.set(facetKey(f, band), n);
      }
    }
    return out;
  },
};
