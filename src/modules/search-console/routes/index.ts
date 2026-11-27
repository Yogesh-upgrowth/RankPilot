import { Router } from 'express';
import { asyncHandler, rateLimit, requireApiKey, validate } from '../../../shared/middleware';
import * as c from '../controllers';
import { idParam, improveBody, opportunitiesQuery, syncBody } from '../types';

export const gscRouter = Router();

// Google redirects the browser here, so it cannot carry an API key. It is safe: it only completes a sign-in whose one-time,
// 10-minute state was issued to an authenticated POST /connect.
gscRouter.get('/callback', asyncHandler(c.callback));

gscRouter.use(requireApiKey);
gscRouter.use(rateLimit());
gscRouter.get('/status', asyncHandler(c.status));
gscRouter.post('/connect', asyncHandler(c.connect));
gscRouter.delete('/connection', asyncHandler(c.disconnect));
gscRouter.get('/properties', asyncHandler(c.properties));
gscRouter.post('/sync', validate(syncBody), asyncHandler(c.sync));
gscRouter.get('/snapshots/:id', validate(idParam, 'params'), asyncHandler(c.snapshot));
gscRouter.get('/opportunities', validate(opportunitiesQuery, 'query'), asyncHandler(c.opportunities));
gscRouter.post('/improve', validate(improveBody), asyncHandler(c.improve));
