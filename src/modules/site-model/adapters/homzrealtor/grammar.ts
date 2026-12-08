import { facetKey, refinementCount } from '../../engine/queryParser';
import type { Budget, Facets, Lexicon, LexiconEntry } from '../../types';
import type { HubFilters, HubSpec, SupplyRow } from '../types';

/**
 * HomzRealtor's listing page shapes, mirrored from the site (lib/listings/facets.ts, filters.ts, listingLocation.ts at
 * a793fd7). The site stays the authority: it decides at render time whether a hub exists (MIN_HUB_LISTINGS) and 404s
 * below it, so drift here can cost a proposal but can never put a broken page live.
 *
 * The site's own rule is the guard rail for everything below: "Hubs are enumerated from a finite, derived set — never
 * combinatorial. Sector x BHK x budget x possession would be tens of thousands of near-identical pages." RankPilot
 * therefore proposes a hub only for a combination people demonstrably search for, with real inventory behind it,
 * that narrows its parent page by exactly one more facet (two refinements at most), and that is not a near-copy of
 * its parent.
 */

export const SITE_MIN_HUB_LISTINGS = 8;

/** `match` reads a folded search query; `feed` reads a listing's raw location text, exactly as the site does. */
const CORRIDORS: { slug: string; label: string; match: RegExp; feed: RegExp; road: boolean }[] = [
  { slug: 'golf-course-extension-road', label: 'Golf Course Extension Road', match: /\bgolf\s*course\s*(?:extension|ext)\s*road\b|\bgce\b/, feed: /golf\s*course\s*(extension|ext\.?)\s*road|\bgce\b/i, road: true },
  { slug: 'golf-course-road', label: 'Golf Course Road', match: /\bgolf\s*course\s*road\b/, feed: /golf\s*course\s*road/i, road: true },
  { slug: 'dwarka-expressway', label: 'Dwarka Expressway', match: /\bdwarka\s*express\s*way\b|\bdwarka\s*expressway\b/, feed: /dwarka\s*express\s*way|dwarka\s*expressway/i, road: true },
  { slug: 'sohna-road', label: 'Sohna Road', match: /\bsohna\s*road\b/, feed: /sohna\s*road/i, road: true },
  { slug: 'southern-peripheral-road', label: 'Southern Peripheral Road', match: /\bsouthern\s*peripheral\s*road\b|\bspr\b/, feed: /southern\s*peripheral\s*road|\bspr\b/i, road: true },
  { slug: 'new-gurgaon', label: 'New Gurgaon', match: /\bnew\s*gurgaon\b/, feed: /new\s*gurgaon|new\s*gurugram/i, road: false },
  { slug: 'mg-road', label: 'MG Road', match: /\bm\s?g\s*road\b/, feed: /\bm\.?\s*g\.?\s*road\b/i, road: true },
];

const PHASE_WORDS: Record<number, string> = { 1: '1|i|one', 2: '2|ii|two', 3: '3|iii|three', 4: '4|iv|four', 5: '5|v|five' };
const LOCALITIES: { slug: string; label: string; match: RegExp; feed: RegExp }[] = [
  ...[1, 2, 3, 4, 5].map((n) => ({ slug: `dlf-phase-${n}`, label: `DLF Phase ${n}`, match: new RegExp(`\\bdlf\\s*(?:city\\s*)?(?:phase|ph)\\s*(?:${PHASE_WORDS[n]})\\b`), feed: new RegExp(`\\bdlf\\s*(?:city\\s*)?(?:phase|ph\\.?)\\s*[-–]?\\s*(?:${PHASE_WORDS[n]})\\b`, 'i') })),
  ...[1, 2].map((n) => ({ slug: `south-city-${n}`, label: `South City ${n}`, match: new RegExp(`\\bsouth\\s*city\\s*(?:${PHASE_WORDS[n]})\\b`), feed: new RegExp(`\\bsouth\\s*city\\s*[-–]?\\s*(?:${PHASE_WORDS[n]})\\b`, 'i') })),
  ...[1, 2, 3].map((n) => ({ slug: `sushant-lok-${n}`, label: `Sushant Lok ${n}`, match: new RegExp(`\\bsushant\\s*lok\\s*(?:phase\\s*)?(?:${PHASE_WORDS[n]})\\b`), feed: new RegExp(`\\bsushant\\s*lok(?:\\s*phase)?\\s*[-–]?\\s*(?:${PHASE_WORDS[n]})\\b`, 'i') })),
  { slug: 'nirvana-country', label: 'Nirvana Country', match: /\bnirvana\s*country\b/, feed: /\bnirvana\s*country\b/i },
  { slug: 'palam-vihar', label: 'Palam Vihar', match: /\bpalam\s*vihar\b/, feed: /\bpalam\s*vihar\b/i },
  { slug: 'malibu-towne', label: 'Malibu Towne', match: /\bmalibu\s*towne?\b/, feed: /\bmalibu\s*town(?:e)?\b/i },
];

