import { STOPWORDS, foldText, tokens } from '../../../shared/text/terms';
import type { Budget, Facets, Lexicon, ParsedQuery, PropertyType } from '../types';
import { EMPTY_LEXICON } from '../types';

/**
 * Reads a search query into facets: transaction, location, configuration, budget, status, property type, furnishing,
 * and the information asked for. Deterministic, rule-based and conservative: a word is assigned to a facet only when
 * the pattern is unambiguous ("floor plan" is information, not a builder floor; "sector 65" a sector, "65 lakh" a budget).
 */

/** Information searchers ask a page for. Labels only: the query-term check is general and does not filter on this. */
export const INFO_NEEDS = [
  'pin code', 'floor plan', 'price list', 'price trend', 'circle rate', 'master plan', 'site plan', 'layout', 'location map', 'map',
  'brochure', 'possession date', 'possession', 'rera', 'review', 'amenity', 'specification', 'address', 'nearest metro', 'metro station',
  'metro', 'school', 'hospital', 'distance', 'rental yield', 'maintenance charge', 'maintenance', 'emi', 'home loan', 'stamp duty',
  'registry', 'dtcp', 'license', 'carpet area', 'super area', 'sample flat', 'photo', 'video', 'contact', 'phone number',
  'builder', 'developer', 'owner', 'no brokerage', 'resale value', 'appreciation', 'parking', 'club house', 'clubhouse', 'swimming pool',
  'power backup', 'water supply', 'mall', 'market', 'park', 'hotel', 'office', 'pg', 'auction',
];

const INFO_RE = new RegExp(`\\b(${[...INFO_NEEDS].sort((a, b) => b.length - a.length).map((x) => x.replace(/\s+/g, '\\s+')).join('|')})s?\\b`, 'g');

const MULT: Record<string, number> = { crore: 1e7, lakh: 1e5, k: 1e3, thousand: 1e3 };
const amount = (n: string, unit: string | undefined, rent: boolean): number | null => {
  const v = Number(n);
  if (!Number.isFinite(v)) return null;
  if (unit) return v * (MULT[unit] ?? 1);
  // a bare number: a rent ("under 15000") or nothing
  return rent && v >= 1000 ? v : null;
};

function parseBudget(t: string, rent: boolean): Budget | undefined {
  const U = '(crore|lakh|k|thousand)';
  const range = new RegExp(`\\b(\\d+(?:\\.\\d+)?)\\s*${U}?\\s*(?:to|-|and)\\s*(\\d+(?:\\.\\d+)?)\\s*${U}\\b`).exec(t);
  if (range) {
    const hi = amount(range[3]!, range[4], rent);
    const lo = amount(range[1]!, range[2] ?? range[4], rent);
    if (lo !== null && hi !== null && hi > lo) return { min: lo, max: hi };
  }
  const under = new RegExp(`\\b(?:under|below|less than|within|upto|up to|max(?:imum)?|budget|in)\\s+(?:rs\\s+)?(\\d+(?:\\.\\d+)?)\\s*${U}?\\b`).exec(t);
  if (under) {
    const v = amount(under[1]!, under[2], rent);
    if (v !== null && (under[2] || /under|below|less|within|upto|up to|max|budget/.test(under[0]))) return { min: null, max: v };
  }
  const over = new RegExp(`\\b(?:above|over|more than|min(?:imum)?|starting|from)\\s+(?:rs\\s+)?(\\d+(?:\\.\\d+)?)\\s*${U}\\b`).exec(t);
  if (over) {
    const v = amount(over[1]!, over[2], rent);
    if (v !== null) return { min: v, max: null };
  }
  const bare = new RegExp(`\\b(\\d+(?:\\.\\d+)?)\\s*${U}\\b`).exec(t);
  if (bare) {
    const v = amount(bare[1]!, bare[2], rent);
    if (v !== null) return { min: null, max: v, approx: true };
  }
  return undefined;
}

function parseType(t: string): PropertyType | undefined {
  // "floor plan", "4th floor" and "floor 4" are not builder floors
  const floors = t.replace(/\bfloor (?:plan|area|price|rate)s?\b/g, ' ').replace(/\b\d+(?:st|nd|rd|th)? floor\b|\bfloor[-\s]\d+\b|\bground floor\b/g, ' ');
  if (/\b(?:builder|independent|kothi) floor\b/.test(floors) || /\bfloor (?:for|in|on|near)\b/.test(floors)) return 'builder_floor';
  if (/\bpenthouse\b/.test(t)) return 'penthouse';
  if (/\bstudio\b/.test(t)) return 'studio';
  if (/\bvilla\b/.test(t)) return 'villa';
  if (/\b(?:plot|land)\b/.test(t)) return 'plot';
  if (/\b(?:independent house|kothi|bungalow)\b/.test(t) || (/\bhouse\b/.test(t) && !/\bclub house\b/.test(t))) return 'independent_house';
  if (/\b(?:office|shop|retail|showroom|warehouse|co working|coworking|commercial|sco)\b/.test(t)) return 'commercial';
  if (/\bflat\b/.test(t)) return 'apartment';
  return undefined;
}

