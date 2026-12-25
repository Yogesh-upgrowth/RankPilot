import mongoose from 'mongoose';
import { config } from '../../../config';
import { NotFoundError, ValidationError } from '../../../shared/errors';
import { logger } from '../../../shared/logger';
import { getKnowledgeBase } from '../knowledge';
import { GoogleSeoAudit, GoogleSeoSiteAudit, type LeanDoc } from '../models';
import { validateAuditUrl } from '../scanner/urlValidation';
import type { SeoAuditReport } from '../types';
import type { PageSource, SitePage } from '../types/site';
import { hasTime, runInBackground } from '../../../shared/runtime/background';
import { claim, createLeased, isUnheld, leaseKeeper, orphanFilter } from '../../../shared/runtime/lease';
import { auditQueue, recoverInterruptedAudits, startAudit, type AuditRequest } from './auditService';
import { chooseSiteSample } from './pageSelection';
import { summarizeSite, type PageOutcome } from './siteSummary';

export interface SiteAuditRequest extends Omit<AuditRequest, 'url'> {
  /** One URL: pages of its site are chosen from the sitemap. */
  url?: string;
  /** Or an explicit list (at most AUDIT_SITE_MAX_PAGES) which is audited as given. */
  urls?: string[];
  /** How many pages to audit when one URL is given (default AUDIT_SITE_DEFAULT_PAGES). */
  pages?: number;
}

const runs = new Map<string, Promise<void>>();
/** Resolves when no site audit is still choosing pages or waiting for its pages (tests and scripts). */
export async function siteIdle(): Promise<void> {
  while (runs.size) await Promise.allSettled([...runs.values()]);
}