export const CORRIDOR_SLUGS = new Set(CORRIDORS.map((c) => c.slug));
export const LOCALITY_SLUGS = new Set(LOCALITIES.map((l) => l.slug));

export function baseLexicon(projects: LexiconEntry[] = []): Lexicon {
  return {
    entries: [
      ...CORRIDORS.map((c): LexiconEntry => ({ kind: 'corridor', slug: c.slug, label: c.label, match: c.match })),
      ...LOCALITIES.map((l): LexiconEntry => ({ kind: 'locality', slug: l.slug, label: l.label, match: l.match })),
      ...projects,
    ],
    brand: /\bhomz\s*realtor\b|\bhomzrealtor\b|\bhomz\b/,
    city: { label: 'Gurgaon', match: /\bgurgaon\b/ },
    otherCities: /\b(?:noida|greater noida|delhi|new delhi|faridabad|ghaziabad|manesar|bhiwadi|dharuhera|sonipat|panipat|mumbai|pune|bangalore|bengaluru|hyderabad|chennai|kolkata|jaipur|chandigarh|mohali|lucknow|dehradun)\b/,
  };
}

// ------------------------------------------------------------------ budgets (BUDGET_RANGES_SALE / BUDGET_RANGES_RENT)

const SALE_BANDS: Record<string, { min: number; max: number | null; slug: string; words: string }> = {
  'under-50l': { min: 0, max: 50_00_000, slug: 'under-50-lakh', words: 'Under ₹50 Lakh' },
  'under-1cr': { min: 0, max: 1_00_00_000, slug: 'under-1-crore', words: 'Under ₹1 Crore' },
  'under-2cr': { min: 0, max: 2_00_00_000, slug: 'under-2-crore', words: 'Under ₹2 Crore' },
  '50l-1cr': { min: 50_00_000, max: 1_00_00_000, slug: '50-lakh-to-1-crore', words: '₹50 Lakh to ₹1 Crore' },
  '1cr-2cr': { min: 1_00_00_000, max: 2_00_00_000, slug: '1-to-2-crore', words: '₹1 to ₹2 Crore' },
  'above-2cr': { min: 2_00_00_000, max: null, slug: 'above-2-crore', words: 'Above ₹2 Crore' },
  'above-5cr': { min: 5_00_00_000, max: null, slug: 'above-5-crore', words: 'Above ₹5 Crore' },
};
const RENT_BANDS: Record<string, { min: number; max: number | null; slug: string; words: string }> = {
  'under-15k': { min: 0, max: 15_000, slug: 'under-15000', words: 'Under ₹15,000' },
  'under-25k': { min: 0, max: 25_000, slug: 'under-25000', words: 'Under ₹25,000' },
  '25k-50k': { min: 25_000, max: 50_000, slug: '25000-to-50000', words: '₹25,000 to ₹50,000' },
  '50k-1l': { min: 50_000, max: 1_00_000, slug: '50000-to-100000', words: '₹50,000 to ₹1 Lakh' },
  '1l-3l': { min: 1_00_000, max: 3_00_000, slug: '1-lakh-to-3-lakh', words: '₹1 Lakh to ₹3 Lakh' },
};

