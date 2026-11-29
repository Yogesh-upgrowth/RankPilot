import type { Facets, Lexicon } from '../types';

/**
 * What RankPilot needs to know about one website to look past the pages Search Console already shows: its names
 * (lexicon), its page shapes (which URL serves which facets), its supply (listings per facet set), and how a new
 * data-driven page is written and published. One adapter per site family; sites without one get the generic adapter
 * (no new pages, only content briefs).
 */

/** One listing, reduced to what supply counting needs (feeds are tens of MB; only this is kept). */
export interface SupplyRow {
  /** sector token ("65", "82a") */
  s: string | null;
  /** corridor slug */
  c: string | null;
  /** locality slug */
  l: string | null;
  /** bedrooms */
  b: number | null;
  /** sale price or monthly rent, rupees */
  p: number | null;
  /** "Ready to Move" | "Under Construction" | "New Launch" */
  st: string | null;
  /** property type as the feed writes it ("apartment", "builder_floor", ...) */
  t: string | null;
  /** "Furnished" | "Semi-furnished" | "Unfurnished" */
  f: string | null;
}

export interface HubFilters {
  sector?: string;
  corridor?: string;
  locality?: string;
  bedrooms?: string;
  budget?: string;
  possession?: string;
  propertyType?: string;
  furnishing?: string;
}

/** A new listing hub, in the site's own conventions (slug, label, description, filters). */
export interface HubSpec {
  category: 'Sale' | 'Rent';
  slug: string;
  /** "/buy-property/gurgaon/<slug>" */
  path: string;
  label: string;
  description: string;
  filters: HubFilters;
  /** the slug of the hub it narrows (it links up to it, and the parent links down to it) */
  parent: string | null;
  /** facetKey of the facets it serves */
  key: string;
}

export interface SiteAdapter {
  id: string;
  name: string;
  matches(siteUrl: string): boolean;
  /** the transaction a query means when it names none ("3 bhk flats in sector 65" is a sale search) */
  defaultTransaction: 'sale' | 'rent';
  /** listings a hub needs to exist; RankPilot asks for a margin above the site's own floor */
  minListings: number;
  /** URL paths the site removed on purpose (e.g. 410 Gone): never inspected, never reported as broken */
  ignoredPaths?: RegExp[];
  lexicon(): Promise<Lexicon>;
  /** facets in the form the site's page shapes use (e.g. "flat" is the default type, so it is dropped) */
  normalize(f: Facets): Facets;
  /** the key of a facet set, with budgets in the site's own bands (the same key supply() and hubSpec() use) */
  keyOf(f: Facets): string;
  /** the path of the page shape that serves exactly these facets, or null when the site has no such page */
  pathFor(f: Facets): string | null;
  /** the page these facets narrow (one refinement less), or null at the top */
  parentOf(f: Facets): Facets | null;
  /** listings matching each facet set, keyed by facetKey (null when the site's supply cannot be read) */
  supply?(sets: Facets[]): Promise<Map<string, number> | null>;
  /** a new page for these facets, or null when the shape is not one the site may have (more than two refinements) */
  hubSpec?(f: Facets): HubSpec | null;
}
