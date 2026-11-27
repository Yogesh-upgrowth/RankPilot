import { Router } from 'express';
import { asyncHandler, rateLimit, requireApiKey, validate } from '../../../shared/middleware';
import * as c from '../controllers';
import { changeParams, createHandoffBody, decisionBody, idParam, listQuery, reportQuery } from '../types';

export const handoffRouter = Router();

handoffRouter.use(requireApiKey);
handoffRouter.use(rateLimit());

handoffRouter.post('/', validate(createHandoffBody), asyncHandler(c.create));
handoffRouter.get('/', validate(listQuery, 'query'), asyncHandler(c.list));
handoffRouter.get('/:id', validate(idParam, 'params'), asyncHandler(c.get));
handoffRouter.get('/:id/report', validate(idParam, 'params'), validate(reportQuery, 'query'), asyncHandler(c.report));
handoffRouter.patch('/:id/changes/:changeId', validate(changeParams, 'params'), validate(decisionBody), asyncHandler(c.decideChange));
