/**
 * The vocabulary of a property site's search space. A query, a page and a set of listings are all described with the
 * same facets, which is what lets RankPilot ask: what do people search for (demand), what does the site have to show
 * (supply), and which page answers it (coverage)?
 */

export type Transaction = 'sale' | 'rent' | 'pg';
export type Status = 'ready-to-move' | 'under-construction' | 'new-launch';
export type PropertyType = 'apartment' | 'builder_floor' | 'villa' | 'plot' | 'independent_house' | 'penthouse' | 'studio' | 'commercial';
export type Furnishing = 'furnished' | 'semi-furnished' | 'unfurnished';

export interface LocationRef {
  kind: 'sector' | 'corridor' | 'locality';
  /** URL token: "sector-65", "dwarka-expressway", "dlf-phase-2" */
  slug: string;
  /** "Sector 65", "Dwarka Expressway", "DLF Phase 2" */
  label: string;
}

/** Rupees: a sale price, or a monthly rent. */
export interface Budget {
  min: number | null;
  max: number | null;
  /** the query named one figure ("50 lakh"), read as an upper bound */
  approx?: boolean;
}

export interface Facets {
  transaction?: Transaction;
  location?: LocationRef;
  /** "1".."5", or "1rk" */
  bhk?: string;
  budget?: Budget;
  status?: Status;
  propertyType?: PropertyType;
  furnishing?: Furnishing;
  /** a named project or society (the query is about one place, not a listing hub) */
  project?: { slug: string; label: string };
}

export interface ParsedQuery {
  query: string;
  facets: Facets;
  /** information the searcher asks for ("pin code", "floor plan", "circle rate") */
  info: string[];
  /** content words no facet or information need explained */
  residual: string[];
  /** the query names the site's own brand */
  navigational: boolean;
}

/** Names the query parser recognises, from the site's own data (corridors, localities, projects). */
export interface LexiconEntry {
  kind: 'corridor' | 'locality' | 'project';
  slug: string;
  label: string;
  /** tested against folded text (src/shared/text/terms.ts foldText) */
  match: RegExp;
}

export interface Lexicon {
  entries: LexiconEntry[];
  /** the site's brand, as searchers type it */
  brand: RegExp | null;
  /** the city the site serves (queries naming another city are not this site's demand) */
  city: { label: string; match: RegExp } | null;
  otherCities: RegExp | null;
}

export const EMPTY_LEXICON: Lexicon = { entries: [], brand: null, city: null, otherCities: null };
