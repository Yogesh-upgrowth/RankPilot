import { Router } from 'express';
import { asyncHandler, rateLimit, requireApiKey, validate } from '../../../shared/middleware';
import * as c from '../controllers';
import { clustersQuery, contentGapsQuery, keywordParams, keywordsQuery, listQuery, mappingQuery, opportunitiesQuery, outputQuery, researchIdParam, researchJobParam, startResearchBody } from '../validators';

export const researchRouter = Router();

// Authentication (when API_KEYS is set) and rate limiting apply to every research route
researchRouter.use(requireApiKey);
researchRouter.use(rateLimit());

researchRouter.post('/', validate(startResearchBody), asyncHandler(c.startResearch));
researchRouter.get('/providers', asyncHandler(c.providers));
researchRouter.get('/jobs/:jobId', validate(researchJobParam, 'params'), asyncHandler(c.jobStatus));

researchRouter.get('/:researchId', validate(researchIdParam, 'params'), asyncHandler(c.report));
researchRouter.get('/:researchId/output', validate(researchIdParam, 'params'), validate(outputQuery, 'query'), asyncHandler(c.output));
researchRouter.get('/:researchId/keywords', validate(researchIdParam, 'params'), validate(keywordsQuery, 'query'), asyncHandler(c.keywords));
researchRouter.get('/:researchId/keywords/:keywordId', validate(keywordParams, 'params'), asyncHandler(c.keywordDetail));
researchRouter.get('/:researchId/clusters', validate(researchIdParam, 'params'), validate(clustersQuery, 'query'), asyncHandler(c.clusters));
researchRouter.get('/:researchId/competitors', validate(researchIdParam, 'params'), validate(listQuery, 'query'), asyncHandler(c.competitors));
researchRouter.get('/:researchId/content-gaps', validate(researchIdParam, 'params'), validate(contentGapsQuery, 'query'), asyncHandler(c.contentGaps));
researchRouter.get('/:researchId/opportunities', validate(researchIdParam, 'params'), validate(opportunitiesQuery, 'query'), asyncHandler(c.opportunities));
researchRouter.get('/:researchId/page-mapping', validate(researchIdParam, 'params'), validate(mappingQuery, 'query'), asyncHandler(c.pageMapping));

researchRouter.post('/:researchId/keywords/refresh', validate(researchIdParam, 'params'), asyncHandler(c.refreshKeywords));
researchRouter.post('/:researchId/competitors/refresh', validate(researchIdParam, 'params'), asyncHandler(c.refreshCompetitors));