const normKey = (u: string) => u.replace(/#.*$/, '').replace(/\/$/, '').toLowerCase();

/**
 * Validates the request (every URL, before anything is stored), records the site audit and starts it in the background.
 * Choosing the pages, queuing one ordinary audit per page and combining the results all happen after this returns (202).
 */
export async function startSiteAudit(req: SiteAuditRequest, actor = 'anonymous'): Promise<LeanDoc> {
  const max = config.audit.siteMaxPages;
  if (!req.url && !req.urls?.length) throw new ValidationError('Provide a url, or a list of urls');
  if (req.url && req.urls?.length) throw new ValidationError('Provide either url or urls, not both');
  if (req.urls && req.urls.length > max) throw new ValidationError(`At most ${max} URLs can be audited at once`);

  let mode: 'single' | 'site' | 'list';
  let startUrl: string;
  let provided: string[] = [];
  let pagesRequested: number;
  if (req.urls?.length) {
    provided = await normalizeList(req.urls);
    startUrl = provided[0]!;
    mode = 'list';
    pagesRequested = provided.length;
  } else {
    startUrl = (await validateAuditUrl(req.url!)).url;
    pagesRequested = Math.min(max, Math.max(1, req.pages ?? config.audit.siteDefaultPages));
    mode = pagesRequested === 1 ? 'single' : 'site';
  }
  const { url: _u, urls: _l, pages: _p, ...shared } = req;
  void _u;
  void _l;
  void _p;
  const { doc } = await createLeased<LeanDoc>(GoogleSeoSiteAudit, {
    status: 'queued',
    input: { ...shared, url: req.url ?? null, urls: req.urls ?? null, pages: pagesRequested },
    startUrl,
    mode,
    pagesRequested,
    actor,
    attempts: 1,
    expiresAt: config.audit.retentionDays > 0 ? new Date(Date.now() + config.audit.retentionDays * 86_400_000) : null,
  });
  launch(String(doc._id), () => executeSite(String(doc._id), startUrl, mode, provided, pagesRequested, shared, actor));
  return doc;
}

/** Runs the selection-and-queue phase in the background, holding the lease until the pages are queued. */
function launch(id: string, work: () => Promise<void>) {
  const run = runInBackground('site-audit', async () => {
    try {
      await work();
    } catch (err) {
      logger.error({ err, siteAuditId: id }, 'site audit failed');
      await GoogleSeoSiteAudit.updateOne({ _id: id }, { $set: { status: 'failed', lease: null, error: { code: 'SITE_AUDIT_FAILED', message: 'The site audit failed unexpectedly.' }, finishedAt: new Date() } });
    } finally {
      leaseKeeper.drop(GoogleSeoSiteAudit, id);
    }
  }).finally(() => {
    if (runs.get(id) === run) runs.delete(id);
  });
  runs.set(id, run);
}

/** Validates every URL (SSRF rules) and removes duplicates, keeping the first spelling of each. */
async function normalizeList(urls: string[]): Promise<string[]> {
  const checked = await Promise.all(urls.map((u) => validateAuditUrl(u)));
  const unique = new Map<string, string>();
  for (const c of checked) unique.set(normKey(c.url), c.url);
  return [...unique.values()];
}

async function executeSite(id: string, startUrl: string, mode: 'single' | 'site' | 'list', provided: string[], n: number, shared: Omit<AuditRequest, 'url'>, actor: string): Promise<void> {
  await GoogleSeoSiteAudit.updateOne({ _id: id }, { $set: { status: 'selecting' } });
  let urls: string[];
  let sources: PageSource[];
  let selection;
  if (mode === 'list') {
    urls = provided;
    sources = urls.map(() => 'provided' as const);
    selection = { method: 'provided' as const, sitemapUrl: null, candidatesConsidered: urls.length, note: `The ${urls.length} URL${urls.length === 1 ? '' : 's'} you provided were audited as given.` };
  } else if (mode === 'single') {
    urls = [startUrl];
    sources = ['start'];
    selection = { method: 'single' as const, sitemapUrl: null, candidatesConsidered: 1, note: 'One page was requested, so only that page was audited.' };
  } else {
    const chosen = await chooseSiteSample(startUrl, n);
    urls = chosen.urls;
    selection = chosen.selection;
    const from: PageSource = selection.method === 'homepage_links' ? 'homepage_links' : 'sitemap';
    sources = urls.map((_, i) => (i === 0 ? ('start' as const) : from));
  }
  const pages: SitePage[] = [];
  for (const [i, url] of urls.entries()) {
    try {
      const audit = await startAudit({ ...shared, url }, actor);
      pages.push({ url, source: sources[i]!, auditId: String(audit._id) });
    } catch (err) {
      pages.push({ url, source: sources[i]!, auditId: null, error: (err as Error).message });
    }
  }
  // From here progress is carried by the page audits (each leased and recoverable on its own), so the site audit's
  // own lease is released: finishing it is the idempotent refreshSite, which any reader, tick or this process may run.
  await GoogleSeoSiteAudit.updateOne({ _id: id }, { $set: { status: 'auditing', selection, pages, lease: null } });
  await auditQueue.idle();
  await refreshSite(id);
}

async function loadOutcomes(pages: SitePage[]): Promise<PageOutcome[]> {
  const ids = pages.filter((p) => p.auditId).map((p) => p.auditId as string);
  const docs = (await GoogleSeoAudit.find({ _id: { $in: ids } }).lean()) as LeanDoc[];
  const byId = new Map(docs.map((d) => [String(d._id), d]));
  return pages.map((p) => {
    const d = p.auditId ? byId.get(p.auditId) : undefined;
    if (!d) return { auditId: p.auditId ?? '', url: p.url, status: 'failed' as const, error: { message: p.error ?? 'The page could not be queued.' } };
    return { auditId: String(d._id), url: p.url, status: d.status as PageOutcome['status'], error: d.error, report: (d.report as SeoAuditReport | null) ?? null };
  });
}

/** When every page has finished, computes and stores the combined summary. Safe to call repeatedly. */
export async function refreshSite(id: string): Promise<LeanDoc> {
  const doc = (await GoogleSeoSiteAudit.findById(id).lean()) as LeanDoc | null;
  if (!doc) throw new NotFoundError('Site audit not found');
  if (doc.status !== 'auditing') return doc;
  const outcomes = await loadOutcomes(doc.pages as SitePage[]);
  if (outcomes.some((o) => o.status === 'queued' || o.status === 'running')) return doc;
  const summary = summarizeSite(outcomes, getKnowledgeBase());
  const allFailed = outcomes.length > 0 && outcomes.every((o) => o.status === 'failed');
  await GoogleSeoSiteAudit.updateOne(
    { _id: id },
    { $set: { status: allFailed ? 'failed' : 'completed', summary, finishedAt: new Date(), ...(allFailed ? { error: { code: 'ALL_PAGES_FAILED', message: 'None of the pages could be audited.' } } : {}) } },
  );
  return (await GoogleSeoSiteAudit.findById(id).lean()) as LeanDoc;
}

const SELECTING = ['queued', 'selecting'];
const RERUN_WITHIN_MS = 60 * 60_000;
const MAX_SITE_ATTEMPTS = 3;

/**
 * Site audits whose worker stopped before the pages were queued are started again (fresh ones, at most
 * MAX_SITE_ATTEMPTS times), otherwise marked failed. Site audits already auditing need no worker of their own: their
 * page audits recover individually and the summary is computed by refreshSite. Pass `ids` to look only at those.
 */
export async function recoverInterruptedSites(ids?: string[]): Promise<number> {
  const filter = { ...orphanFilter(SELECTING), ...(ids ? { _id: { $in: ids.filter((i) => mongoose.isValidObjectId(i)) } } : {}) };
  const orphans = (await GoogleSeoSiteAudit.find(filter, { _id: 1, attempts: 1, createdAt: 1 }).limit(50).lean()) as LeanDoc[];
  let n = 0;
  for (const o of orphans) {
    const fresh = Date.now() - new Date(o.createdAt).getTime() < RERUN_WITHIN_MS;
    if (fresh && (o.attempts ?? 1) < MAX_SITE_ATTEMPTS) {
      const c = await claim<LeanDoc>(GoogleSeoSiteAudit, o._id, { status: { $in: SELECTING } }, { set: { status: 'queued' }, inc: { attempts: 1 } });
      if (!c) continue;
      const d = c.doc;
      const { url: _u, urls, pages: _p, ...shared } = (d.input ?? {}) as SiteAuditRequest & { urls?: string[] | null };
      void _u;
      void _p;
      launch(String(d._id), async () => executeSite(String(d._id), d.startUrl, d.mode, d.mode === 'list' ? await normalizeList(urls ?? []) : [], d.pagesRequested, shared, d.actor ?? 'anonymous'));
      n++;
      continue;
    }
    const r = await GoogleSeoSiteAudit.updateOne(
      { _id: o._id, ...orphanFilter(SELECTING) },
      { $set: { status: 'failed', lease: null, error: { code: 'INTERRUPTED', message: 'The server stopped before the pages were chosen. Submit it again.' }, finishedAt: new Date() } },
    );
    n += r.modifiedCount;
  }
  return n;
}

/**
 * Moves a site audit forward from any instance: recovers its page audits whose worker stopped, restarts a stopped
 * selection, and computes the summary once every page has finished. Idempotent; used by readers, autopilot and ticks.
 */
export async function ensureSiteProgress(id: string): Promise<LeanDoc | null> {
  const doc = (await GoogleSeoSiteAudit.findById(id).lean()) as LeanDoc | null;
  if (!doc) return null;
  if (SELECTING.includes(doc.status)) {
    if (isUnheld(doc)) await recoverInterruptedSites([id]);
    return doc;
  }
  if (doc.status !== 'auditing') return doc;
  const childIds = ((doc.pages as SitePage[]) ?? []).map((p) => p.auditId).filter(Boolean) as string[];
  if (childIds.length) await recoverInterruptedAudits(childIds);
  return refreshSite(id);
}

/** Site audits still auditing (tick backstop): computes summaries and recovers stopped pages. */
export async function progressOpenSites(deadline = Number.POSITIVE_INFINITY, limit = 25): Promise<number> {
  const open = (await GoogleSeoSiteAudit.find({ status: { $in: ['auditing', ...SELECTING] } }, { _id: 1 }).sort({ updatedAt: 1 }).limit(limit).lean()) as LeanDoc[];
  let n = 0;
  for (const o of open) {
    if (!hasTime(deadline, 20_000)) break; // the least recently touched come first, so the rest get their turn next time
    await ensureSiteProgress(String(o._id)).catch((err) => logger.warn({ err: (err as Error).message }, 'site audit progress failed'));
    n++;
  }
  return n;
}

// ---------------------------------------------------------------- reads
const toId = (id: string) => {
  if (!mongoose.isValidObjectId(id)) throw new NotFoundError('Site audit not found');
  return id;
};

async function serialize(doc: LeanDoc) {
  const pages = (doc.pages as SitePage[]) ?? [];
  const outcomes = pages.length ? await loadOutcomes(pages) : [];
  const children = (await GoogleSeoAudit.find({ _id: { $in: pages.filter((p) => p.auditId).map((p) => p.auditId) } }, { report: 0 }).lean()) as LeanDoc[];
  const kids = new Map(children.map((c) => [String(c._id), c]));
  const finished = outcomes.filter((o) => o.status === 'completed' || o.status === 'failed').length;
  const progress = doc.status === 'completed' || doc.status === 'failed' ? 100 : doc.status === 'auditing' && pages.length ? Math.round((finished / pages.length) * 90) + 5 : doc.status === 'selecting' ? 3 : 0;
  return {
    id: String(doc._id),
    status: doc.status as string,
    progress,
    mode: doc.mode as string,
    startUrl: doc.startUrl as string,
    pagesRequested: doc.pagesRequested as number,
    selection: doc.selection ?? null,
    pages: pages.map((p) => {
      const k = p.auditId ? kids.get(p.auditId) : undefined;
      const stage = k ? ((k.stages as { label: string; status: string }[]).find((s) => s.status === 'running') ?? null) : null;
      return {
        url: p.url,
        source: p.source,
        auditId: p.auditId,
        status: k ? (k.status as string) : 'failed',
        progress: k ? (k.status === 'completed' ? 100 : Math.round(((k.stages as { status: string }[]).filter((s) => s.status === 'done').length / 8) * 100)) : 0,
        stage: stage?.label ?? null,
        seoScore: k?.overallSeoScore ?? null,
        aioScore: k?.aioReadinessScore ?? null,
        error: k?.error ?? (p.error ? { message: p.error } : null),
      };
    }),
    summary: doc.summary ?? null,
    error: doc.error ?? null,
    createdAt: doc.createdAt,
    finishedAt: doc.finishedAt ?? null,
  };
}

export async function getSiteAudit(id: string) {
  toId(id);
  const doc = await ensureSiteProgress(id);
  if (!doc) throw new NotFoundError('Site audit not found');
  return serialize(doc);
}

export async function listSiteAudits(q: { page: number; limit: number }) {
  const [items, total] = await Promise.all([
    GoogleSeoSiteAudit.find({}, { summary: 0 }).sort({ createdAt: -1 }).skip((q.page - 1) * q.limit).limit(q.limit).lean(),
    GoogleSeoSiteAudit.countDocuments({}),
  ]);
  const withScores = await Promise.all(
    (items as LeanDoc[]).map(async (d) => {
      const full = (await GoogleSeoSiteAudit.findById(d._id, { summary: 1 }).lean()) as LeanDoc | null;
      return { id: String(d._id), status: d.status, mode: d.mode, startUrl: d.startUrl, pagesRequested: d.pagesRequested, averageSeoScore: full?.summary?.averageSeoScore ?? null, lowest: full?.summary?.lowest ?? null, createdAt: d.createdAt };
    }),
  );
  return { items: withScores, page: q.page, limit: q.limit, total };
}
