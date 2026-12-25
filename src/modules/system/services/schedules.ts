import { defineJob, enqueuePeriodic } from '../../../shared/jobs/queue';
import { expireStaleApprovals } from '../../approvals/services/approvalService';
import { SeoLoop } from '../../seo-loop/models';
// importing these registers their jobs (inventory.refresh; opportunities.refresh and opportunities.follow)
import '../../url-inventory/services/siteInventoryService';
import '../../opportunities/services/opportunityService';
import '../../results/services/follow';
import { enqueueBacklinkJobs } from '../../backlinks/services/jobs';
import { enqueueScheduledRun, getState } from '../../trends/scheduled';
import { ExpertStudy } from '../../expert/models';
import { attach } from '../../expert/services/study';
import '../../expert/services/uptime';

/**
 * What runs on a schedule, as jobs in the durable queue (src/shared/jobs/queue.ts). Each is added once per period,
 * however many ticks there are, and runs on whichever host drains the queue next:
 *
 *   inventory.refresh       daily, per loop with discovery on: sitemaps, Search Console pages, URL Inspection (quota-capped)
 *   opportunities.refresh   weekly, per loop with discovery on: new pages, inventory work items, weak-quality templates
 *   opportunities.follow    daily: pull requests of published hubs (merged = live)
 *   results.follow          every 15 minutes: what became of each change (merged, live, read by Google, results)
 *   approvals.expire        daily: approvals left undecided for 21 days expire
 *   backlinks.bing          weekly, per loop, when BING_WEBMASTER_API_KEY is set: who links to us, from Bing
 *   backlinks.verify        daily: re-check the linking pages we know of
 *   expert.study            daily, per site: every page judged, competitors, AI search, what to do next (src/modules/expert)
 *   expert.watch            every 15 minutes, per site: is the website there at all (src/modules/expert/services/uptime.ts)
 *   trends.auto             every few hours (4 by default), when switched on: the pages the study puts first, and the topics it has no page for -> pull request
 */

const DAY = 86_400_000;
const MINUTE = 60_000;

defineJob({ kind: 'approvals.expire', reserveMs: 10_000, run: async () => ({ expired: await expireStaleApprovals() }) });

export async function enqueueSchedules(now = Date.now()): Promise<number> {
  let n = 0;
  const count = (r: unknown) => void (r && (r as { created?: boolean }).created && n++);
  count(await enqueuePeriodic('results.follow', {}, { scope: 'all', everyMs: 15 * MINUTE, now }));
  count(await enqueuePeriodic('approvals.expire', {}, { scope: 'all', everyMs: DAY, now }));
  count(await enqueuePeriodic('opportunities.follow', {}, { scope: 'all', everyMs: DAY, now }));
  const loops = (await SeoLoop.find({ enabled: true, discovery: { $ne: false } }, { siteUrl: 1 }).lean()) as unknown as { siteUrl: string }[];
  for (const l of loops) {
    count(await enqueuePeriodic('inventory.refresh', { siteUrl: l.siteUrl }, { scope: l.siteUrl, everyMs: DAY, now }));
    // weekly, half a day after the inventory's daily turn, so the work items read a fresh inventory
    count(await enqueuePeriodic('opportunities.refresh', { siteUrl: l.siteUrl }, { scope: l.siteUrl, everyMs: 7 * DAY, now, offsetMs: DAY / 2 }));
  }
  // every site someone attached (a loop or the automatic schedule) is studied from then on
  const auto = (await getState()).schedule;
  for (const siteUrl of new Set([...loops.map((l) => l.siteUrl), ...(auto?.enabled ? [auto.siteUrl] : [])])) await attach(siteUrl);
  const studies = (await ExpertStudy.find({ enabled: true }, { siteUrl: 1 }).lean()) as unknown as { siteUrl: string }[];
  for (const x of studies) {
    count(await enqueuePeriodic('expert.study', { siteUrl: x.siteUrl }, { scope: x.siteUrl, everyMs: DAY, now }));
    count(await enqueuePeriodic('expert.watch', { siteUrl: x.siteUrl }, { scope: x.siteUrl, everyMs: 15 * MINUTE, now }));
  }
  n += await enqueueBacklinkJobs(now);
  n += await enqueueScheduledRun(enqueuePeriodic, now);
  return n;
}
