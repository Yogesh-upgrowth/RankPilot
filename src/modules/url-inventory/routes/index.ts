import { Router } from 'express';
import { asyncHandler, rateLimit, requireApiKey, validate } from '../../../shared/middleware';
import * as c from '../controllers';
import { discoverBody, idParam, listQuery } from '../types';

export { recoverInterruptedInventories } from '../services/inventoryService';
export const urlInventoryRouter = Router();

urlInventoryRouter.use(requireApiKey);
urlInventoryRouter.use(rateLimit());
urlInventoryRouter.post('/', validate(discoverBody), asyncHandler(c.start));
urlInventoryRouter.get('/:id', validate(idParam, 'params'), validate(listQuery, 'query'), asyncHandler(c.get));
