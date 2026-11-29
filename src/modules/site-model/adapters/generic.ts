import { facetKey } from '../engine/queryParser';
import type { Facets } from '../types';
import { EMPTY_LEXICON } from '../types';
import type { SiteAdapter } from './types';

/**
 * Any site RankPilot has no adapter for. It still reads queries (the query parser is generic) and finds demand no page
 * serves, but it knows no page shapes and no supply, so it never proposes a data-driven page: such demand becomes an
 * editorial brief for a person.
 */
export const genericAdapter: SiteAdapter = {
  id: 'generic',
  name: 'Generic site',
  matches: () => true,
  defaultTransaction: 'sale',
  minListings: Number.POSITIVE_INFINITY,
  lexicon: async () => EMPTY_LEXICON,
  normalize: (f: Facets) => f,
  keyOf: (f: Facets) => facetKey(f),
  pathFor: () => null,
  parentOf: () => null,
};
