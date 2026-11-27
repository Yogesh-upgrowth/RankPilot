import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, rateLimit, requireApiKey, validate } from '../../../shared/middleware';
import * as c from '../controllers';
import { createPlanBody, listPlansQuery, patchRecommendationBody, planQuery } from '../types';

export const strategistRouter = Router();

// Same protection as the audit routes: API key (when API_KEYS is set) and a rate limit.
strategistRouter.use(requireApiKey);
strategistRouter.use(rateLimit());

const oid = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
const idParam = z.object({ id: oid });
const auditParam = z.object({ auditId: oid });
const recParam = z.object({ id: oid, recommendationId: z.string().regex(/^REC-\d{3,4}$/) });
const reportQuery = z.object({ format: z.enum(['json', 'markdown']).default('json') });

// literal paths before /:id
strategistRouter.get('/providers', asyncHandler(c.providers));
strategistRouter.get('/audit/:auditId', validate(auditParam, 'params'), asyncHandler(c.forAudit));
strategistRouter.post('/', validate(createPlanBody), asyncHandler(c.create));
strategistRouter.get('/', validate(listPlansQuery, 'query'), asyncHandler(c.list));
strategistRouter.get('/:id', validate(idParam, 'params'), validate(planQuery, 'query'), asyncHandler(c.get));
strategistRouter.get('/:id/report', validate(idParam, 'params'), validate(reportQuery, 'query'), asyncHandler(c.report));
strategistRouter.patch('/:id/recommendations/:recommendationId', validate(recParam, 'params'), validate(patchRecommendationBody), asyncHandler(c.patchRecommendation));