/** The site's budget band a query's budget falls in, or null when no band says the same thing. */
export function budgetBand(b: Budget | undefined, rent: boolean): string | null {
  if (!b) return null;
  const bands = rent ? RENT_BANDS : SALE_BANDS;
  if (b.min && b.max) {
    const hit = Object.entries(bands).find(([, x]) => x.min === b.min && x.max === b.max);
    return hit?.[0] ?? null;
  }
  if (b.max && !b.min) {
    // the smallest "under" band that contains the asked maximum, if it is close (an "under 90 lakh" search is an "under 1 crore" one)
    const under = Object.entries(bands).filter(([, x]) => x.min === 0 && x.max !== null && x.max >= b.max! && x.max <= b.max! * 1.25).sort((x, y) => x[1].max! - y[1].max!);
    return under[0]?.[0] ?? null;
  }
  if (b.min && !b.max) {
    const above = Object.entries(bands).filter(([, x]) => x.max === null && x.min <= b.min! && x.min >= b.min! * 0.8);
    return above[0]?.[0] ?? null;
  }
  return null;
}

export const bandOf = (key: string, rent: boolean) => (rent ? RENT_BANDS : SALE_BANDS)[key] ?? null;

// ------------------------------------------------------------------ page shapes (resolveFacet + BUY_FACETS + RENT_FACETS)

const STATUS_FEED: Record<string, string> = { 'ready-to-move': 'Ready to Move', 'under-construction': 'Under Construction', 'new-launch': 'New Launch' };
const STATUS_WORDS: Record<string, string> = { 'ready-to-move': 'Ready to Move', 'under-construction': 'Under Construction', 'new-launch': 'New Launch' };
const TYPE_SLUG: Record<string, { slug: string; words: string }> = {
  builder_floor: { slug: 'builder-floors', words: 'Builder Floors' },
  villa: { slug: 'villas', words: 'Villas' },
  plot: { slug: 'plots', words: 'Plots' },
  independent_house: { slug: 'independent-houses', words: 'Independent Houses' },
  penthouse: { slug: 'penthouses', words: 'Penthouses' },
  studio: { slug: 'studio-apartments', words: 'Studio Apartments' },
};

/** "flat" is the default kind of home on these pages, and a commercial query is not served by them at all. */
export function normalizeFacets(f: Facets, defaultTransaction: 'sale' | 'rent'): Facets {
  const out: Facets = { ...f, transaction: f.transaction ?? defaultTransaction };
  if (out.propertyType === 'apartment') delete out.propertyType;
  if (out.bhk && !/^[1-5]$/.test(out.bhk)) delete out.bhk;
  if (out.transaction === 'sale') delete out.furnishing;
  return out;
}

const routeBase = (f: Facets) => (f.transaction === 'rent' ? '/rent-property/gurgaon' : '/buy-property/gurgaon');
const sectorToken = (slug: string) => slug.replace(/^sector-/, '');

/** The path of the site's existing page shape for exactly these facets, or null. */
export function pathFor(f: Facets): string | null {
  if (f.transaction === 'pg' || f.propertyType === 'commercial' || f.project) return null;
  const rent = f.transaction === 'rent';
  const base = routeBase(f);
  const band = budgetBand(f.budget, rent);
  const n = refinementCount(f);
  if (n === 0) return base;
  const loc = f.location;
  if (n === 1) {
    if (loc) return `${base}/${loc.slug}`;
    if (f.bhk && /^[1-4]$/.test(f.bhk)) return `${base}/${f.bhk}-bhk`;
    if (!rent) {
      if (band === 'under-1cr') return `${base}/under-1-crore`;
      if (band === 'under-2cr') return `${base}/under-2-crore`;
      if (f.status === 'ready-to-move') return `${base}/ready-to-move`;
      if (f.propertyType === 'plot') return `${base}/plots`;
      if (f.propertyType === 'builder_floor') return `${base}/builder-floors`;
      if (f.propertyType === 'villa') return `${base}/villas`;
    } else {
      const rentBand: Record<string, string> = { 'under-15k': 'under-15000', 'under-25k': 'under-25000', '25k-50k': '25000-to-50000', '50k-1l': '50000-to-100000', '1l-3l': 'luxury-rentals' };
      if (band && rentBand[band]) return `${base}/${rentBand[band]}`;
      if (f.propertyType === 'independent_house') return `${base}/independent-house`;
      if (f.propertyType === 'villa') return `${base}/villas`;
      if (f.propertyType === 'studio') return `${base}/studio-apartments`;
      if (f.furnishing === 'furnished') return `${base}/furnished-flats`;
      if (f.furnishing === 'semi-furnished') return `${base}/semi-furnished-flats`;
    }
    return null;
  }
  if (n === 2) {
    if (loc?.kind === 'sector' && f.bhk && /^[1-4]$/.test(f.bhk)) return `${base}/${f.bhk}-bhk-in-${loc.slug}`;
    if (loc?.kind === 'locality' && f.propertyType === 'builder_floor') return `${base}/builder-floors-in-${loc.slug}`;
    if (!rent && f.propertyType === undefined && band === 'above-5cr' && !loc && !f.bhk) return `${base}/luxury-apartments`;
  }
  return null;
}

