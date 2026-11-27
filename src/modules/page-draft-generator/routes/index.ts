import { Router } from 'express';
import { asyncHandler, rateLimit, requireApiKey, validate } from '../../../shared/middleware';
import * as c from '../controllers';
import { changeParam, createDraftBody, idParam, listQuery, patchChangeBody, reportQuery } from '../types';

export const draftRouter = Router();

// Same protection as the audit and plan routes: API key (when API_KEYS is set) and a rate limit.
draftRouter.use(requireApiKey);
draftRouter.use(rateLimit());

draftRouter.get('/providers', asyncHandler(c.providers));
draftRouter.post('/', validate(createDraftBody), asyncHandler(c.create));
draftRouter.get('/', validate(listQuery, 'query'), asyncHandler(c.list));
draftRouter.get('/:id', validate(idParam, 'params'), asyncHandler(c.get));
draftRouter.get('/:id/report', validate(idParam, 'params'), validate(reportQuery, 'query'), asyncHandler(c.report));
draftRouter.patch('/:id/changes/:changeId', validate(changeParam, 'params'), validate(patchChangeBody), asyncHandler(c.patchChange));
