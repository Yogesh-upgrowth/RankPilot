import { expectedCtr } from '../../search-console/engine/opportunities';
import type { HubSpec, SiteAdapter } from '../../site-model/adapters/types';
import { parseQuery, refinementCount } from '../../site-model/engine/queryParser';
import type { Facets, Lexicon } from '../../site-model/types';

/**
 * New pages from demand, supply and coverage.
 *
 *   demand    what people search for: every Search Console query, read into facets (place, configuration, budget,
 *             status, type, furnishing). Queries with three or more refinements are too narrow for a page of their own;
 *             they count as supporting demand for each two-refinement combination they contain.
 *   coverage  whether the site already has a page for that combination (the adapter knows the page shapes; the URL
 *             must also be live: in the sitemap or Search Console).
 *   supply    how many listings the site has for it (the site's own feed).
 *
 * A combination becomes a proposal only if every guard holds:
 *   - people search for it (at least `minImpressions`), and no page serves exactly it;
 *   - the site can express it as a page (the adapter's naming and filters; two refinements at most);
 *   - it has real inventory: at least the adapter's minimum (a margin above the site's own render floor);
 *   - it is not a near-copy of the page it narrows: at most MAX_PARENT_SHARE of the parent's listings;
 *   - the number proposed per refresh is capped (`maxNew`): a finite, evidence-led set, never all combinations.
 * Everything rejected is returned with the reason, so the decision can be checked.
 */

export interface DemandRow {
  query: string;
  page: string;
  impressions: number;
  clicks: number;
  position: number;
}

export interface NewPageInput {
  rows: DemandRow[];
  adapter: SiteAdapter;
  lexicon: Lexicon;
  /** paths of pages that are live (sitemap, Search Console, inventory) */
  livePaths: Set<string>;
  /** keys already proposed, under review or live (never proposed twice) */
  known: Set<string>;
  maxNew: number;
  minImpressions: number;
  /** listings per facet key (from the adapter); null when supply cannot be read */
  supply: (sets: Facets[]) => Promise<Map<string, number> | null>;
}

export interface NewPageOpportunity {
  key: string;
  facets: Facets;
  spec: HubSpec;
  demand: {
    /** impressions of queries asking exactly for this combination */
    exact: number;
    /** impressions of narrower queries that contain it (counted at half weight) */
    related: number;
    clicks: number;
    /** impression-weighted average position of the pages that answer these queries today */
    position: number;
    queries: { query: string; impressions: number; clicks: number; position: number; exact: boolean }[];
    /** pages that answer these queries today, and how many impressions each gets for them */
    servedBy: { path: string; impressions: number }[];
  };
  supply: number;
  parentSupply: number | null;
  /** this page's listings as a share of its parent's */
  parentShare: number | null;
  /** clicks a dedicated page might add at an assumed position 8 (to order proposals, not a forecast) */
  estimatedClicks: number;
  score: number;
  reasons: string[];
}

export interface Rejected {
  key: string;
  label: string;
  impressions: number;
  reason: string;
}

export const MAX_PARENT_SHARE = 0.8;
const TARGET_POSITION = 8;

const pathOf = (u: string) => {
  try {
    return new URL(u).pathname.replace(/\/+$/, '') || '/';
  } catch {
    return u;
  }
};

/** All two-refinement combinations a narrower facet set contains (keeping the transaction). */
export function pairsOf(f: Facets): Facets[] {
  const keys = (['location', 'bhk', 'budget', 'status', 'propertyType', 'furnishing'] as const).filter((k) => f[k] !== undefined);
  const out: Facets[] = [];
  for (let i = 0; i < keys.length; i++) {
    for (let j = i + 1; j < keys.length; j++) {
      const p: Facets = { transaction: f.transaction };
      (p as Record<string, unknown>)[keys[i]!] = f[keys[i]!];
      (p as Record<string, unknown>)[keys[j]!] = f[keys[j]!];
      out.push(p);
    }
  }
  return out;
}

interface Bucket {
  facets: Facets;
  exact: number;
  related: number;
  clicks: number;
  posWeighted: number;
  queries: Map<string, { query: string; impressions: number; clicks: number; position: number; exact: boolean }>;
  servedBy: Map<string, number>;
}

