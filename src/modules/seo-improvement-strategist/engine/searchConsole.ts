import { rankOpportunities, type PageMetrics } from '../../search-console/engine/opportunities';
import { PRIORITIES, type Priority, type Recommendation } from '../types';
import { clip } from './util';

export interface GscContext {
  pages: PageMetrics[];
  /** length of the period the snapshot covers, for the sentence */
  days: number | null;
}

/** Same page, whatever the trailing slash, www or fragment. */
export function normUrl(u: string): string {
  try {
    const x = new URL(u);
    return `${x.hostname.toLowerCase().replace(/^www\./, '')}${x.pathname.replace(/\/+$/, '') || '/'}${x.search}`;
  } catch {
    return u.trim().toLowerCase();
  }
}

export function gscIndex(c: GscContext): Map<string, PageMetrics> {
  return new Map(c.pages.map((p) => [normUrl(p.url), p]));
}

/** A page needs this many impressions before the numbers may move a recommendation up a tier. */
export const BUMP_MIN_IMPRESSIONS = 100;

/**
 * Adds the page's Search Console numbers to a page-scope recommendation and one honest sentence to its priority reason. When the
 * page has real visibility, a medium, low or optional item moves up at most ONE tier (so optional never passes low, and a low item
 * never reaches high). Ordering inside a tier by impressions is done by the caller.
 */
export function applySearchConsole(rec: Omit<Recommendation, 'id'>, idx: Map<string, PageMetrics>, ctx: GscContext): void {
  if (rec.scope !== 'page') return;
  const m = idx.get(normUrl(rec.pageUrl));
  if (!m) return;
  const kinds = rankOpportunities([m], { minImpressions: 0, limit: 1 })[0]?.kinds ?? [];
  rec.evidence.searchConsole = {
    impressions: m.impressions,
    clicks: m.clicks,
    ctr: m.ctr,
    position: m.position,
    topQueries: [...m.queries].sort((a, b) => b.impressions - a.impressions).slice(0, 3).map((q) => q.query),
    kinds,
    days: ctx.days,
  };
  const period = ctx.days ? `in the last ${ctx.days} days` : 'in the Search Console period';
  let sentence = `This page had ${m.impressions} impression${m.impressions === 1 ? '' : 's'} and ${m.clicks} click${m.clicks === 1 ? '' : 's'} ${period}.`;
  if (m.impressions >= BUMP_MIN_IMPRESSIONS && (rec.priority === 'medium' || rec.priority === 'low' || rec.priority === 'optional')) {
    const next: Priority = PRIORITIES[PRIORITIES.indexOf(rec.priority) - 1]!;
    rec.priority = next;
    sentence += ' It was moved up one priority level because the page already has search visibility.';
  }
  rec.priorityReason = clip(`${rec.priorityReason} ${sentence}`, 400);
}
