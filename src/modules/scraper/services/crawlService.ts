import { config } from '../../../config';
import { NotFoundError, ServiceUnavailableError, UnsafeUrlError } from '../../../shared/errors';
import { logger } from '../../../shared/logger';
import { CrawlJob, CrawlProject, CrawledPage, SEOAudit } from '../models';
import { enqueueCrawl } from '../queues/crawlQueue';
import type { CrawlConfig } from '../types';
import type { CrawlOptionsInput } from '../validators';
import { assertSafeUrl } from '../utils/ssrf';
import { normalizeUrl, parseHttpUrl } from '../utils/url';
import { auditProject } from './auditService';
import { services } from './container';
import { CrawlEngine, type CrawlStats } from './crawlEngine';
import { savePage } from './pageService';
import { readSitemap, sitemapCandidates } from './sitemapService';

export type StartInput =
  | { type: 'url'; url: string; options: CrawlOptionsInput }
  | { type: 'domain'; url: string; projectName?: string; options: CrawlOptionsInput }
  | { type: 'sitemap'; url: string; projectName?: string; followLinks: boolean; options: CrawlOptionsInput }
  | { type: 'urls'; urls: string[]; projectName?: string; options: CrawlOptionsInput };

function toCrawlConfig(o: CrawlOptionsInput): CrawlConfig {
  return {
    maxPages: Math.min(o.maxPages, config.crawl.maxPages),
    maxDepth: o.maxDepth,
    concurrency: o.concurrency,
    requestTimeoutMs: o.requestTimeoutMs,
    retryAttempts: o.retryAttempts,
    retryBaseDelayMs: o.retryBaseDelayMs,
    minDelayMs: o.minDelayMs,
    respectRobots: o.respectRobots,
    includeSubdomains: o.includeSubdomains,
    excludePatterns: o.excludePatterns,
  };
}

/** Single-URL crawl: runs synchronously (bypasses the queue) and returns the stored page and audit. */
export async function crawlOne(url: string, options: CrawlOptionsInput) {
  const { project, job } = await createCrawl({ type: 'url', url, options });
  await executeCrawlJob(String(job._id));
  const [finalJob, page] = await Promise.all([CrawlJob.findById(job._id).lean(), CrawledPage.findOne({ projectId: project._id }).lean()]);
  const audit = page ? await SEOAudit.findOne({ pageId: page._id }).lean() : null;
  return { project, job: finalJob!, page, audit };
}

/** Creates the project and job records, then hands the job to the queue (or runs it inline). */
export async function startCrawl(input: StartInput) {
  const { project, job } = await createCrawl(input);
  try {
    await enqueueCrawl(String(job._id), (id) => executeCrawlJob(id));
  } catch (err) {
    await CrawlJob.findByIdAndUpdate(job._id, { status: 'failed', error: `Could not enqueue: ${(err as Error).message}`, finishedAt: new Date() });
    await CrawlProject.findByIdAndUpdate(project._id, { status: 'failed' });
    throw new ServiceUnavailableError('Queue unavailable (is Redis running? Set QUEUE_MODE=inline for local runs)');
  }
  return { project, job };
}

async function createCrawl(input: StartInput) {
  const firstUrl = input.type === 'urls' ? input.urls[0] : input.url;
  // Fail fast on unsafe targets so the caller gets a 400 instead of a silently failed job
  const root = await assertSafeUrl(firstUrl);
  if (input.type === 'urls') {
    for (const u of input.urls) await assertSafeUrl(u);
  }

  const cfg = toCrawlConfig(input.options);
  if (input.type === 'url') cfg.maxPages = 1;

  const project = await CrawlProject.create({
    name: ('projectName' in input && input.projectName) || root.hostname,
    rootDomain: root.hostname.toLowerCase(),
    rootUrl: input.type === 'sitemap' ? root.origin : root.toString(),
    sitemapUrl: input.type === 'sitemap' ? input.url : null,
    inputType: input.type,
    seedUrls: input.type === 'urls' ? input.urls : input.type === 'url' ? [input.url] : [],
    config: { ...cfg, followLinks: input.type === 'domain' ? true : input.type === 'sitemap' ? input.followLinks : false },
    status: 'pending',
  });
  const job = await CrawlJob.create({ projectId: project._id, status: 'queued' });
  return { project, job };
}