/** One refinement less: the page a narrower page links up to. */
export function parentOf(f: Facets): Facets | null {
  if (refinementCount(f) === 0) return null;
  const order: (keyof Facets)[] = ['furnishing', 'budget', 'status', 'propertyType', 'bhk', 'location'];
  for (const k of order) {
    if (f[k] !== undefined && refinementCount(f) > 1 && k !== 'location') {
      const p = { ...f };
      delete p[k];
      return p;
    }
  }
  // a single refinement narrows the citywide page
  return { transaction: f.transaction };
}

const locPhrase = (loc: NonNullable<Facets['location']>) => {
  const road = loc.kind === 'corridor' && CORRIDORS.find((c) => c.slug === loc.slug)?.road;
  return { slug: `${road ? 'on' : 'in'}-${loc.slug}`, words: loc.kind === 'corridor' ? `${road ? 'on' : 'in'} ${loc.label}` : `in ${loc.label}, Gurgaon` };
};

/**
 * A new hub for a two-refinement combination the site has no page shape for, in the site's naming conventions
 * ("3-bhk-in-sector-65", "builder-floors-in-dlf-phase-2"). Null for anything else: more refinements, PG, commercial,
 * a project, or a combination the site's filters cannot express.
 */
export function hubSpec(f: Facets): HubSpec | null {
  if (f.transaction === 'pg' || f.propertyType === 'commercial' || f.project) return null;
  const n = refinementCount(f);
  if (n < 1 || n > 2 || pathFor(f) !== null) return null;
  const rent = f.transaction === 'rent';
  const category = rent ? 'Rent' : 'Sale';
  const verb = rent ? 'for Rent' : 'for Sale';
  const filters: HubFilters = {};
  const band = budgetBand(f.budget, rent);
  if (f.budget && !band) return null; // a budget the site's filters cannot express
  const bandInfo = band ? bandOf(band, rent) : null;
  if (band) filters.budget = band;
  if (f.bhk) filters.bedrooms = f.bhk;
  if (f.status) filters.possession = f.status;
  if (f.propertyType) {
    if (!TYPE_SLUG[f.propertyType]) return null;
    filters.propertyType = f.propertyType;
  }
  if (f.furnishing) filters.furnishing = f.furnishing === 'furnished' ? 'Furnished' : f.furnishing === 'semi-furnished' ? 'Semi-furnished' : 'Unfurnished';
  if (f.status && rent) return null; // possession is a sale concept on this site
  const loc = f.location;
  if (loc) {
    if (loc.kind === 'sector') filters.sector = sectorToken(loc.slug);
    else if (loc.kind === 'corridor') filters.corridor = loc.slug;
    else filters.locality = loc.slug;
  }
  const where = loc ? locPhrase(loc) : { slug: '', words: 'in Gurgaon' };
  const at = (s: string) => (loc ? `${s}-${where.slug}` : s);
  // the noun: a configuration, a property type, or "flats"
  const typeInfo = f.propertyType ? TYPE_SLUG[f.propertyType]! : null;
  const noun = f.bhk ? `${f.bhk} BHK Flats` : typeInfo ? typeInfo.words : 'Flats';
  const nounSlug = f.bhk ? `${f.bhk}-bhk-flats` : typeInfo ? typeInfo.slug : 'flats';
  let slug: string;
  /** what the page lists, without the verb or the place ("Ready to Move Flats", "2 BHK Flats Under ₹50 Lakh") */
  let head: string;
  if (f.status) {
    slug = at(`${f.status}-${nounSlug}`);
    head = `${STATUS_WORDS[f.status]} ${noun}`;
  } else if (filters.furnishing) {
    const fw = filters.furnishing === 'Furnished' ? 'furnished' : filters.furnishing === 'Semi-furnished' ? 'semi-furnished' : 'unfurnished';
    slug = at(`${fw}-${nounSlug}`);
    head = `${filters.furnishing} ${noun}`;
  } else if (bandInfo) {
    slug = at(`${nounSlug}-${bandInfo.slug}`);
    head = `${noun} ${bandInfo.words}`;
  } else {
    slug = at(nounSlug);
    head = noun;
  }
  slug = slug.replace(/-+/g, '-').replace(/^-|-$/g, '');
  const label = `${head} ${verb} ${where.words}`.replace(/\s+/g, ' ').trim();
  const parent = parentOf(f);
  const parentPath = parent ? pathFor(parent) : null;
  // the site's own descriptions read "X for sale in <place>: current asking prices ... from HomzRealtor's live catalogue."
  const description = `${head} ${rent ? 'to rent' : 'for sale'} ${where.words}: current asking ${rent ? 'rents' : 'prices'}, the range and the live listings from HomzRealtor's catalogue.`;
  return {
    category,
    slug,
    path: `${routeBase(f)}/${slug}`,
    label,
    description: description.replace(/\s+/g, ' '),
    filters,
    parent: parentPath ? parentPath.split('/').pop() ?? null : null,
    key: facetKey(f, band),
  };
}

