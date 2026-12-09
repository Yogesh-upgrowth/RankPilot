import { config } from '../../../config';
import { defineJob, enqueuePeriodic } from '../../../shared/jobs/queue';
import { SeoLoop } from '../../seo-loop/models';
import { BacklinkDomain, BacklinkLink, BacklinkRun, DomainRank } from '../models';
import { getTargets } from './core';
import { syncBing, verifyLinks } from './sources';

/**
 * Backlinks on a schedule (added by the tick, see src/modules/system/services/schedules.ts):
 *   backlinks.bing     weekly, per loop site, when BING_WEBMASTER_API_KEY is set
 *   backlinks.verify   daily: re-check the linking pages we know of (BACKLINKS_VERIFY_MAX a day)
 * The Common Crawl import is monthly, from GitHub Actions (.github/workflows/backlinks-commoncrawl.yml).
 */
const DAY = 86_400_000;

defineJob<{ siteUrl: string }>({ kind: 'backlinks.bing', reserveMs: 60_000, maxAttempts: 3, run: async (p) => syncBing(p.siteUrl) });
defineJob({ kind: 'backlinks.verify', reserveMs: 120_000, maxAttempts: 2, run: async () => verifyLinks() });

export async function enqueueBacklinkJobs(now = Date.now()): Promise<number> {
  let n = 0;
  const count = (r: unknown) => void (r && (r as { created?: boolean }).created && n++);
  if (config.backlinks.bingKey) {
    const loops = (await SeoLoop.find({ enabled: true }, { siteUrl: 1 }).lean()) as unknown as { siteUrl: string }[];
    for (const l of loops) count(await enqueuePeriodic('backlinks.bing', { siteUrl: l.siteUrl }, { scope: l.siteUrl, everyMs: 7 * DAY, now, offsetMs: DAY / 4 }));
  }
  if (await BacklinkLink.exists({})) count(await enqueuePeriodic('backlinks.verify', {}, { scope: 'all', everyMs: DAY, now, offsetMs: DAY / 3 }));
  return n;
}

/** For the status page and the UI: which sources are set up, what we hold, and the last runs. */
export async function backlinkStatus() {
  const t = await getTargets();
  const [bySource, links, ranks, lastRuns] = await Promise.all([
    BacklinkDomain.aggregate([{ $group: { _id: { source: '$source', target: '$target' }, n: { $sum: 1 }, release: { $max: '$release' }, lastSeen: { $max: '$lastSeen' } } }]),
    BacklinkLink.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]),
    DomainRank.countDocuments({}),
    BacklinkRun.aggregate([{ $sort: { at: -1 } }, { $group: { _id: '$source', at: { $first: '$at' }, counts: { $first: '$counts' }, note: { $first: '$note' }, error: { $first: '$error' } } }]),
  ]);
  const last = Object.fromEntries((lastRuns as { _id: string; at: Date; counts: unknown; note: string | null; error: string | null }[]).map((r) => [r._id, { at: r.at, counts: r.counts, note: r.note, error: r.error }]));
  return {
    targets: t,
    sources: [
      { name: 'bing', label: 'Bing Webmaster Tools (who links to us)', configured: Boolean(config.backlinks.bingKey), missing: config.backlinks.bingKey ? null : 'BING_WEBMASTER_API_KEY', schedule: 'weekly', lastRun: last.bing ?? null },
      { name: 'gsc', label: 'Search Console Links export (CSV upload)', configured: true, missing: null, schedule: 'by hand', lastRun: last.gsc ?? null },
      { name: 'csv', label: 'Any other backlinks CSV', configured: true, missing: null, schedule: 'by hand', lastRun: last.csv ?? null },
      { name: 'commoncrawl', label: 'Common Crawl web graph (competitors and authority)', configured: true, missing: null, schedule: 'monthly, GitHub Actions', lastRun: last.commoncrawl ?? null },
      { name: 'verify', label: 'Our own re-check of each linking page', configured: true, missing: null, schedule: 'daily', lastRun: last.verify ?? null },
    ],
    held: {
      referringDomains: (bySource as { _id: { source: string; target: string }; n: number; release: string | null; lastSeen: Date }[]).map((r) => ({ source: r._id.source, target: r._id.target, n: r.n, release: r.release, lastSeen: r.lastSeen })),
      links: Object.fromEntries((links as { _id: string; n: number }[]).map((l) => [l._id, l.n])),
      rankedDomains: ranks,
    },
  };
}