export async function findNewPages(i: NewPageInput): Promise<{ proposals: NewPageOpportunity[]; rejected: Rejected[]; considered: number }> {
  const buckets = new Map<string, Bucket>();
  const add = (f: Facets, r: DemandRow, exact: boolean) => {
    const key = i.adapter.keyOf(f);
    const b = buckets.get(key) ?? { facets: f, exact: 0, related: 0, clicks: 0, posWeighted: 0, queries: new Map(), servedBy: new Map() };
    if (exact) b.exact += r.impressions;
    else b.related += r.impressions;
    b.clicks += exact ? r.clicks : 0;
    b.posWeighted += r.position * r.impressions;
    const q = b.queries.get(r.query) ?? { query: r.query, impressions: 0, clicks: 0, position: r.position, exact };
    q.impressions += r.impressions;
    q.clicks += r.clicks;
    b.queries.set(r.query, q);
    const path = pathOf(r.page);
    b.servedBy.set(path, (b.servedBy.get(path) ?? 0) + r.impressions);
    buckets.set(key, b);
  };
  for (const r of i.rows) {
    if (r.impressions <= 0) continue;
    const q = parseQuery(r.query, i.lexicon);
    if (q.navigational || q.facets.project || q.facets.transaction === 'pg' || q.facets.propertyType === 'commercial') continue;
    if (i.lexicon.otherCities?.test(r.query.toLowerCase())) continue;
    const f = i.adapter.normalize(q.facets);
    const n = refinementCount(f);
    if (n === 0) continue;
    if (n <= 2) add(f, r, true);
    else for (const p of pairsOf(f)) add(p, r, false);
  }

  const rejected: Rejected[] = [];
  const candidates: { key: string; b: Bucket; spec: HubSpec; weight: number }[] = [];
  for (const [key, b] of buckets) {
    const weight = b.exact + 0.5 * b.related;
    const spec = i.adapter.hubSpec?.(b.facets) ?? null;
    const label = spec?.label ?? key;
    if (weight < i.minImpressions) continue; // below the evidence floor: not even worth listing as rejected
    const existing = i.adapter.pathFor(b.facets);
    if (existing) {
      if (!i.livePaths.has(existing)) rejected.push({ key, label: existing, impressions: weight, reason: `The site has a page shape for this (${existing}), but it is not live: probably too few listings for the site to show it.` });
      continue;
    }
    if (i.known.has(key)) continue;
    if (!spec) {
      rejected.push({ key, label, impressions: weight, reason: 'The site has no page shape for this combination and its filters cannot express one (or it narrows by more than two facets).' });
      continue;
    }
    candidates.push({ key, b, spec, weight });
  }

  // supply for every candidate and its parent, in one pass over the listings
  const parents = candidates.map((c) => i.adapter.parentOf(c.b.facets));
  const sets = [...candidates.map((c) => c.b.facets), ...parents.filter((p): p is Facets => p !== null)];
  const supply = sets.length ? await i.supply(sets) : new Map<string, number>();

  const proposals: NewPageOpportunity[] = [];
  candidates.forEach((c, idx) => {
    const n = supply?.get(c.key) ?? null;
    const parent = parents[idx];
    const pn = parent ? (supply?.get(i.adapter.keyOf(parent)) ?? null) : null;
    if (n === null) {
      rejected.push({ key: c.key, label: c.spec.label, impressions: c.weight, reason: 'The listings feed could not be read, so the inventory behind it is unknown.' });
      return;
    }
    if (n < i.adapter.minListings) {
      rejected.push({ key: c.key, label: c.spec.label, impressions: c.weight, reason: `Only ${n} listing${n === 1 ? '' : 's'} (at least ${i.adapter.minListings} are needed): a page would be thin, and the site would hide it below its own floor.` });
      return;
    }
    const share = pn ? n / pn : null;
    if (share !== null && share > MAX_PARENT_SHARE) {
      rejected.push({ key: c.key, label: c.spec.label, impressions: c.weight, reason: `${Math.round(share * 100)}% of its parent page's listings: it would be a near-copy of that page, which competes with it instead of adding to it.` });
      return;
    }
    const position = c.b.exact + c.b.related > 0 ? c.b.posWeighted / (c.b.exact + c.b.related) : 50;
    const ctrNow = c.b.exact > 0 ? c.b.clicks / c.b.exact : 0;
    const estimatedClicks = Math.max(0, c.weight * (expectedCtr(TARGET_POSITION) - ctrNow));
    const distinct = share === null ? 0.8 : 1 - Math.max(0, share - 0.5);
    const score = estimatedClicks * Math.min(1, n / 30) * distinct;
    const queries = [...c.b.queries.values()].sort((x, y) => y.impressions - x.impressions).slice(0, 12);
    const servedBy = [...c.b.servedBy.entries()].map(([path, impressions]) => ({ path, impressions })).sort((x, y) => y.impressions - x.impressions).slice(0, 5);
    proposals.push({
      key: c.key,
      facets: c.b.facets,
      spec: c.spec,
      demand: { exact: c.b.exact, related: c.b.related, clicks: c.b.clicks, position: Math.round(position * 10) / 10, queries, servedBy },
      supply: n,
      parentSupply: pn,
      parentShare: share,
      estimatedClicks: Math.round(estimatedClicks * 10) / 10,
      score: Math.round(score * 100) / 100,
      reasons: [
        `${c.b.exact} impressions from searches for exactly this${c.b.related ? `, and ${c.b.related} from narrower searches that include it` : ''}; today they land on ${servedBy.map((s) => s.path).join(', ') || 'other pages'} at an average position of ${Math.round(position * 10) / 10}.`,
        `${n} live listings match it${pn ? ` (${Math.round((share ?? 0) * 100)}% of the ${pn} on its parent page, so it is distinct from that page)` : ''}.`,
        'No page on the site serves exactly this combination.',
      ],
    });
  });
  proposals.sort((a, b) => b.score - a.score || b.demand.exact - a.demand.exact);
  const kept = proposals.slice(0, i.maxNew);
  for (const p of proposals.slice(i.maxNew)) rejected.push({ key: p.key, label: p.spec.label, impressions: p.demand.exact, reason: `Below the ${i.maxNew} strongest proposals of this refresh (proposals are capped so the set stays small and evidence-led); it stays a candidate.` });
  rejected.sort((a, b) => b.impressions - a.impressions);
  return { proposals: kept, rejected: rejected.slice(0, 40), considered: buckets.size };
}
