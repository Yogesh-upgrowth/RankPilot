import { Router } from 'express';
import { asyncHandler, rateLimit, requireApiKey, validate } from '../../../shared/middleware';
import * as c from '../controllers';
import { idParam, scanBody } from '../types';

export { recoverInterruptedScans } from '../services/searchGapService';
export const searchGapsRouter = Router();

searchGapsRouter.use(requireApiKey);
searchGapsRouter.use(rateLimit());
searchGapsRouter.post('/', validate(scanBody), asyncHandler(c.start));
searchGapsRouter.get('/:id', validate(idParam, 'params'), asyncHandler(c.get));
