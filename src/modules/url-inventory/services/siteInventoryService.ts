import { config } from '../../../config';
import { NotFoundError } from '../../../shared/errors';
import { defineJob, enqueue, type JobContext } from '../../../shared/jobs/queue';
import { logger } from '../../../shared/logger';
import { hasTime, sleep } from '../../../shared/runtime/background';
import { gscRuntime } from '../../search-console/client/googleClient';
import { adapterFor } from '../../site-model/adapters';
import type { PageMetrics } from '../../search-console/engine/opportunities';
import * as gsc from '../../search-console/services/gscService';
import { templatePattern } from '../../search-gaps/services/templates';
import { classify } from '../engine/classify';
import { inProperty, normalizeUrl } from '../engine/sitemap';
import { InventoryPage, InventorySite, type LeanDoc } from '../models';
import type { Bucket } from '../types';
import { collectSitemapUrls, inventoryDeps, originOf } from './inventoryService';
import { RobotsService } from '../../scraper/services/robotsService';

/**
 * The continuous URL inventory of a property. A daily job (inventory.refresh, run by the job queue):
 *   1. collects every URL the sitemaps list and every page Search Console shows (once a day),
 *   2. asks URL Inspection about as many URLs as today's budget allows (INVENTORY_DAILY_INSPECTIONS, inside Google's
 *      2,000 per property per day), most useful first: never-inspected URLs, then the oldest answers,
 *   3. records each URL's bucket, and every change of bucket (a D page that becomes A after a fix is a win to report).
 * Work stops at the invocation deadline and continues in the next drain of the queue, so a 30,000-URL site is covered
 * over a few weeks without ever exceeding the quota. Read-only towards Google: nothing is submitted or requested.
 */

const DAY = 86_400_000;
const COLLECT_EVERY_MS = 20 * 3600_000;
/** answers older than this are asked again (pages that are not indexed change faster) */
const RECHECK_AFTER_MS: Record<Bucket, number> = { A: 30 * DAY, B: 14 * DAY, C: 14 * DAY, D: 10 * DAY, unknown: 0 };
const MAX_SITEMAPS = 80;
const BATCH = 500;

const today = (now = Date.now()) => new Date(now).toISOString().slice(0, 10);

/** Replaceable in tests. */
export const siteInventoryDeps = { pauseMs: 120 };

async function collect(siteUrl: string, notes: string[]): Promise<{ urls: number; fromSitemaps: number; fromSearchConsole: number }> {
  const token = await gsc.getAccessToken().catch(() => null);
  const client = gscRuntime.client;
  const seen = new Map<string, { sources: Set<string>; impressions: number; clicks: number; position: number | null }>();
  // paths the site removed on purpose are not part of its inventory (they would only spend inspection quota)
  const ignored = adapterFor(siteUrl).ignoredPaths ?? [];
  const add = (raw: string, source: string, m?: PageMetrics) => {
    const url = normalizeUrl(raw);
    if (!url || !inProperty(url, siteUrl)) return;
    if (ignored.length && ignored.some((re) => re.test(new URL(url).pathname))) return;
    const r = seen.get(url) ?? { sources: new Set<string>(), impressions: 0, clicks: 0, position: null };
    r.sources.add(source);
    if (m) {
      r.impressions = Math.max(r.impressions, m.impressions);
      r.clicks = Math.max(r.clicks, m.clicks);
      r.position = m.position;
    }
    seen.set(url, r);
  };
  const snap = await gsc.latestSnapshot(siteUrl);
  if (snap) for (const m of snap.pages as PageMetrics[]) add(m.url, 'search_console', m);
  else notes.push('No Search Console snapshot is stored yet; pages are collected from the sitemaps only.');
  const roots = new Set<string>();
  try {
    if (token) for (const s of await client.listSitemaps(token, siteUrl)) roots.add(s);
    else notes.push('Search Console is not connected; pages are collected from the sitemaps only.');
  } catch (e) {
    notes.push(`Search Console sitemap list not read: ${e instanceof Error ? e.message : 'failed'}`);
  }
  const origin = originOf(siteUrl);
  if (origin && roots.size === 0) for (const s of (await new RobotsService().get(origin)).sitemaps) roots.add(s);
  if (origin && roots.size === 0) roots.add(`${origin}/sitemap.xml`);
  let fromSitemaps = 0;
  for (const u of await collectSitemapUrls([...roots], notes, MAX_SITEMAPS)) {
    add(u, 'sitemap');
    fromSitemaps++;
  }
  const now = new Date();
  const rows = [...seen.entries()];
  for (let i = 0; i < rows.length; i += BATCH) {
    await InventoryPage.bulkWrite(
      rows.slice(i, i + BATCH).map(([url, r]) => ({
        updateOne: {
          filter: { siteUrl, url },
          update: {
            $set: { sources: [...r.sources], impressions: r.impressions, clicks: r.clicks, position: r.position, template: templatePattern(url), lastSeenAt: now, missingSince: null },
            $setOnInsert: { siteUrl, url, firstSeenAt: now, bucket: r.impressions > 0 ? 'A' : 'unknown', inspected: false, indexed: r.impressions > 0 ? true : null },
          },
          upsert: true,
        },
      })),
      { ordered: false },
    );
  }
  // URLs no longer listed anywhere (or removed on purpose) are kept with the date, not deleted: their history matters
  await InventoryPage.updateMany({ siteUrl, lastSeenAt: { $lt: now }, missingSince: null }, { $set: { missingSince: now } });
  return { urls: rows.length, fromSitemaps, fromSearchConsole: snap ? (snap.pages as unknown[]).length : 0 };
}

