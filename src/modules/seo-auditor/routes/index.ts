import { Router } from 'express';
import { asyncHandler, rateLimit, requireApiKey, validate } from '../../../shared/middleware';
import * as c from '../controllers';
import { createBody, detailQuery, idParam, listQuery, reportQuery, siteBody } from '../validators';

export const auditRouter = Router();

// API-key authentication (when API_KEYS is set) and rate limiting apply to every audit route, as for Modules 2-4.
auditRouter.use(requireApiKey);
auditRouter.use(rateLimit());

// literal paths before /:id
auditRouter.get('/knowledge-base', asyncHandler(c.knowledgeBase));
auditRouter.get('/providers', asyncHandler(c.providers));

// site sample: literal paths before /:id
auditRouter.post('/site', validate(siteBody), asyncHandler(c.createSite));
auditRouter.get('/site/:id', validate(idParam, 'params'), asyncHandler(c.getSite));
auditRouter.get('/sites', validate(listQuery.pick({ page: true, limit: true }), 'query'), asyncHandler(c.listSites));

auditRouter.post('/', validate(createBody), asyncHandler(c.create));
auditRouter.get('/', validate(listQuery, 'query'), asyncHandler(c.list));
auditRouter.get('/:id', validate(idParam, 'params'), validate(detailQuery, 'query'), asyncHandler(c.get));
auditRouter.get('/:id/report', validate(idParam, 'params'), validate(reportQuery, 'query'), asyncHandler(c.report));
