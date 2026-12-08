import mongoose from 'mongoose';
import { logger } from '../../shared/logger';
import type { TargetMarket, VolumeDetail } from '../seo-research/types';
import { checkSerp, checkVolume, compareSerps, type CheckResult } from './engine';
import { Check, type SubjectType } from './models';

/**
 * Writing check results. Only the model and the pure checks are imported here, so any module can record checks
 * without import cycles. Without a database connection nothing is written (scripts, unit tests).
 */
const dbUp = () => mongoose.connection.readyState === 1;
export const marketKey = (keyword: string, t: TargetMarket) => `${keyword}|${t.country.toUpperCase()}|${t.language.toLowerCase()}`;

/** Saves one subject's results; checks that no longer apply to it are removed. */
export async function record(subjectType: SubjectType, subject: string, results: CheckResult[], context: Record<string, unknown> = {}, opts: { replace?: boolean } = {}): Promise<void> {
  if (!dbUp() || !results.length) return;
  const at = new Date();
  await Check.bulkWrite(
    results.map((x) => ({
      updateOne: {
        filter: { subjectType, subject, checkId: x.checkId },
        update: { $set: { status: x.status, title: x.title, detail: x.detail, evidence: x.evidence ?? null, context, checkedAt: at } },
        upsert: true,
      },
    })),
    { ordered: false },
  );
  if (opts.replace) await Check.deleteMany({ subjectType, subject, checkId: { $nin: results.map((x) => x.checkId) } });
}

/** Volume checks for the keywords of a research run (or a lookup); `owned` is our Search Console data per keyword. */
export async function verifyKeywordVolumes(rows: { keyword: string; volume: VolumeDetail | undefined; owned?: { impressions: number; position: number; days: number } | null }[], target: TargetMarket, ttlDays: number, context: Record<string, unknown> = {}) {
  const counts = { pass: 0, warn: 0, fail: 0, unverified: 0 };
  for (const row of rows) {
    if (!row.volume) continue;
    const results = checkVolume(row.volume, { ttlDays, owned: row.owned ?? null });
    for (const x of results) counts[x.status] += 1;
    await record('keyword_volume', marketKey(row.keyword, target), results, context, { replace: true }).catch((e) => logger.warn({ err: (e as Error).message }, 'volume checks not saved'));
  }
  return counts;
}

export async function recordSerp(keyword: string, target: TargetMarket, res: Parameters<typeof checkSerp>[0]) {
  await record('serp', marketKey(keyword, target), checkSerp(res), { source: res.source }).catch((e) => logger.warn({ err: (e as Error).message }, 'search result checks not saved'));
}

export async function recordSerpCrossCheck(keyword: string, target: TargetMarket, a: Parameters<typeof compareSerps>[0], b: Parameters<typeof compareSerps>[1]) {
  const result = compareSerps(a, b);
  await record('serp', marketKey(keyword, target), [result], { sources: [a.source, b.source] }).catch((e) => logger.warn({ err: (e as Error).message }, 'search cross-check not saved'));
  return result;
}
