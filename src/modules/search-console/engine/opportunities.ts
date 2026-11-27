/**
 * Ranks pages that already get impressions by how much improving them could plausibly pay off. Pure and deterministic: every
 * opportunity lists the numbers it rests on. The CTR-by-position curve is a rough ASSUMPTION (not Google data and not measured
 * for this site), so "estimated extra clicks" is a way to order pages, not a forecast.
 */
export interface QueryMetrics {
  query: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}
export interface PageMetrics {
  url: string;
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
  /** the equally long period before, when it was fetched */
  prev: { clicks: number; impressions: number; position: number } | null;
  queries: QueryMetrics[];
}
export type OpportunityKind = 'low_ctr' | 'striking_distance' | 'declining';
export interface Opportunity {
  url: string;
  kinds: OpportunityKind[];
  estimatedExtraClicks: number;
  reasons: string[];
  metrics: { clicks: number; impressions: number; ctr: number; position: number; prev: PageMetrics['prev'] };
  topQueries: QueryMetrics[];
}

/** Assumed average CTR by (rounded) position. Adjust here; nothing else hard-codes it. */
export const ASSUMED_CTR: Array<[maxPosition: number, ctr: number]> = [
  [1.5, 0.28], [2.5, 0.15], [3.5, 0.1], [4.5, 0.07], [5.5, 0.055], [7.5, 0.04], [10.5, 0.028], [20.5, 0.01], [Infinity, 0.004],
];
export function expectedCtr(position: number): number {
  for (const [max, ctr] of ASSUMED_CTR) if (position <= max) return ctr;
  return 0.004;
}

const pct = (n: number) => `${(n * 100).toFixed(1)}%`;
const pos = (n: number) => n.toFixed(1);

export function rankOpportunities(pages: PageMetrics[], opts: { minImpressions?: number; limit?: number } = {}): Opportunity[] {
  const minImpressions = opts.minImpressions ?? 50;
  const out: Opportunity[] = [];
  for (const p of pages) {
    if (p.impressions < minImpressions) continue;
    const kinds: OpportunityKind[] = [];
    const reasons: string[] = [];
    let extra = 0;

    // 1. Ranks on page one but is clicked far less than a page at that position usually is: the title or description may not be earning the click
    if (p.position <= 10.5) {
      const exp = expectedCtr(p.position);
      if (p.ctr < exp * 0.6) {
        const gain = p.impressions * (exp - p.ctr);
        kinds.push('low_ctr');
        reasons.push(`Average position ${pos(p.position)} but CTR ${pct(p.ctr)}; pages at that position are assumed to get about ${pct(exp)}. At ${p.impressions} impressions, reaching that CTR would mean roughly ${Math.round(gain)} more clicks.`);
        extra = Math.max(extra, gain);
      }
    }
    // 2. Just off page one: a better page for the queries it already appears for can move it up
    if (p.position > 7.5 && p.position <= 20.5) {
      const target = expectedCtr(5);
      const gain = p.impressions * Math.max(0, target - p.ctr);
      if (gain >= 1) {
        kinds.push('striking_distance');
        reasons.push(`Average position ${pos(p.position)} with ${p.impressions} impressions: near the first page. If it reached about position 5 (assumed CTR ${pct(target)}) that would be roughly ${Math.round(gain)} more clicks.`);
        extra = Math.max(extra, gain);
      }
    }
    // 3. Lost traffic compared with the period before
    if (p.prev && p.prev.clicks >= 20 && p.clicks <= p.prev.clicks * 0.7) {
      const lost = p.prev.clicks - p.clicks;
      kinds.push('declining');
      reasons.push(`Clicks fell from ${p.prev.clicks} to ${p.clicks} compared with the previous period (position ${pos(p.prev.position)} to ${pos(p.position)}).`);
      extra = Math.max(extra, lost);
    }
    if (!kinds.length) continue;
    out.push({
      url: p.url,
      kinds,
      estimatedExtraClicks: Math.round(extra),
      reasons,
      metrics: { clicks: p.clicks, impressions: p.impressions, ctr: p.ctr, position: p.position, prev: p.prev },
      topQueries: [...p.queries].sort((a, b) => b.impressions - a.impressions).slice(0, 5),
    });
  }
  out.sort((a, b) => b.estimatedExtraClicks - a.estimatedExtraClicks || b.metrics.impressions - a.metrics.impressions);
  return out.slice(0, opts.limit ?? 50);
}
