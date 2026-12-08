import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, rateLimit, requireApiKey, validate } from '../../shared/middleware';
import { CHECK_STATUSES, SUBJECT_TYPES } from './models';
import { checksSummary, listChecks, verifyHandoff, verifyKeywords } from './service';

/** Mounted at /api/v1/checks: what RankPilot checked about its own data and output, and the result of each check. */
export const checksRouter = Router();
checksRouter.use(requireApiKey);
checksRouter.use(rateLimit());

const listQuery = z.object({
  subjectType: z.enum(SUBJECT_TYPES).optional(),
  status: z.enum(CHECK_STATUSES).optional(),
  subject: z.string().max(500).optional(),
  handoffId: z.string().max(24).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
const handoffBody = z.object({ handoffId: z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id') });
const keywordsBody = z.object({ keywords: z.array(z.string().trim().min(2).max(120)).min(1).max(500), country: z.string().trim().length(2).transform((c) => c.toUpperCase()).default('IN'), language: z.string().trim().min(2).max(5).transform((l) => l.toLowerCase()).default('en') });

checksRouter.get('/summary', asyncHandler(async (_req, res) => res.json(await checksSummary())));
checksRouter.get('/', validate(listQuery, 'query'), asyncHandler(async (req, res) => res.json(await listChecks(req.query as unknown as z.infer<typeof listQuery>))));
checksRouter.post('/handoff', validate(handoffBody), asyncHandler(async (req, res) => res.json(await verifyHandoff(req.body.handoffId))));
checksRouter.post('/keywords', validate(keywordsBody), asyncHandler(async (req, res) => res.json(await verifyKeywords(req.body))));
