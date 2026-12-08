import { AppError, NotFoundError } from '../../../shared/errors';
import { logger } from '../../../shared/logger';
import { gscRuntime } from '../../search-console/client/googleClient';
import type { PageMetrics } from '../../search-console/engine/opportunities';
import * as gsc from '../../search-console/services/gscService';
import { BROWSER_USER_AGENT, mayUseBrowserUa } from '../../scraper/services/browserUaFallback';
import { fetchWithSiteToken } from '../../scraper/utils/siteToken';
import { validateAuditUrl } from '../../seo-auditor/scanner/urlValidation';
import { classify } from '../engine/classify';
import { inProperty, normalizeUrl, parseSitemap } from '../engine/sitemap';
import { UrlInventory, type LeanDoc } from '../models';
import type { Bucket, DiscoverBody, InventoryUrl, UrlSource } from '../types';
import { runInBackground } from '../../../shared/runtime/background';
import { createLeased, isUnheld, orphanFilter, releaseLease } from '../../../shared/runtime/lease';

/** Replaceable in tests so nothing contacts the network. */
export const inventoryDeps = {
  /** Up to 3 tries: some sites drop the first request. The last try uses a browser user agent, only for a site the user verified in Search Console. */
  fetchText: async (url: string): Promise<string> => {
    const v = await validateAuditUrl(url);
    let last: unknown;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const headers: Record<string, string> = { accept: 'application/xml,text/xml,*/*' };
        if (attempt === 3 && (await mayUseBrowserUa(v.url))) headers['user-agent'] = BROWSER_USER_AGENT;
        const res = await fetchWithSiteToken(v.url, { signal: AbortSignal.timeout(attempt === 3 ? 30000 : 15000), headers });
        if (!res.ok) throw new AppError(502, 'SITEMAP_FETCH_FAILED', `The sitemap answered ${res.status}.`);
        return (await res.text()).slice(0, 12_000_000);
      } catch (e) {
        last = e;
        if (e instanceof AppError) break; // an HTTP answer will not change on retry
        await sleep(1500 * attempt);
      }
    }
    const cause = last instanceof Error ? ((last as Error & { cause?: { code?: string } }).cause?.code ?? last.name) : 'failed';
    throw last instanceof AppError ? last : new AppError(502, 'SITEMAP_FETCH_FAILED', `The site did not answer (${cause}).`);
  },
  pauseMs: 150,
  sitemapPauseMs: 300,
  maxSitemaps: 30,
  maxDepth: 2,
};

