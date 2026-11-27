import { Router } from 'express';
import { asyncHandler, rateLimit, requireApiKey, validate } from '../../../shared/middleware';
import * as c from '../controllers';
import { autopilotBody, idParam } from '../types';

export const autopilotRouter = Router();

autopilotRouter.use(requireApiKey);
autopilotRouter.use(rateLimit());
autopilotRouter.post('/', validate(autopilotBody), asyncHandler(c.start));
autopilotRouter.get('/:id', validate(idParam, 'params'), asyncHandler(c.get));
autopilotRouter.post('/:id/resume', validate(idParam, 'params'), asyncHandler(c.resume));
