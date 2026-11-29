import { config } from '../../../config';
import { AppError, FetchError, NotFoundError } from '../../../shared/errors';
import { logger } from '../../../shared/logger';
import type { PageMetrics } from '../../search-console/engine/opportunities';
import * as gsc from '../../search-console/services/gscService';
import { scannerDeps } from '../../seo-auditor/scanner/pageScanner';
import { validateAuditUrl } from '../../seo-auditor/scanner/urlValidation';
import { searchAwareRecommendations } from '../../seo-improvement-strategist/engine/searchAware';
import type { PageInput } from '../../seo-improvement-strategist/engine/util';
import { SearchGapScan, type LeanDoc } from '../models';
import type { Gap, ScanBody, ScanPage } from '../types';
import { groupTemplates } from './templates';
import { runInBackground } from '../../../shared/runtime/background';
import { createLeased, isUnheld, orphanFilter, releaseLease } from '../../../shared/runtime/lease';

/** Replaceable in tests. `scrape` is the same fetcher Agent 1 uses (read at call time, so a seam on scannerDeps also works). */
export const gapDeps = {
  scrape: (url: string) => scannerDeps.scrape(url, { timeoutMs: config.audit.fetchTimeoutMs, keepHtml: false }),
  concurrency: 2,
  pauseMs: 300,
  retryDelayMs: 3000,
};

const running = new Map<string, Promise<void>>();
/** Resolves when no scan is active (tests). */
export async function searchGapsIdle(): Promise<void> {
  while (running.size) await Promise.allSettled([...running.values()]);
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const msg = (e: unknown) => (e instanceof AppError ? e.message : e instanceof Error && !/mongo|ECONN/i.test(e.message) ? e.message : 'An unexpected error occurred. Check the server logs.');
const retryable = (e: unknown) => e instanceof FetchError && (e.kind === 'timeout' || e.kind === 'network');

export async function startScan(body: ScanBody, actor = 'anonymous'): Promise<string> {
  const { doc, lease } = await createLeased<LeanDoc>(SearchGapScan, { status: 'queued', request: body, actor });
  const id = String(doc._id);
  const p = runInBackground('search-gap-scan', async () => {
    try {
      await execute(id, body);
    } catch (err) {
      logger.error({ err, scanId: id }, 'search gap scan crashed');
    } finally {
      await releaseLease(SearchGapScan, id, lease);
    }
  }).finally(() => running.delete(id));
  running.set(id, p);
  return id;
}

/**
 * Scans whose worker stopped (lease expired: a restart, or a serverless invocation that was cut off) cannot continue
 * where they were: mark them failed so a person can start them again. Pass `ids` to look only at those scans.
 */
export async function recoverInterruptedScans(ids?: string[]): Promise<number> {
  const res = await SearchGapScan.updateMany(
    { ...orphanFilter(['queued', 'running']), ...(ids ? { _id: { $in: ids } } : {}) },
    { $set: { status: 'failed', lease: null, error: { code: 'INTERRUPTED', message: 'The server stopped while this scan was in progress. Start it again.' }, finishedAt: new Date() } },
  );
  return res.modifiedCount;
}

export async function getScan(id: string) {
  let d = (await SearchGapScan.findById(id).lean().catch(() => null)) as LeanDoc | null;
  if (!d) throw new NotFoundError('Search gap scan');
  if (['queued', 'running'].includes(d.status) && isUnheld(d) && !running.has(id) && (await recoverInterruptedScans([id]))) d = (await SearchGapScan.findById(id).lean()) as LeanDoc;
  return { id: String(d._id), status: d.status, progress: d.progress, snapshotId: d.snapshotId ?? null, pages: d.pages as ScanPage[], templates: groupTemplates(d.pages as ScanPage[]), summary: d.summary, error: d.error ?? null };
}

/** Maps the strategist's drafts to gap entries, by what each one says it changes (never by guessing). */
export function toGaps(drafts: ReturnType<typeof searchAwareRecommendations>): Gap[] {
  const gaps: Gap[] = [];
  for (const d of drafts) {
    const where = `${d.affectedComponent ?? ''} ${d.evidence?.affectedSection ?? ''}`.toLowerCase();
    const kind = where.includes('top of page') ? 'answer_block' : where.includes('<title') ? 'title' : where.includes('description') ? 'description' : null;
    if (!kind) continue;
    const term = /"([^"]+)"/.exec(d.title)?.[1] ?? '';
    gaps.push({ kind, term, proposed: d.guidance?.proposedValue ?? null, basis: d.guidance?.proposalBasis ?? d.recommendedAction });
  }
  return gaps;
}

