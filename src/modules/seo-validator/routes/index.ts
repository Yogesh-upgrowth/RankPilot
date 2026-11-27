import { Router } from 'express';
import { asyncHandler, rateLimit, requireApiKey, validate } from '../../../shared/middleware';
import * as c from '../controllers';
import '../services/validationService'; // registers the job runner used by inline dispatch
import { contentIdParam, historyQuery, issuesQuery, jobIdParam, latestQuery, patchRuleBody, revalidateBody, ruleIdParam, rulesQuery, runBody, scopeQuery, validationIdParam } from '../validators';

export const validationRouter = Router();

// Authentication (when API_KEYS is set) and rate limiting apply to every validation route, as for Modules 2 and 3.
validationRouter.use(requireApiKey);
validationRouter.use(rateLimit());

const scoped = validate(scopeQuery, 'query');

// ---- meta, rules and jobs (literal paths are declared before /:validationId)
validationRouter.get('/providers', asyncHandler(c.providers));
validationRouter.get('/rules', validate(rulesQuery, 'query'), asyncHandler(c.rules));
validationRouter.patch('/rules/:ruleId', validate(ruleIdParam, 'params'), validate(patchRuleBody), asyncHandler(c.patchRule));
validationRouter.get('/jobs/:jobId', validate(jobIdParam, 'params'), scoped, asyncHandler(c.job));

// ---- run
validationRouter.post('/run', validate(runBody), asyncHandler(c.run));

// ---- per content
validationRouter.get('/content/:contentId', validate(contentIdParam, 'params'), validate(historyQuery, 'query'), asyncHandler(c.history));
validationRouter.get('/content/:contentId/latest', validate(contentIdParam, 'params'), validate(latestQuery, 'query'), asyncHandler(c.latest));
validationRouter.post('/content/:contentId/revalidate', validate(contentIdParam, 'params'), validate(revalidateBody), asyncHandler(c.revalidate));

// ---- per validation report
validationRouter.get('/:validationId', validate(validationIdParam, 'params'), scoped, asyncHandler(c.get));
validationRouter.get('/:validationId/issues', validate(validationIdParam, 'params'), validate(issuesQuery, 'query'), asyncHandler(c.issues));
validationRouter.get('/:validationId/summary', validate(validationIdParam, 'params'), scoped, asyncHandler(c.summary));
validationRouter.get('/:validationId/contract', validate(validationIdParam, 'params'), scoped, asyncHandler(c.contract));
