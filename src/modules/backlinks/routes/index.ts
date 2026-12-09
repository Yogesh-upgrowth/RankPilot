import { Router } from 'express';
import { AppError } from '../../../shared/errors';
import { asyncHandler, rateLimit, requireApiKey, validate } from '../../../shared/middleware';
import { authenticate } from '../../../shared/security/access';
import { BACKLINKS_WORKFLOW, isGithubHeartbeat } from '../../../shared/security/githubOidc';
import * as c from '../controllers';
import { bingBody, ccBody, csvBody, gapQuery, linksQuery, settingsBody, summaryQuery, verifyBody } from '../types';

/** Mounted at /api/v1/backlinks. Free sources only: Bing Webmaster, CSV exports, the Common Crawl web graph, our own re-checks. */
export const backlinksRouter = Router();

backlinksRouter.use(requireApiKey);
backlinksRouter.use(rateLimit());
backlinksRouter.get('/status', asyncHandler(c.status));
backlinksRouter.get('/settings', asyncHandler(c.getSettings));
backlinksRouter.put('/settings', validate(settingsBody), asyncHandler(c.putSettings));
backlinksRouter.get('/summary', validate(summaryQuery, 'query'), asyncHandler(c.getSummary));
backlinksRouter.get('/gap', validate(gapQuery, 'query'), asyncHandler(c.gap));
backlinksRouter.get('/links', validate(linksQuery, 'query'), asyncHandler(c.links));
backlinksRouter.post('/sync/bing', validate(bingBody), asyncHandler(c.bing));
backlinksRouter.post('/import/csv', validate(csvBody), asyncHandler(c.csv));
backlinksRouter.post('/import/commoncrawl', validate(ccBody), asyncHandler(c.commoncrawl));
backlinksRouter.post('/verify', validate(verifyBody), asyncHandler(c.verify));

/**
 * Mounted at /api/v1/backlinks/workflow, before the router above: the two calls of the monthly Common Crawl job.
 * They accept an API key, or GitHub's short-lived token from this repository's backlinks workflow on its production
 * branch (so the job needs no stored secret). The token opens nothing else.
 */
export const backlinksWorkflowRouter = Router();
const workflowAuth = asyncHandler(async (req, _res, next) => {
  if (authenticate(req).ok || (await isGithubHeartbeat(req, BACKLINKS_WORKFLOW))) return next();
  throw new AppError(401, 'UNAUTHORIZED', 'Send an API key, or a GitHub Actions token from the backlinks workflow.');
});
backlinksWorkflowRouter.use(rateLimit({ max: 120 }));
backlinksWorkflowRouter.get('/settings', workflowAuth, asyncHandler(c.getSettings));
backlinksWorkflowRouter.post('/import/commoncrawl', workflowAuth, validate(ccBody), asyncHandler(c.commoncrawl));
