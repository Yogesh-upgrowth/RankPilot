import { drainJobs, type DrainResult } from '../../../shared/jobs/queue';
import { logger } from '../../../shared/logger';
import { hasTime, workDeadline } from '../../../shared/runtime/background';
import { recoverInterruptedRuns } from '../../autopilot/services/autopilotService';
import { recoverInterruptedBenchmarks } from '../../competitor-benchmark/services/benchmarkService';
import { recoverInterruptedScans } from '../../search-gaps/services/searchGapService';
import { recoverInterruptedAudits } from '../../seo-auditor/services/auditService';
import { progressOpenSites, recoverInterruptedSites } from '../../seo-auditor/services/siteAuditService';
import { advanceDueCycles, startDueCycles } from '../../seo-loop/services/loopService';
import { advanceDraftingCampaigns } from '../../campaigns/service';
import { recoverInterruptedInventories } from '../../url-inventory/services/inventoryService';
import { SystemState } from '../models';
import { enqueueSchedules } from './schedules';

export interface TickResult {
  source: string;
  at: string;
  tookMs: number;
  recovered: { audits: number; siteAudits: number; runs: number; scans: number; inventories: number; benchmarks: number };
  siteAuditsProgressed: number;
  cyclesStarted: number;
  cyclesAdvanced: number;
  /** scheduled jobs added to the queue by this tick */
  scheduled: number;
  /** what the job queue ran in this tick */
  jobs: DrainResult | null;
  errors: string[];
}

/**
 * One pass of housekeeping, safe to run from any instance at any time (every action claims its job atomically):
 * recover work whose worker stopped, finish site audits, start due loop cycles and advance waiting ones, add the
 * scheduled jobs that are due, and run queued jobs until the time budget is spent.
 * Vercel Cron and the GitHub Actions heartbeat call it every 15 minutes (the heartbeat alone is often hours late), the
 * always-on worker and a long-running server every minute; it is also cheap to call by hand.
 */
export async function runTick(source: string): Promise<TickResult> {
  const started = Date.now();
  const deadline = workDeadline();
  const r: TickResult = { source, at: new Date().toISOString(), tookMs: 0, recovered: { audits: 0, siteAudits: 0, runs: 0, scans: 0, inventories: 0, benchmarks: 0 }, siteAuditsProgressed: 0, cyclesStarted: 0, cyclesAdvanced: 0, scheduled: 0, jobs: null, errors: [] };
  const step = async (name: string, f: () => Promise<void>) => {
    try {
      await f();
    } catch (err) {
      r.errors.push(`${name}: ${(err as Error).message}`.slice(0, 300));
      logger.warn({ err: (err as Error).message, step: name }, 'tick step failed');
    }
  };
  await step('audits', async () => void (r.recovered.audits = await recoverInterruptedAudits()));
  await step('site audits', async () => void (r.recovered.siteAudits = await recoverInterruptedSites()));
  await step('site progress', async () => void (r.siteAuditsProgressed = await progressOpenSites(deadline)));
  await step('autopilot', async () => void (r.recovered.runs = await recoverInterruptedRuns()));
  await step('scans', async () => void (r.recovered.scans = await recoverInterruptedScans()));
  await step('inventories', async () => void (r.recovered.inventories = await recoverInterruptedInventories()));
  await step('competitor analyses', async () => void (r.recovered.benchmarks = await recoverInterruptedBenchmarks()));
  await step('loop schedule', async () => void (r.cyclesStarted = (await startDueCycles(deadline)).length));
  await step('loop cycles', async () => void (r.cyclesAdvanced = await advanceDueCycles(deadline)));
  await step('campaigns', async () => void (await advanceDraftingCampaigns(deadline)));
  // scheduled work goes through the durable job queue; the loop above always comes first
  await step('schedules', async () => void (r.scheduled = await enqueueSchedules()));
  if (hasTime(deadline, 30_000)) await step('jobs', async () => void (r.jobs = await drainJobs({ deadline })));
  r.tookMs = Date.now() - started;
  // record ticks that matter (cron, manual), not the every-minute housekeeping of a long-running server
  if (source !== 'interval') {
    await SystemState.updateOne({ key: 'tick' }, { $set: { value: r } }, { upsert: true }).catch(() => undefined);
    // and the last tick of each source, so the status page can tell that the heartbeat runs even right after the daily cron
    await SystemState.updateOne({ key: `tick:${source}` }, { $set: { value: { at: r.at, tookMs: r.tookMs, errors: r.errors.length } } }, { upsert: true }).catch(() => undefined);
  }
  return r;
}
