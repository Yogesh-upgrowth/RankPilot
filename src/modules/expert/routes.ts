import { Router } from 'express';
import { z } from 'zod';
import { drainJobs, enqueue } from '../../shared/jobs/queue';
import { asyncHandler, rateLimit, requireApiKey, validate } from '../../shared/middleware';
import { runInBackground, workDeadline } from '../../shared/runtime/background';
import { VERDICTS } from './engine/judge';
import { requestStudy } from './services/study';
import { expertPages, expertView } from './services/view';

/** Mounted at /api/v1/expert: the study of a website, a verdict for every page, and what the changes did. */
export const expertRouter = Router();
expertRouter.use(requireApiKey);
expertRouter.use(rateLimit());

const site = z.string().trim().min(3).max(300);
const siteOnly = z.object({ siteUrl: site });
const pagesQuery = siteOnly.extend({ verdict: z.enum(VERDICTS).optional(), who: z.enum(['rankpilot', 'you', 'developer', 'nobody']).optional(), type: z.string().max(500).optional(), search: z.string().trim().max(200).optional(), page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(200).default(50) });
/** Works on queued jobs now instead of at the next quarter of an hour. A job is only ever run by one worker. */
const work = (kind: string) => void runInBackground(`expert: ${kind}`, () => drainJobs({ deadline: workDeadline(), kinds: [kind] }));

expertRouter.get('/', validate(siteOnly, 'query'), asyncHandler(async (req, res) => {
  const v = await expertView(String(req.query.siteUrl));
  // while someone watches a study, it goes on without waiting for the next tick
  if (v.study && v.study.stage !== 'done') work('expert.study');
  res.json(v);
}));
expertRouter.get('/pages', validate(pagesQuery, 'query'), asyncHandler(async (req, res) => res.json(await expertPages(req.query as unknown as z.infer<typeof pagesQuery>))));
expertRouter.post('/study', validate(siteOnly), asyncHandler(async (req, res) => {
  const r = await requestStudy(req.body.siteUrl);
  work('expert.study');
  res.status(202).json(r);
}));
/** Looks now whether merged changes are live, read by Google and due for a result. */
expertRouter.post('/check', asyncHandler(async (_req, res) => {
  const j = await enqueue('results.follow', {}, { key: `results.follow:manual:${Math.floor(Date.now() / 60_000)}` });
  work('results.follow');
  res.status(202).json(j);
}));
