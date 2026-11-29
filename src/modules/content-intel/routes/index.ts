import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, rateLimit, requireApiKey, validate } from '../../../shared/middleware';
import * as c from '../controllers';

const idParam = z.object({ id: z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id') });
const siteQuery = z.object({ host: z.string().trim().min(3).max(300), limit: z.coerce.number().int().min(1).max(500).default(100) });

export const qualityRouter = Router();
qualityRouter.use(requireApiKey);
qualityRouter.use(rateLimit());
/** latest quality score of each audited page of a site, weakest first */
qualityRouter.get('/', validate(siteQuery, 'query'), asyncHandler(c.site));
/** score (again) every page of a site audit, compared with each other */
qualityRouter.post('/site-audits/:id', validate(idParam, 'params'), asyncHandler(c.scoreSite));
/** the quality report of one audited page, on its own */
qualityRouter.get('/audits/:id', validate(idParam, 'params'), asyncHandler(c.scoreOne));
