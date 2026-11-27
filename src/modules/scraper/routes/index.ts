import { Router } from 'express';
import { asyncHandler, validate } from '../../../shared/middleware';
import * as c from '../controllers';
import { crawlDomainBody, crawlSitemapBody, crawlUrlBody, crawlUrlsBody, idParam, paginationQuery } from '../validators';

export const scraperRouter = Router();

scraperRouter.post('/crawl/url', validate(crawlUrlBody), asyncHandler(c.crawlUrl));
scraperRouter.post('/crawl/domain', validate(crawlDomainBody), asyncHandler(c.crawlDomain));
scraperRouter.post('/crawl/sitemap', validate(crawlSitemapBody), asyncHandler(c.crawlSitemap));
scraperRouter.post('/crawl/urls', validate(crawlUrlsBody), asyncHandler(c.crawlUrls));

scraperRouter.get('/crawl/jobs/:jobId', validate(idParam('jobId'), 'params'), asyncHandler(c.jobStatus));
scraperRouter.get('/crawl/projects/:projectId/pages', validate(idParam('projectId'), 'params'), validate(paginationQuery, 'query'), asyncHandler(c.projectPages));
scraperRouter.get('/crawl/projects/:projectId/report', validate(idParam('projectId'), 'params'), asyncHandler(c.projectReport));

scraperRouter.get('/pages/:pageId', validate(idParam('pageId'), 'params'), asyncHandler(c.pageDetail));
scraperRouter.get('/pages/:pageId/audit', validate(idParam('pageId'), 'params'), asyncHandler(c.pageAudit));
scraperRouter.post('/pages/:pageId/audit', validate(idParam('pageId'), 'params'), asyncHandler(c.rerunAudit));
