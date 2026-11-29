import { Router } from 'express';
import { asyncHandler, rateLimit, requireApiKey } from '../../../shared/middleware';
import * as c from '../controllers';

/** Mounted at /api/v1. /auth/me, /cron/tick and /internal/continue are public routes with their own checks (app.ts). */
export const systemRouter = Router();

systemRouter.get('/auth/me', rateLimit({ max: 120 }), asyncHandler(c.me));
systemRouter.get('/system/status', requireApiKey, rateLimit({ max: 30 }), asyncHandler(c.status));
systemRouter.get('/cron/tick', rateLimit({ max: 30 }), asyncHandler(c.tick));
systemRouter.post('/cron/tick', rateLimit({ max: 30 }), asyncHandler(c.tick));
systemRouter.post('/internal/continue', rateLimit({ max: 300 }), asyncHandler(c.continueJob));