// ------------------------------------------------------------------ supply

const SECTOR_RE = /\bsec(?:tor)?[\s.-]*([0-9]{1,3})\s*([a-d])?\b/i;
const OTHER_TOWNS = /\b(sohna(?!\s+road)|manesar|bhiwadi|dharuhera|pataudi|farukh?nagar|noida|faridabad|delhi)\b/i;
const MAX_SECTOR = 115;

/** The listing's sector token, as lib/listings/listingLocation.ts listingSectorToken reads it. */
export function sectorTokenOf(location: unknown, title: unknown): string | null {
  for (const text of [location, title]) {
    const blob = String(text ?? '');
    const m = blob.match(SECTOR_RE);
    if (!m) continue;
    const num = parseInt(m[1]!, 10);
    if (!Number.isFinite(num) || num < 1 || num > MAX_SECTOR) continue;
    const at = m.index ?? 0;
    if (OTHER_TOWNS.test(blob.slice(Math.max(0, at - 40), at + m[0].length + 40))) continue;
    return `${num}${(m[2] || '').toLowerCase()}`;
  }
  return null;
}

/** The listing's corridor slug (first match wins: Golf Course Extension Road before Golf Course Road). */
export function corridorOf(location: unknown, title: unknown): string | null {
  const blob = `${String(location ?? '')} ${String(title ?? '')}`;
  return CORRIDORS.find((c) => c.feed.test(blob))?.slug ?? null;
}

/** The listing's named locality slug, location field first. */
export function localityOf(location: unknown, title: unknown): string | null {
  for (const text of [location, title]) {
    const blob = String(text ?? '');
    const hit = LOCALITIES.find((l) => l.feed.test(blob));
    if (hit) return hit.slug;
  }
  return null;
}

/** Does a listing match these facets, the way the site's filterProperties would? */
export function rowMatches(r: SupplyRow, f: Facets, band: string | null): boolean {
  const rent = f.transaction === 'rent';
  if (f.location) {
    if (f.location.kind === 'sector' && r.s !== sectorToken(f.location.slug)) return false;
    if (f.location.kind === 'corridor' && r.c !== f.location.slug) return false;
    if (f.location.kind === 'locality' && r.l !== f.location.slug) return false;
  }
  if (f.bhk && r.b !== Number(f.bhk)) return false;
  if (band) {
    const b = bandOf(band, rent);
    if (!b || r.p === null || r.p < b.min || (b.max !== null && r.p >= b.max)) return false;
  }
  if (f.status && r.st !== STATUS_FEED[f.status]) return false;
  if (f.propertyType && r.t !== f.propertyType) return false;
  if (f.furnishing) {
    const want = f.furnishing === 'furnished' ? 'Furnished' : f.furnishing === 'semi-furnished' ? 'Semi-furnished' : 'Unfurnished';
    if (r.f !== want) return false;
  }
  return true;
}
