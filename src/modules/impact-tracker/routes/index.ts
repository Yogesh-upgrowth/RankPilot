import { Router } from 'express';
import { asyncHandler, rateLimit, requireApiKey, validate } from '../../../shared/middleware';
import * as c from '../controllers';
import { createImpactBody, idParam, listQuery, reportQuery } from '../types';

export const impactRouter = Router();

impactRouter.use(requireApiKey);
impactRouter.use(rateLimit());

impactRouter.post('/', validate(createImpactBody), asyncHandler(c.create));
impactRouter.get('/', validate(listQuery, 'query'), asyncHandler(c.list));
impactRouter.post('/:id/measure', validate(idParam, 'params'), asyncHandler(c.measure));
impactRouter.get('/:id', validate(idParam, 'params'), asyncHandler(c.get));
impactRouter.get('/:id/report', validate(idParam, 'params'), validate(reportQuery, 'query'), asyncHandler(c.report));