async function inspect(url: string, m: PageMetrics): Promise<Gap[]> {
  const validated = await validateAuditUrl(url);
  const res = await gapDeps.scrape(validated.url);
  const page = res.page;
  // the minimal evidence the search-aware engine reads: description, headings and the main text
  const input = { auditId: 'search-gap', url, report: { extracted: { seo: page.seo, headings: { items: page.headings.items }, mainContent: { text: page.content.article.text || '' } } } } as unknown as PageInput;
  return toGaps(searchAwareRecommendations(input, m));
}

async function execute(id: string, req: ScanBody): Promise<void> {
  const pages: ScanPage[] = [];
  const summary = { scanned: 0, gaps: 0, unreachable: 0 };
  let snapshotId: string | null = null;
  const save = (extra: Record<string, unknown> = {}) => SearchGapScan.updateOne({ _id: id }, { $set: { pages, summary, snapshotId, progress: { done: pages.filter((p) => p.status !== 'pending').length, total: pages.length }, ...extra } });
  try {
    await save({ status: 'running' });
    const snap = await gsc.sync({ siteUrl: req.siteUrl, days: req.days });
    snapshotId = String(snap.id);
    const all = (await gsc.getSnapshot(snapshotId)).pages as PageMetrics[];
    const chosen = all.filter((p) => p.impressions >= req.minImpressions).sort((a, b) => b.impressions - a.impressions).slice(0, req.maxPages);
    const metrics = new Map<string, PageMetrics>();
    for (const m of chosen) {
      metrics.set(m.url, m);
      pages.push({ url: m.url, impressions: m.impressions, clicks: m.clicks, ctr: m.ctr, position: Math.round(m.position * 10) / 10, status: 'pending', gaps: [], error: null });
    }
    await save();

    const settle = (row: ScanPage, gaps: Gap[]) => {
      row.gaps = gaps;
      row.status = gaps.length ? 'gap' : 'no_gap';
      row.error = null;
    };
    const fail = (row: ScanPage, e: unknown) => {
      row.status = 'unreachable';
      row.error = e instanceof FetchError ? `The site did not answer: ${e.message}` : msg(e);
    };
    const recount = () => {
      summary.scanned = pages.filter((p) => p.status === 'gap' || p.status === 'no_gap').length;
      summary.gaps = pages.filter((p) => p.status === 'gap').length;
      summary.unreachable = pages.filter((p) => p.status === 'unreachable').length;
    };

    /** Runs `fn` over the rows with limited concurrency and a pause between one worker's fetches. */
    const pool = async (rows: ScanPage[], fn: (row: ScanPage) => Promise<void>) => {
      let next = 0;
      const worker = async () => {
        for (let first = true; next < rows.length; first = false) {
          const row = rows[next++]!;
          if (!first) await sleep(gapDeps.pauseMs);
          await fn(row);
          recount();
          await save();
        }
      };
      await Promise.all(Array.from({ length: Math.max(1, gapDeps.concurrency) }, worker));
    };

    const later: ScanPage[] = [];
    await pool(pages, async (row) => {
      try {
        settle(row, await inspect(row.url, metrics.get(row.url)!));
      } catch (e) {
        fail(row, e);
        if (retryable(e)) later.push(row); // stays 'unreachable' unless the single retry works
      }
    });
    if (later.length) {
      await sleep(gapDeps.retryDelayMs);
      await pool(later, async (row) => {
        try {
          settle(row, await inspect(row.url, metrics.get(row.url)!));
        } catch (e) {
          fail(row, e);
        }
      });
    }
    recount();
    await save({ status: 'completed', finishedAt: new Date() });
  } catch (e) {
    logger.error({ err: e, scanId: id }, 'search gap scan failed');
    await save({ status: 'failed', error: { code: e instanceof AppError ? e.code : 'SEARCH_GAP_FAILED', message: msg(e) }, finishedAt: new Date() });
  }
}