/** The next URLs to inspect, most useful first. */
async function nextToInspect(siteUrl: string, n: number): Promise<LeanDoc[]> {
  if (n <= 0) return [];
  // pages that were just changed: their date was cleared to ask for a new look (an empty date never matches "older than")
  const asked = (await InventoryPage.find({ siteUrl, inspected: true, inspectedAt: null, missingSince: null }).sort({ impressions: -1 }).limit(n).lean()) as LeanDoc[];
  // then never inspected (a failed attempt sets inspectedAt, so it goes to the back of the line)
  const fresh = [...asked, ...(asked.length < n ? ((await InventoryPage.find({ siteUrl, inspected: false, missingSince: null }).sort({ inspectedAt: 1, impressions: 1, firstSeenAt: 1 }).limit(n - asked.length).lean()) as LeanDoc[]) : [])];
  if (fresh.length >= n) return fresh;
  const now = Date.now();
  const stale = (await InventoryPage.find({
    siteUrl,
    inspected: true,
    missingSince: null,
    $or: (['A', 'B', 'C', 'D'] as Bucket[]).map((b) => ({ bucket: b, inspectedAt: { $lt: new Date(now - RECHECK_AFTER_MS[b]) } })),
  }).sort({ inspectedAt: 1 }).limit(n - fresh.length).lean()) as LeanDoc[];
  return [...fresh, ...stale];
}

/** Bucket counts, overall and per URL template (the unit of a fix on a data-driven site). */
export async function summarize(siteUrl: string) {
  const [byBucket, byTemplate, inspected, total] = await Promise.all([
    InventoryPage.aggregate([{ $match: { siteUrl, missingSince: null } }, { $group: { _id: '$bucket', n: { $sum: 1 } } }]),
    InventoryPage.aggregate([{ $match: { siteUrl, missingSince: null } }, { $group: { _id: { t: '$template', b: '$bucket' }, n: { $sum: 1 }, impressions: { $sum: '$impressions' } } }]),
    InventoryPage.countDocuments({ siteUrl, missingSince: null, inspected: true }),
    InventoryPage.countDocuments({ siteUrl, missingSince: null }),
  ]);
  const counts: Record<Bucket, number> = { A: 0, B: 0, C: 0, D: 0, unknown: 0 };
  for (const r of byBucket as { _id: Bucket; n: number }[]) counts[r._id] = r.n;
  const templates = new Map<string, { template: string; total: number; impressions: number } & Record<Bucket, number>>();
  for (const r of byTemplate as { _id: { t: string; b: Bucket }; n: number; impressions: number }[]) {
    const e = templates.get(r._id.t) ?? { template: r._id.t, total: 0, impressions: 0, A: 0, B: 0, C: 0, D: 0, unknown: 0 };
    e[r._id.b] += r.n;
    e.total += r.n;
    e.impressions += r.impressions;
    templates.set(r._id.t, e);
  }
  return { total, inspected, ...counts, templates: [...templates.values()].sort((a, b) => b.total - a.total).slice(0, 60) };
}