export function parseQuery(query: string, lex: Lexicon = EMPTY_LEXICON): ParsedQuery {
  const t = foldText(query);
  const facets: Facets = {};
  const consumed: string[] = [];

  if (/\b(pg|paying guest|hostel|co living|coliving)\b/.test(t)) facets.transaction = 'pg';
  else if (/\brent\b|\bto let\b/.test(t)) facets.transaction = 'rent';
  else if (/\b(buy|sale|sell|selling|purchase|resale)\b/.test(t)) facets.transaction = 'sale';

  const bhk = /\b(\d)\s*bhk\b/.exec(t);
  if (bhk && Number(bhk[1]) >= 1 && Number(bhk[1]) <= 6) facets.bhk = bhk[1];
  else if (/\b1\s*rk\b/.test(t)) facets.bhk = '1rk';

  // sector numbers are read before budgets so "sector 65" is never "65 lakh"
  const sector = /\bsector (\d{1,3})([a-d])?\b/.exec(t);
  if (sector) {
    const token = `${Number(sector[1])}${sector[2] ?? ''}`;
    facets.location = { kind: 'sector', slug: `sector-${token}`, label: `Sector ${token.replace(/[a-d]$/, (c) => c.toUpperCase())}` };
  }
  const budgetText = t.replace(/\bsector \d{1,3}[a-d]?\b/g, ' ').replace(/\b\d\s*(?:bhk|rk)\b/g, ' ').replace(/\b(?:19|20)\d{2}\b/g, ' ');
  const budget = parseBudget(budgetText, facets.transaction === 'rent' || facets.transaction === 'pg');
  if (budget) facets.budget = budget;

  if (/\bready to move\b/.test(t)) facets.status = 'ready-to-move';
  else if (/\bunder construction\b/.test(t)) facets.status = 'under-construction';
  else if (/\b(new launch|upcoming|new project)\b/.test(t)) facets.status = 'new-launch';

  const type = parseType(t);
  if (type) facets.propertyType = type;

  if (/\bsemi furnished\b/.test(t)) facets.furnishing = 'semi-furnished';
  else if (/\bunfurnished\b/.test(t)) facets.furnishing = 'unfurnished';
  else if (/\bfurnished\b/.test(t)) facets.furnishing = 'furnished';

  for (const e of lex.entries) {
    const m = e.match.exec(t);
    if (!m) continue;
    consumed.push(m[0]);
    if (e.kind === 'project') facets.project ??= { slug: e.slug, label: e.label };
    else if (!facets.location) facets.location = { kind: e.kind, slug: e.slug, label: e.label };
  }

  const info = [...new Set([...t.matchAll(INFO_RE)].map((m) => m[1]!.replace(/\s+/g, ' ')))];
  const navigational = Boolean(lex.brand?.test(t));

  // what no facet explains
  const explained = new Set(tokens([...consumed, ...info, 'gurgaon flat property sale rent buy bhk rk sector lakh crore ready move under construction new launch furnished semi'].join(' ')));
  const residual = tokens(t).filter((w) => !explained.has(w) && !STOPWORDS.has(w) && !/^\d/.test(w) && !/-(bhk|rk|crore|lakh)$/.test(w) && !w.startsWith('sector-'));
  return { query, facets, info, residual, navigational };
}

/** How many refinements a set of facets makes beyond the transaction (a hub page narrows by at most two). */
export function refinementCount(f: Facets): number {
  return [f.location, f.bhk, f.budget, f.status, f.propertyType, f.furnishing].filter(Boolean).length;
}

/** A stable key for a set of facets ("sale|loc:sector-65|bhk:3|st:ready-to-move"). Budgets use the band the site uses. */
export function facetKey(f: Facets, band?: string | null): string {
  return [
    f.transaction ?? 'any',
    f.location ? `loc:${f.location.slug}` : null,
    f.bhk ? `bhk:${f.bhk}` : null,
    band ? `bud:${band}` : f.budget ? `bud:${f.budget.min ?? 0}-${f.budget.max ?? 'x'}` : null,
    f.status ? `st:${f.status}` : null,
    f.propertyType ? `pt:${f.propertyType}` : null,
    f.furnishing ? `fur:${f.furnishing}` : null,
  ].filter(Boolean).join('|');
}

/** Facets the two descriptions disagree on (a page about Sector 65 and a query about Sector 66 disagree on location). */
export function conflicts(page: Facets, q: Facets): string[] {
  const out: string[] = [];
  if (page.location && q.location && page.location.slug !== q.location.slug) out.push(`location (${q.location.label} vs ${page.location.label})`);
  if (page.bhk && q.bhk && page.bhk !== q.bhk) out.push(`configuration (${q.bhk} BHK vs ${page.bhk} BHK)`);
  if (page.transaction && q.transaction && page.transaction !== q.transaction) out.push(`transaction (${q.transaction} vs ${page.transaction})`);
  if (page.propertyType && q.propertyType && page.propertyType !== q.propertyType && !(page.propertyType === 'apartment' && q.propertyType === 'penthouse')) out.push(`property type (${q.propertyType} vs ${page.propertyType})`);
  if (page.status && q.status && page.status !== q.status) out.push(`status (${q.status} vs ${page.status})`);
  return out;
}
