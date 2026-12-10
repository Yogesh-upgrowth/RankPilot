import { AppError, NotFoundError } from '../../shared/errors';
import { logger } from '../../shared/logger';
import { compare, featuresOf, type Idea, type PageFeatures } from '../campaigns/engine';
import { services as scraperServices } from '../scraper/services/container';
import type { ExtractedPage } from '../scraper/types';
import { SerpPage, SerpSnapshot, type LeanDoc } from './models';

export const DEFAULT_TOP = 20;
export const MAX_TOP = 50;
const DAY = 24 * 3600_000;

/** Replaceable in tests. */
export const pageDeps = {
  scrape: async (url: string): Promise<ExtractedPage> => (await scraperServices.scrape.scrape(url, { timeoutMs: 25_000, minWords: 30 })).page,
  now: () => Date.now(),
  concurrency: 3,
  cacheMs: DAY,
};

const bare = (host: string) => host.toLowerCase().replace(/^www\./, '');
const isOwn = (domain: string, ours?: string | null) => !!ours && (bare(domain) === bare(ours) || bare(domain).endsWith(`.${bare(ours)}`));

async function pool<T, R>(items: T[], size: number, fn: (x: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(size, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k]!);
      }
    }),
  );
  return out;
}

/** Reads one page and keeps figures only. A page read in the last day is not read again. */
export async function readPage(url: string, domain: string): Promise<{ ok: boolean; note: string | null; features: PageFeatures | null; cached: boolean }> {
  const hit = await SerpPage.findOne({ url, fetchedAt: { $gt: new Date(pageDeps.now() - pageDeps.cacheMs) } }).lean<LeanDoc | null>();
  if (hit) return { ok: hit.ok, note: hit.note, features: hit.features, cached: true };
  let ok = false;
  let note: string | null = null;
  let features: PageFeatures | null = null;
  try {
    const page = await pageDeps.scrape(url);
    if ((page.content?.article?.wordCount ?? 0) < 30) note = 'The page could not be read (blocked or almost empty).';
    else {
      ok = true;
      features = featuresOf(url, page);
    }
  } catch (e) {
    note = (e as Error).message.slice(0, 160);
  }
  await SerpPage.updateOne({ url }, { $set: { url, domain, ok, note, features, fetchedAt: new Date(pageDeps.now()) } }, { upsert: true });
  return { ok, note, features, cached: false };
}

async function loadSnapshot(id: string): Promise<LeanDoc> {
  const s = await SerpSnapshot.findById(id).lean<LeanDoc | null>();
  if (!s) throw new NotFoundError('Saved search');
  return s;
}

/** The results to read: best first, never our own site, one page per site so the comparison is with different competitors. */
export function pickToRead(results: { position: number; url: string; domain: string }[], ours: string | null | undefined, top: number) {
  const seen = new Set<string>();
  const out: { position: number; url: string; domain: string }[] = [];
  for (const r of [...results].sort((a, b) => a.position - b.position)) {
    const d = bare(r.domain);
    if (isOwn(r.domain, ours) || seen.has(d)) continue;
    seen.add(d);
    out.push(r);
    if (out.length >= top) break;
  }
  return out;
}

/** Step 2: read the top results of a saved search and keep what each page has. */
export async function crawlSnapshot(id: string, opts: { top?: number } = {}) {
  const s = await loadSnapshot(id);
  const top = Math.max(1, Math.min(MAX_TOP, opts.top ?? DEFAULT_TOP));
  const list = pickToRead(s.results as { position: number; url: string; domain: string }[], s.ownRank?.domain, top);
  const read = await pool(list, pageDeps.concurrency, async (r) => ({ r, res: await readPage(r.url, r.domain) }));
  const failed = read.filter((x) => !x.res.ok).map((x) => ({ url: x.r.url, note: x.res.note ?? 'not read' }));
  const crawl = { at: new Date(pageDeps.now()).toISOString(), top, tried: list.length, read: read.length - failed.length, fromCache: read.filter((x) => x.res.cached).length, failed };
  await SerpSnapshot.updateOne({ _id: s._id }, { $set: { crawl } });
  logger.info({ snapshotId: id, tried: crawl.tried, read: crawl.read }, 'saved search: top pages read');
  return crawl;
}

const median = (n: number[]) => {
  if (!n.length) return 0;
  const a = [...n].sort((x, y) => x - y);
  const m = Math.floor(a.length / 2);
  return a.length % 2 ? a[m]! : Math.round((a[m - 1]! + a[m]!) / 2);
};
const share = (n: number, of: number) => (of ? Math.round((n / of) * 100) : 0);

/** What the pages that win have in common, as plain figures. */
export function winnerProfile(them: PageFeatures[]) {
  const n = them.length;
  return {
    pages: n,
    medianWords: median(them.map((t) => t.words)),
    shareWithFaq: share(them.filter((t) => t.faq).length, n),
    shareWithTables: share(them.filter((t) => t.tables > 0).length, n),
    shareWithBreadcrumb: share(them.filter((t) => t.breadcrumb).length, n),
    shareWithReviews: share(them.filter((t) => t.reviews).length, n),
    medianHeadings: median(them.map((t) => t.h2)),
    medianImages: median(them.map((t) => t.images)),
    medianInternalLinks: median(them.map((t) => t.internalLinks)),
  };
}

export interface Analysis {
  at: string;
  page: string | null;
  profile: ReturnType<typeof winnerProfile>;
  ideas: Idea[];
  example: { page: string; query: string; us: PageFeatures | null; them: PageFeatures[] };
  usNote: string | null;
}

/** Step 3: compare one of our pages with the pages read from the saved search, and say what the winners share. */
export async function analyzeSnapshot(id: string, ourUrl?: string | null): Promise<Analysis> {
  const s = await loadSnapshot(id);
  if (!s.crawl) throw new AppError(409, 'NOT_READ_YET', 'Read the top pages first (step 2), then compare.');
  const urls = (s.results as { url: string }[]).map((r) => r.url);
  const rows = await SerpPage.find({ url: { $in: urls }, ok: true }).lean<LeanDoc[]>();
  const order = new Map(urls.map((u, i) => [u, i]));
  const them = rows.sort((a, b) => order.get(a.url)! - order.get(b.url)!).map((r) => r.features as PageFeatures).filter(Boolean);
  if (!them.length) throw new AppError(409, 'NOTHING_READ', 'None of the top pages could be read, so there is nothing to compare.');
  let us: PageFeatures | null = null;
  let usNote: string | null = null;
  if (ourUrl) {
    const r = await readPage(ourUrl, 'ours');
    us = r.features;
    if (!r.ok) usNote = `Your page could not be read (${r.note ?? 'unknown'}), so every idea counts as missing.`;
  }
  const analysis: Analysis = {
    at: new Date(pageDeps.now()).toISOString(),
    page: ourUrl ?? null,
    profile: winnerProfile(them),
    ideas: compare(s.keyword, us, them),
    example: { page: ourUrl ?? '', query: s.keyword, us, them: them.slice(0, 3) },
    usNote,
  };
  await SerpSnapshot.updateOne({ _id: s._id }, { $set: { analysis } });
  return analysis;
}
