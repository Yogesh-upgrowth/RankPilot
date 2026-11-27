import type { Request, Response } from 'express';
import { NotFoundError } from '../../../shared/errors';
import { CrawledPage } from '../models';
import { auditPage, getAudit } from '../services/auditService';
import { crawlOne, getJob, getProject, startCrawl } from '../services/crawlService';
import { listPages, toExtractedPage } from '../services/pageService';
import { buildProjectReport } from '../services/reportService';
import { scorePage } from '../scorers/engine';

const accepted = (res: Response, project: any, job: any) =>
  res.status(202).json({ projectId: project._id, jobId: job._id, status: job.status, statusUrl: `/api/v1/crawl/jobs/${job._id}` });

export const crawlUrl = async (req: Request, res: Response) => {
  const { url, options } = req.body;
  const r = await crawlOne(url, options);
  if (!r.page) {
    return res.status(502).json({ error: { code: 'CRAWL_FAILED', message: r.job.error ?? 'Page could not be crawled', details: { jobId: r.job._id, failures: r.job.failures } } });
  }
  res.status(201).json({ projectId: r.project._id, jobId: r.job._id, pageId: r.page._id, provider: r.page.provider, extractionStatus: r.page.extractionStatus, page: toExtractedPage(r.page), audit: r.audit });
};

export const crawlDomain = async (req: Request, res: Response) => {
  const { project, job } = await startCrawl({ type: 'domain', url: req.body.domain, projectName: req.body.projectName, options: req.body.options });
  accepted(res, project, job);
};

export const crawlSitemap = async (req: Request, res: Response) => {
  const { project, job } = await startCrawl({ type: 'sitemap', url: req.body.sitemapUrl, projectName: req.body.projectName, followLinks: req.body.followLinks, options: req.body.options });
  accepted(res, project, job);
};

export const crawlUrls = async (req: Request, res: Response) => {
  const { project, job } = await startCrawl({ type: 'urls', urls: req.body.urls, projectName: req.body.projectName, options: req.body.options });
  accepted(res, project, job);
};

export const jobStatus = async (req: Request, res: Response) => {
  res.json(await getJob(req.params.jobId));
};

export const projectPages = async (req: Request, res: Response) => {
  await getProject(req.params.projectId);
  const q = req.query as any;
  res.json(await listPages(req.params.projectId, { page: q.page, limit: q.limit, status: q.status }));
};

export const pageDetail = async (req: Request, res: Response) => {
  const doc = await CrawledPage.findById(req.params.pageId, { rawHtml: 0 }).lean();
  if (!doc) throw new NotFoundError('Page');
  res.json({
    id: doc._id, projectId: doc.projectId, provider: doc.provider, extractionStatus: doc.extractionStatus, qualityReasons: doc.qualityReasons, providerTrail: doc.providerTrail,
    crawledAt: doc.crawledAt, page: toExtractedPage(doc as any),
  });
};

export const pageAudit = async (req: Request, res: Response) => {
  res.json(await getAudit(req.params.pageId));
};

export const rerunAudit = async (req: Request, res: Response) => {
  const { stored } = await auditPage(req.params.pageId);
  res.json(stored);
};

export const projectReport = async (req: Request, res: Response) => {
  res.json(await buildProjectReport(req.params.projectId));
};

// Re-exported for callers that want to score an in-memory page without persistence
export { scorePage };
