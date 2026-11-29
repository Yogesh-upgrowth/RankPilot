import { Router } from 'express';
import { asyncHandler, rateLimit, requireApiKey, validate } from '../../../shared/middleware';
import * as c from '../controllers';
import { decisionBody, idParam, listQuery, publishBody, refreshBody } from '../types';

export const opportunitiesRouter = Router();

opportunitiesRouter.use(requireApiKey);
opportunitiesRouter.use(rateLimit());
opportunitiesRouter.get('/', validate(listQuery, 'query'), asyncHandler(c.list));
opportunitiesRouter.post('/refresh', validate(refreshBody), asyncHandler(c.refresh));
opportunitiesRouter.post('/publish', validate(publishBody), asyncHandler(c.publish));
opportunitiesRouter.post('/:id/decision', validate(idParam, 'params'), validate(decisionBody), asyncHandler(c.decide));
opportunitiesRouter.get('/:id/brief', validate(idParam, 'params'), asyncHandler(c.brief));
