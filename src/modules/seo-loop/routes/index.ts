import { Router } from 'express';
import { asyncHandler, rateLimit, requireApiKey, validate } from '../../../shared/middleware';
import * as c from '../controllers';
import { cycleParam, idParam, upsertLoopBody } from '../types';

export const loopRouter = Router();

loopRouter.use(requireApiKey);
loopRouter.use(rateLimit());
loopRouter.get('/', asyncHandler(c.list));
loopRouter.put('/', validate(upsertLoopBody), asyncHandler(c.upsert));
loopRouter.post('/:id/run', validate(idParam, 'params'), asyncHandler(c.runNow));
loopRouter.get('/cycles/:cycleId', validate(cycleParam, 'params'), asyncHandler(c.cycle));
loopRouter.post('/cycles/:cycleId/advance', validate(cycleParam, 'params'), asyncHandler(c.advance));
loopRouter.post('/cycles/:cycleId/cancel', validate(cycleParam, 'params'), asyncHandler(c.cancel));
