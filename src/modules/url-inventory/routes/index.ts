import { Router } from 'express';
import { asyncHandler, rateLimit, requireApiKey, validate } from '../../../shared/middleware';
import * as c from '../controllers';
import { discoverBody, idParam, listQuery, sitePagesQuery, siteQuery, siteRefreshBody } from '../types';

export { recoverInterruptedInventories } from '../services/inventoryService';
export const urlInventoryRouter = Router();

urlInventoryRouter.use(requireApiKey);
urlInventoryRouter.use(rateLimit());
// the continuous inventory of a property (kept up to date by the daily inventory.refresh job)
urlInventoryRouter.get('/site', validate(siteQuery, 'query'), asyncHandler(c.siteSummary));
urlInventoryRouter.get('/site/pages', validate(sitePagesQuery, 'query'), asyncHandler(c.sitePages));
urlInventoryRouter.post('/site/refresh', validate(siteRefreshBody), asyncHandler(c.siteRefresh));
// one-off runs
urlInventoryRouter.post('/', validate(discoverBody), asyncHandler(c.start));
urlInventoryRouter.get('/:id', validate(idParam, 'params'), validate(listQuery, 'query'), asyncHandler(c.get));
