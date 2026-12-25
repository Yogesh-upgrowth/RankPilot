import { SeoChange } from '../../results/models';
import type { LeanDoc } from '../models';

/** What each kind of change did on this site, from its own measured results. */
export interface Lesson {
  change: string;
  better: number;
  worse: number;
  same: number;
  /** RankPilot no longer makes this change here: it did harm more often than good */
  stopped: boolean;
}
const ENOUGH = 5;

export async function learned(siteUrl: string): Promise<Lesson[]> {
  const rows = (await SeoChange.find({ siteUrl, 'checkpoints.0': { $exists: true }, status: { $nin: ['undone', 'not_live'] }, 'source.kind': { $ne: 'links' } }, { changes: 1, checkpoints: 1 }).lean()) as LeanDoc[];
  const by = new Map<string, Lesson>();
  for (const r of rows) {
    // the last reading that says something counts, once per page and kind of change
    const last = [...(r.checkpoints as { verdict: string }[])].reverse().find((c) => ['better', 'worse', 'no_clear_change'].includes(c.verdict));
    if (!last) continue;
    for (const change of new Set((r.changes as { type?: string }[]).map((c) => c.type).filter((t): t is string => Boolean(t)))) {
      const l = by.get(change) ?? { change, better: 0, worse: 0, same: 0, stopped: false };
      l[last.verdict === 'no_clear_change' ? 'same' : (last.verdict as 'better' | 'worse')]++;
      by.set(change, l);
    }
  }
  return [...by.values()].map((l) => ({ ...l, stopped: l.better + l.worse >= ENOUGH && l.worse > l.better * 1.5 })).sort((a, b) => b.better + b.worse + b.same - (a.better + a.worse + a.same));
}