/** Runs a crawl job to completion. Called by the BullMQ worker (or inline). */
export async function executeCrawlJob(jobId: string): Promise<void> {
  const job = await CrawlJob.findById(jobId);
  if (!job) throw new NotFoundError('Crawl job');
  const project = await CrawlProject.findById(job.projectId);
  if (!project) throw new NotFoundError('Project');

  const cfg = project.config as CrawlConfig & { followLinks: boolean };
  await CrawlJob.findByIdAndUpdate(jobId, { status: 'active', startedAt: new Date() });
  await CrawlProject.findByIdAndUpdate(project._id, { status: 'running' });

  let lastFlush = 0;
  const flush = async (s: CrawlStats, force = false) => {
    const now = Date.now();
    if (!force && now - lastFlush < 1000) return;
    lastFlush = now;
    await CrawlJob.findByIdAndUpdate(jobId, {
      totalDiscovered: s.discovered,
      totalProcessed: s.processed,
      successfulUrls: s.successful,
      failedUrls: s.failed,
      skippedUrls: s.skipped,
      unchangedUrls: s.unchanged,
      retryCount: s.retries,
      providerUsage: s.providerUsage,
      storedByProvider: s.storedByProvider,
      skippedDetails: s.skippedDetails,
      estimatedCredits: s.estimatedCredits,
      estimatedCostUsd: s.estimatedCostUsd,
      failures: s.failures,
      progress: Math.min(99, Math.round((s.processed / Math.max(1, s.discovered)) * 100)),
    });
  };

  try {
    const { seeds, rootHost } = await resolveSeeds(project, cfg);
    const engine = new CrawlEngine({
      scrape: (url, o) => services.scrape.scrape(url, o),
      robots: services.robots,
      onPage: async ({ depth, result }) => {
        const r = await savePage(project._id, depth, result);
        return { unchanged: r.unchanged };
      },
      onProgress: (s) => flush(s),
    });
    const stats = await engine.run(seeds, cfg, rootHost, { followLinks: cfg.followLinks });
    await flush(stats, true);

    await auditProject(String(project._id));

    const noPages = stats.successful === 0 && stats.failed > 0;
    await CrawlJob.findByIdAndUpdate(jobId, { status: noPages ? 'failed' : 'completed', progress: 100, finishedAt: new Date(), error: noPages ? 'No pages could be crawled' : null });
    await CrawlProject.findByIdAndUpdate(project._id, { status: noPages ? 'failed' : 'completed' });
  } catch (err) {
    logger.error({ err, jobId }, 'crawl job failed');
    await CrawlJob.findByIdAndUpdate(jobId, { status: 'failed', error: (err as Error).message, finishedAt: new Date() });
    await CrawlProject.findByIdAndUpdate(project._id, { status: 'failed' });
  }
}

async function resolveSeeds(
  project: { inputType: string; rootUrl: string; sitemapUrl?: string | null; seedUrls: string[] },
  cfg: CrawlConfig,
): Promise<{ seeds: string[]; rootHost: string }> {
  const rootHost = parseHttpUrl(project.rootUrl)!.hostname;
  const limit = cfg.maxPages;

  switch (project.inputType) {
    case 'url':
    case 'urls':
      return { seeds: project.seedUrls.slice(0, limit), rootHost };

    case 'sitemap': {
      const sm = await readSitemap(project.sitemapUrl!, { maxUrls: limit, timeoutMs: cfg.requestTimeoutMs });
      if (sm.urls.length === 0) throw new Error(`No URLs found in sitemap (${sm.errors.join('; ') || 'empty'})`);
      return { seeds: sm.urls, rootHost };
    }

    case 'domain': {
      const origin = parseHttpUrl(project.rootUrl)!.origin;
      const seeds: string[] = [];
      const root = normalizeUrl(project.rootUrl);
      if (root) seeds.push(root);
      const robots = await services.robots.get(origin).catch(() => null);
      for (const candidate of sitemapCandidates(origin, robots?.sitemaps ?? [])) {
        const sm = await readSitemap(candidate, { maxUrls: limit, timeoutMs: cfg.requestTimeoutMs });
        if (sm.urls.length) {
          seeds.push(...sm.urls);
          break; // first working sitemap (index files are expanded inside readSitemap)
        }
      }
      return { seeds: [...new Set(seeds)].slice(0, limit), rootHost };
    }
  }
  throw new UnsafeUrlError('Unknown project type');
}

export async function getJob(jobId: string) {
  const job = await CrawlJob.findById(jobId).lean();
  if (!job) throw new NotFoundError('Crawl job');
  return job;
}

export async function getProject(projectId: string) {
  const p = await CrawlProject.findById(projectId).lean();
  if (!p) throw new NotFoundError('Project');
  return p;
}

export async function deleteProjectData(projectId: string) {
  await Promise.all([CrawledPage.deleteMany({ projectId }), SEOAudit.deleteMany({ projectId }), CrawlJob.deleteMany({ projectId }), CrawlProject.deleteOne({ _id: projectId })]);
}
