import { Router } from 'express';
import { asyncHandler, rateLimit, requireApiKey, validate } from '../../../shared/middleware';
import * as c from '../controllers';
import { benchmarkIdParam, startBenchmarkBody, suggestKeywordBody } from '../types';

export const competitorBenchmarkRouter = Router();

// Same protection as the audit and plan routes: API key (when API_KEYS is set) and a rate limit.
competitorBenchmarkRouter.use(requireApiKey);
competitorBenchmarkRouter.use(rateLimit());

// literal paths before /:id
competitorBenchmarkRouter.get('/providers', asyncHandler(c.providers));
competitorBenchmarkRouter.post('/keyword-suggestion', validate(suggestKeywordBody), asyncHandler(c.keywordSuggestion));
competitorBenchmarkRouter.post('/', validate(startBenchmarkBody), asyncHandler(c.create));
competitorBenchmarkRouter.get('/:id', validate(benchmarkIdParam, 'params'), asyncHandler(c.get));
