import { Router } from 'express';
import { asyncHandler, rateLimit, requireApiKey, validate } from '../../../shared/middleware';
import * as c from '../controllers';
import { createReauditBody, idParam, listQuery, reportQuery } from '../types';

export const reauditRouter = Router();

// Same protection as the audit, plan and draft routes.
reauditRouter.use(requireApiKey);
reauditRouter.use(rateLimit());

reauditRouter.post('/', validate(createReauditBody), asyncHandler(c.create));
reauditRouter.get('/', validate(listQuery, 'query'), asyncHandler(c.list));
reauditRouter.get('/:id', validate(idParam, 'params'), asyncHandler(c.get));
reauditRouter.get('/:id/report', validate(idParam, 'params'), validate(reportQuery, 'query'), asyncHandler(c.report));
