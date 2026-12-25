import { Router } from 'express';
import { z } from 'zod';
import { AppError } from '../../shared/errors';
import { asyncHandler, rateLimit, requireApiKey, validate } from '../../shared/middleware';
import { ownsInstallation, requireUser } from '../github/controllers';
import { assertRepo } from '../github/services/repoService';
import { CHANGE_TYPES } from '../page-draft-generator/types';
import {
  FIX_GROUPS,
  candidates,
  categories,
  createCampaign,
  deepCheck,
  deleteCampaign,
  getCampaign,
  home,
  listCampaigns,
  publishCampaign,
  reviewCampaign,
  runCompetitors,
  startDrafts,
  updateCampaign,
} from './service';

/** Mounted at /api/v1/campaigns: the five steps of a campaign (choose pages, see who wins, pick changes, check drafts, publish). */
export const campaignsRouter = Router();
campaignsRouter.use(requireApiKey);
campaignsRouter.use(rateLimit());

const site = z.string().trim().min(3).max(500);
const oid = z.object({ id: z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id') });
const url = z.string().trim().url().max(2000);
const source = z.enum(['template', 'gsc', 'paste']);

const categoriesQuery = z.object({ siteUrl: site });
const candidatesBody = z.object({
  siteUrl: site,
  source,
  template: z.string().trim().max(300).optional(),
  urls: z.array(url).max(1000).optional(),
  filter: z.enum(['all', 'in', 'out', 'unchecked', 'p2', 'few', 'falling']).default('all'),
  page: z.number().int().min(1).default(1),
  limit: z.number().int().min(1).max(200).default(50),
});
const createBody = z.object({
  siteUrl: site,
  name: z.string().trim().max(120).optional(),
  source,
  template: z.string().trim().max(300).optional(),
  urls: z.array(url).max(1000).optional(),
  allExcept: z.array(url).max(1000).optional(),
  useAi: z.boolean().optional(),
});
const switches = z.record(z.string().max(40), z.boolean());
const updateBody = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  urls: z.array(url).min(1).max(1000).optional(),
  fixes: switches.optional(),
  ideas: switches.optional(),
  submit: z.object({ sitemap: z.boolean(), indexnow: z.boolean(), inspect: z.boolean(), track: z.boolean() }).partial().optional(),
  useAi: z.boolean().optional(),
  stage: z.enum(['pages', 'competitors', 'fixes']).optional(),
});
const publishBody = z.object({
  installationId: z.number().int().positive(),
  repo: z.string().min(3).max(201),
  base: z.string().min(1).max(100).optional(),
  submit: z.object({ sitemap: z.boolean(), indexnow: z.boolean(), inspect: z.boolean(), track: z.boolean() }).partial().optional(),
});

campaignsRouter.get('/home', validate(categoriesQuery, 'query'), asyncHandler(async (req, res) => res.json(await home(String(req.query.siteUrl)))));
campaignsRouter.get('/categories', validate(categoriesQuery, 'query'), asyncHandler(async (req, res) => res.json(await categories(String(req.query.siteUrl)))));
campaignsRouter.post('/candidates', validate(candidatesBody), asyncHandler(async (req, res) => res.json(await candidates(req.body))));
campaignsRouter.get('/fix-types', (_req, res) => res.json({ groups: FIX_GROUPS, types: CHANGE_TYPES }));
campaignsRouter.get('/', asyncHandler(async (req, res) => res.json({ campaigns: await listCampaigns(typeof req.query.siteUrl === 'string' ? req.query.siteUrl : undefined) })));
campaignsRouter.post('/', validate(createBody), asyncHandler(async (req, res) => res.status(201).json(await createCampaign(req.body, req.githubUser?.login ? String(req.githubUser.login) : 'anonymous'))));
campaignsRouter.get('/:id', validate(oid, 'params'), asyncHandler(async (req, res) => res.json(await getCampaign(req.params.id!))));
campaignsRouter.patch('/:id', validate(oid, 'params'), validate(updateBody), asyncHandler(async (req, res) => res.json(await updateCampaign(req.params.id!, req.body))));
campaignsRouter.delete('/:id', validate(oid, 'params'), asyncHandler(async (req, res) => res.json(await deleteCampaign(req.params.id!))));
campaignsRouter.post('/:id/competitors', validate(oid, 'params'), asyncHandler(async (req, res) => res.json(await runCompetitors(req.params.id!))));
campaignsRouter.post('/:id/deep-check', validate(oid, 'params'), asyncHandler(async (req, res) => res.json(await deepCheck(req.params.id!))));
campaignsRouter.post('/:id/drafts', validate(oid, 'params'), asyncHandler(async (req, res) => res.json(await startDrafts(req.params.id!))));
campaignsRouter.get('/:id/review', validate(oid, 'params'), asyncHandler(async (req, res) => res.json(await reviewCampaign(req.params.id!))));
// publishing opens pull requests in the person's repository: it needs their GitHub sign-in and an installation they own
campaignsRouter.post(
  '/:id/publish',
  validate(oid, 'params'),
  asyncHandler(requireUser),
  validate(publishBody),
  asyncHandler(async (req, res) => {
    const b = req.body as z.infer<typeof publishBody>;
    if (!ownsInstallation(req.githubUser!, b.installationId)) throw new AppError(403, 'NOT_YOUR_INSTALLATION', 'That GitHub installation is not connected to your account.');
    assertRepo(b.repo);
    res.json(await publishCampaign(req.params.id!, { ...b, userId: String(req.githubUser!._id), readBy: req.githubUser!.login }));
  }),
);