const running = new Map<string, Promise<void>>();
/** Resolves when no run is active (tests). */
export async function inventoryIdle(): Promise<void> {
  while (running.size) await Promise.allSettled([...running.values()]);
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function startDiscovery(body: DiscoverBody, actor = 'anonymous'): Promise<string> {
  const { doc, lease } = await createLeased<LeanDoc>(UrlInventory, { status: 'queued', request: body, actor });
  const id = String(doc._id);
  const p = runInBackground('url-inventory', async () => {
    try {
      await execute(id, body);
    } catch (err) {
      logger.error({ err, inventoryId: id }, 'url inventory crashed');
    } finally {
      await releaseLease(UrlInventory, id, lease);
    }
  }).finally(() => running.delete(id));
  running.set(id, p);
  return id;
}

/** Runs whose worker stopped (lease expired) are marked failed so a person can start them again. */
export async function recoverInterruptedInventories(ids?: string[]): Promise<number> {
  const r = await UrlInventory.updateMany(
    { ...orphanFilter(['queued', 'running']), ...(ids ? { _id: { $in: ids } } : {}) },
    { $set: { status: 'failed', lease: null, error: { code: 'INTERRUPTED', message: 'The server stopped while this run was in progress. Start it again.' }, finishedAt: new Date() } },
  );
  return r.modifiedCount;
}

export async function getInventory(id: string, bucket?: Bucket) {
  let d = (await UrlInventory.findById(id).lean().catch(() => null)) as LeanDoc | null;
  if (!d) throw new NotFoundError('URL inventory');
  if (['queued', 'running'].includes(d.status) && isUnheld(d) && !running.has(id) && (await recoverInterruptedInventories([id]))) d = (await UrlInventory.findById(id).lean()) as LeanDoc;
  const urls = (d.urls as InventoryUrl[]).filter((u) => !bucket || u.bucket === bucket);
  return { id: String(d._id), status: d.status, progress: d.progress, summary: d.summary, notes: d.notes, urls, error: d.error ?? null };
}

export const originOf = (siteUrl: string): string | null => {
  try {
    return siteUrl.startsWith('sc-domain:') ? `https://${siteUrl.slice('sc-domain:'.length)}` : new URL(siteUrl).origin;
  } catch {
    return null;
  }
};

/** Walks sitemaps (and sitemap indexes) a few levels deep. A sitemap that fails is noted, never fatal. */
export async function collectSitemapUrls(roots: string[], notes: string[], maxSitemaps = inventoryDeps.maxSitemaps): Promise<string[]> {
  const seen = new Set<string>();
  const urls: string[] = [];
  let queue = roots.map((u) => ({ u, depth: 0 }));
  while (queue.length && seen.size < maxSitemaps) {
    const { u, depth } = queue.shift()!;
    if (seen.has(u)) continue;
    seen.add(u);
    try {
      const parsed = parseSitemap(await inventoryDeps.fetchText(u));
      urls.push(...parsed.urls);
      if (depth < inventoryDeps.maxDepth) queue.push(...parsed.sitemaps.map((s) => ({ u: s, depth: depth + 1 })));
      await sleep(inventoryDeps.sitemapPauseMs);
    } catch (e) {
      notes.push(`Sitemap not read (${u}): ${e instanceof Error ? e.message : 'failed'}`);
    }
  }
  queue = [];
  return urls;
}

async function execute(id: string, req: DiscoverBody): Promise<void> {
  const notes: string[] = [];
  const rows = new Map<string, InventoryUrl>();
  const blank = (url: string): InventoryUrl => ({ url, sources: [], impressions: 0, clicks: 0, inspected: false, indexed: null, coverageState: null, googleCanonical: null, lastCrawlTime: null, bucket: 'unknown', reason: '', action: '' });
  const add = (raw: string, source: UrlSource, m?: { impressions: number; clicks: number }) => {
    const url = normalizeUrl(raw);
    if (!url || !inProperty(url, req.siteUrl)) return;
    const r = rows.get(url) ?? blank(url);
    if (!r.sources.includes(source)) r.sources.push(source);
    if (m) {
      r.impressions = Math.max(r.impressions, m.impressions);
      r.clicks = Math.max(r.clicks, m.clicks);
    }
    rows.set(url, r);
  };
  const summarize = (extra: Record<string, unknown> = {}) => {
    const all = [...rows.values()];
    const by = (b: Bucket) => all.filter((u) => u.bucket === b).length;
    return { total: all.length, inspected: all.filter((u) => u.inspected).length, A: by('A'), B: by('B'), C: by('C'), D: by('D'), unknown: by('unknown'), ...extra };
  };
  const save = (extra: Record<string, unknown> = {}) => UrlInventory.updateOne({ _id: id }, { $set: { urls: [...rows.values()], summary: summarize(), notes, ...extra } });
  const progress = (phase: string, done: number, total: number) => ({ phase, done, total });

  try {
    await save({ status: 'running', progress: progress('collecting', 0, 0) });
    const token = await gsc.getAccessToken();
    const client = gscRuntime.client;

    // 1. pages Search Console already shows (they have impressions, so Google has them indexed)
    let snap = await gsc.latestSnapshot(req.siteUrl);
    if (!snap) {
      notes.push('No Search Console data was stored for this property, so it was pulled now (last 90 days).');
      snap = (await gsc.getSnapshot(String((await gsc.sync({ siteUrl: req.siteUrl, days: 90 })).id))) as LeanDoc;
    }
    for (const m of snap.pages as PageMetrics[]) add(m.url, 'search_console', { impressions: m.impressions, clicks: m.clicks });

    // 2. every URL the sitemaps list, including pages Google may not know
    const roots = new Set<string>();
    try {
      for (const s of await client.listSitemaps(token, req.siteUrl)) roots.add(s);
    } catch (e) {
      notes.push(`Search Console sitemap list not read: ${e instanceof Error ? e.message : 'failed'}`);
    }
    if (req.sitemapUrl) roots.add(req.sitemapUrl);
    const origin = originOf(req.siteUrl);
    if (origin && roots.size === 0) roots.add(`${origin}/sitemap.xml`);
    for (const u of await collectSitemapUrls([...roots], notes)) add(u, 'sitemap');

    // keep the most valuable URLs when there are more than asked for
    if (rows.size > req.maxUrls) {
      const keep = [...rows.values()].sort((a, b) => b.impressions - a.impressions).slice(0, req.maxUrls);
      notes.push(`${rows.size} URLs were found; the ${req.maxUrls} with the most impressions are kept.`);
      rows.clear();
      for (const r of keep) rows.set(r.url, r);
    }
    for (const r of rows.values()) Object.assign(r, classify(null, r.impressions));
    await save({ progress: progress('inspecting', 0, Math.min(req.maxInspect, rows.size)) });

    // 3. ask Google about each URL, most valuable first, inside the daily quota
    // URLs with no impressions first: their index status is unknown, so the answer matters most there. Pages already shown in search come after.
    const order = [...rows.values()].sort((a, b) => Number(a.impressions > 0) - Number(b.impressions > 0) || b.impressions - a.impressions).slice(0, req.maxInspect);
    let failures = 0;
    let quotaHit = false;
    for (let i = 0; i < order.length; i++) {
      const r = order[i]!;
      try {
        const ins = await client.inspectUrl(token, req.siteUrl, r.url);
        Object.assign(r, { inspected: true, coverageState: ins.coverageState, googleCanonical: ins.googleCanonical, lastCrawlTime: ins.lastCrawlTime }, classify(ins, r.impressions));
      } catch (e) {
        if (e instanceof Error && /quota/i.test(e.message)) {
          quotaHit = true;
          notes.push('Search Console quota was reached. The rest were not inspected; run again tomorrow.');
          break;
        }
        failures++;
      }
      if (i % 5 === 4) await save({ progress: progress('inspecting', i + 1, order.length) });
      await sleep(inventoryDeps.pauseMs);
    }
    if (failures) notes.push(`${failures} URL(s) could not be inspected and keep their Search Console based bucket.`);
    const notInspected = rows.size - [...rows.values()].filter((u) => u.inspected).length;
    if (notInspected > 0) notes.push(`${notInspected} URL(s) were not inspected. Their bucket comes from impressions only: no impressions means "unknown", not "not indexed".`);
    await save({ status: 'completed', progress: progress('done', order.length, order.length), summary: summarize({ quotaHit }), finishedAt: new Date() });
  } catch (e) {
    const message = e instanceof AppError ? e.message : 'An unexpected error occurred. Check the server logs.';
    if (!(e instanceof AppError)) logger.error({ err: e, inventoryId: id }, 'url inventory failed');
    await save({ status: 'failed', error: { code: e instanceof AppError ? e.code : 'INTERNAL', message }, finishedAt: new Date() });
  }
}