export interface RefreshResult {
  collected: boolean;
  inspected: number;
  changed: number;
  remainingToday: number;
  quotaHit: boolean;
}

/** One pass of the daily refresh. Returns early at the deadline; call again (the job reschedules itself) to continue. */
export async function refreshInventory(siteUrl: string, deadline: number): Promise<RefreshResult> {
  const notes: string[] = [];
  let site = (await InventorySite.findOneAndUpdate({ siteUrl }, { $setOnInsert: { siteUrl } }, { upsert: true, new: true }).lean()) as LeanDoc;
  const out: RefreshResult = { collected: false, inspected: 0, changed: 0, remainingToday: 0, quotaHit: false };
  if (!site.lastCollectedAt || Date.now() - new Date(site.lastCollectedAt).getTime() > COLLECT_EVERY_MS) {
    const c = await collect(siteUrl, notes);
    site = (await InventorySite.findOneAndUpdate({ siteUrl }, { $set: { lastCollectedAt: new Date(), collect: { ...c, at: new Date() }, notes: notes.slice(0, 20) } }, { new: true }).lean()) as LeanDoc;
    out.collected = true;
  }
  const day = today();
  let used = site.quota?.day === day ? Number(site.quota.used ?? 0) : 0;
  const budget = config.discovery.dailyInspections;
  const quotaHitToday = site.quotaHitAt && today(new Date(site.quotaHitAt).getTime()) === day;
  const transitions: { at: Date; url: string; from: Bucket; to: Bucket }[] = [];
  if (!quotaHitToday && used < budget && hasTime(deadline, 20_000)) {
    const token = await gsc.getAccessToken().catch(() => null);
    const list = token ? await nextToInspect(siteUrl, Math.min(budget - used, 400)) : [];
    // four at a time stays far below Google's 600 a minute, and a site of thousands of pages is known within days
    const ask = async (): Promise<void> => {
      for (let r = list.shift(); r && !out.quotaHit && hasTime(deadline, 15_000); r = list.shift()) {
        try {
          const ins = await gscRuntime.client.inspectUrl(token!, siteUrl, r.url);
          used++;
          out.inspected++;
          const c = classify(ins, r.impressions ?? 0);
          const from = (r.bucket ?? 'unknown') as Bucket;
          const set: Record<string, unknown> = { inspected: true, inspectedAt: new Date(), coverageState: ins.coverageState, indexingState: ins.indexingState, pageFetchState: ins.pageFetchState, googleCanonical: ins.googleCanonical, userCanonical: ins.userCanonical, lastCrawlTime: ins.lastCrawlTime, indexed: c.indexed, bucket: c.bucket, reason: c.reason, action: c.action };
          if (from !== c.bucket && r.inspected) {
            set.history = [...((r.history ?? []) as unknown[]), { at: new Date(), from, to: c.bucket }].slice(-8);
            transitions.push({ at: new Date(), url: r.url, from, to: c.bucket });
            out.changed++;
          }
          await InventoryPage.updateOne({ _id: r._id }, { $set: set });
        } catch (e) {
          if (e instanceof Error && /quota|rate/i.test(e.message)) {
            out.quotaHit = true;
            await InventorySite.updateOne({ siteUrl }, { $set: { quotaHitAt: new Date() } });
            return;
          }
          logger.debug({ err: (e as Error).message }, 'inspection failed');
          await InventoryPage.updateOne({ _id: r._id }, { $set: { inspectedAt: new Date() } }); // try others first next time
        }
        if (out.inspected % 25 === 0) await InventorySite.updateOne({ siteUrl }, { $set: { quota: { day, used } } });
        await sleep(siteInventoryDeps.pauseMs);
      }
    };
    await Promise.all([ask(), ask(), ask(), ask()]);
  }
  const summary = await summarize(siteUrl);
  await InventorySite.updateOne(
    { siteUrl },
    { $set: { quota: { day, used }, summary, lastRunAt: new Date(), ...(out.collected ? {} : {}) }, ...(transitions.length ? { $push: { transitions: { $each: transitions, $slice: -50 } } } : {}) },
  );
  out.remainingToday = out.quotaHit ? 0 : Math.max(0, budget - used);
  return out;
}

