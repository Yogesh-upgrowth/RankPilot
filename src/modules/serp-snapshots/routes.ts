import { Router } from 'express';
import { z } from 'zod';
import { asyncHandler, rateLimit, requireApiKey, validate } from '../../shared/middleware';
import { DEFAULT_TOP, MAX_TOP, analyzeSnapshot, crawlSnapshot } from './pages';
import { DEFAULT_DEPTH, MAX_DEPTH, captureSnapshot, getSnapshot, listSnapshots, whatChanged } from './service';

/** Mounted at /api/v1/serp-snapshots: save what Google shows for a search (up to the top 50), list and compare the saved copies. */
export const serpSnapshotsRouter = Router();
serpSnapshotsRouter.use(requireApiKey);
serpSnapshotsRouter.use(rateLimit());

const oid = z.object({ id: z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id') });
const createBody = z.object({
  keyword: z.string().trim().min(2).max(200),
  depth: z.number().int().min(10).max(MAX_DEPTH).default(DEFAULT_DEPTH),
  domain: z.string().trim().min(3).max(253).optional(),
});
const listQuery = z.object({ keyword: z.string().trim().max(200).optional(), limit: z.coerce.number().int().min(1).max(200).default(50) });
const crawlBody = z.object({ top: z.number().int().min(1).max(MAX_TOP).default(DEFAULT_TOP) });
const analyzeBody = z.object({ page: z.string().trim().url().max(2000).optional() });
const changesQuery = z.object({ keyword: z.string().trim().min(2).max(200) });

serpSnapshotsRouter.post('/', validate(createBody), asyncHandler(async (req, res) => res.status(201).json(await captureSnapshot(req.body))));
serpSnapshotsRouter.get('/', validate(listQuery, 'query'), asyncHandler(async (req, res) => res.json({ snapshots: await listSnapshots(req.query.keyword as string | undefined, Number(req.query.limit) || 50) })));
serpSnapshotsRouter.get('/changes', validate(changesQuery, 'query'), asyncHandler(async (req, res) => res.json(await whatChanged(String(req.query.keyword)))));
serpSnapshotsRouter.get('/:id', validate(oid, 'params'), asyncHandler(async (req, res) => res.json(await getSnapshot(req.params.id!))));
serpSnapshotsRouter.post('/:id/read', validate(oid, 'params'), validate(crawlBody), asyncHandler(async (req, res) => res.json(await crawlSnapshot(req.params.id!, { top: req.body.top }))));
serpSnapshotsRouter.post('/:id/analyze', validate(oid, 'params'), validate(analyzeBody), asyncHandler(async (req, res) => res.json(await analyzeSnapshot(req.params.id!, req.body.page))));