defineJob<{ siteUrl: string }>({
  kind: 'inventory.refresh',
  reserveMs: 60_000,
  maxAttempts: 4,
  run: async ({ siteUrl }, ctx: JobContext) => {
    const r = await refreshInventory(siteUrl, ctx.deadline);
    // more URLs to inspect today and quota left: continue in the next drain (a minute from now)
    const pending = r.remainingToday > 0 && (await nextToInspect(siteUrl, 1)).length > 0;
    if (pending && r.inspected > 0) ctx.later(60_000, `${r.inspected} inspected; continuing (${r.remainingToday} left today).`);
    return r;
  },
});

/** Starts (or joins) today's refresh now. */
export async function requestRefresh(siteUrl: string): Promise<{ jobId: string; created: boolean }> {
  const j = await enqueue('inventory.refresh', { siteUrl }, { key: `inventory.refresh:${siteUrl}:manual:${today()}` });
  return { jobId: j.id, created: j.created };
}

export async function siteInventory(siteUrl: string) {
  const s = (await InventorySite.findOne({ siteUrl }).lean()) as LeanDoc | null;
  if (!s) throw new NotFoundError('URL inventory for this property (start a refresh first)');
  const day = today();
  return {
    siteUrl,
    summary: s.summary ?? null,
    quota: { day, used: s.quota?.day === day ? s.quota.used : 0, budget: config.discovery.dailyInspections, hitToday: Boolean(s.quotaHitAt && today(new Date(s.quotaHitAt).getTime()) === day) },
    lastCollectedAt: s.lastCollectedAt,
    collect: s.collect,
    lastRunAt: s.lastRunAt,
    transitions: ((s.transitions ?? []) as unknown[]).slice(-20).reverse(),
    notes: s.notes ?? [],
  };
}

export async function inventoryPages(q: { siteUrl: string; bucket?: Bucket; template?: string; page: number; limit: number }) {
  const filter: Record<string, unknown> = { siteUrl: q.siteUrl, missingSince: null };
  if (q.bucket) filter.bucket = q.bucket;
  if (q.template) filter.template = q.template;
  const [rows, total] = await Promise.all([
    InventoryPage.find(filter, { _id: 0, url: 1, template: 1, bucket: 1, reason: 1, action: 1, impressions: 1, clicks: 1, coverageState: 1, inspectedAt: 1, googleCanonical: 1, history: 1 }).sort({ impressions: -1, url: 1 }).skip((q.page - 1) * q.limit).limit(q.limit).lean(),
    InventoryPage.countDocuments(filter),
  ]);
  return { total, page: q.page, limit: q.limit, pages: rows };
}

/** URLs of a template in one bucket (samples for work items). */
export async function sampleUrls(siteUrl: string, template: string, bucket: Bucket, n = 5): Promise<{ url: string; reason: string; impressions: number }[]> {
  return (await InventoryPage.find({ siteUrl, template, bucket, missingSince: null }, { _id: 0, url: 1, reason: 1, impressions: 1 }).sort({ impressions: -1 }).limit(n).lean()) as unknown as { url: string; reason: string; impressions: number }[];
}

/** Reasons Google gave for not indexing, counted per template (technical causes first). */
export async function reasonsByTemplate(siteUrl: string, bucket: Bucket): Promise<{ template: string; reason: string; n: number }[]> {
  const rows = await InventoryPage.aggregate([{ $match: { siteUrl, bucket, missingSince: null } }, { $group: { _id: { t: '$template', r: '$reason' }, n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 50 }]);
  return (rows as { _id: { t: string; r: string }; n: number }[]).map((r) => ({ template: r._id.t, reason: r._id.r, n: r.n }));
}

export { inventoryDeps };
