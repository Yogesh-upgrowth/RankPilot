import { Router, type NextFunction, type Request, type Response } from 'express';
import { z } from 'zod';
import { AppError } from '../../shared/errors';
import { asyncHandler, rateLimit, requireApiKey, validate } from '../../shared/middleware';
import { workDeadline } from '../../shared/runtime/background';
import { ownsInstallation, requireUser } from '../github/controllers';
import { assertRepo } from '../github/services/repoService';
import { COOLDOWN_DAYS, MAX_PER_RUN, getGuide, keywordStatus, listGuides, publishNewGuides, runAuto } from './autorun';
import { discoverTopics } from './discover';
import { getState, pickFromUploads, runScheduled, saveSchedule, setEnabled } from './scheduled';
import { createTrendCampaign, getTrend, listTrends, runTrend } from './service';

/** Mounted at /api/v1/trends: what is trending for a topic (Google top 10, Reddit, Quora), the pages it points at, and a campaign from it. */
export const trendsRouter = Router();
trendsRouter.use(requireApiKey);
trendsRouter.use(rateLimit());

const oid = z.object({ id: z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id') });
const kind = z.enum(['sector', 'developer', 'project', 'listing']);
const site = z.string().trim().min(3).max(300);
const runBody = z.object({ siteUrl: site, topic: z.string().trim().min(3).max(150), kind: kind.optional() });
const listQuery = z.object({ siteUrl: site.optional(), limit: z.coerce.number().int().min(1).max(100).default(30) });
const campaignBody = z.object({
  kinds: z.array(kind).max(4).optional(),
  urls: z.array(z.string().trim().url().max(2000)).max(200).optional(),
  includeFallback: z.boolean().optional(),
});

const publishTarget = z.object({ installationId: z.number().int().positive(), repo: z.string().min(3).max(201), base: z.string().min(1).max(100).optional() });
const autoBody = z.object({ siteUrl: site, count: z.number().int().min(1).max(MAX_PER_RUN).default(3), keywords: z.array(z.string().trim().min(3).max(150)).max(MAX_PER_RUN).optional(), discover: z.boolean().default(false), seeds: z.array(z.string().trim().min(3).max(80)).max(3).optional(), publish: publishTarget.optional() });
const guidesPublishBody = z.object({ siteUrl: site, ids: z.array(z.string().regex(/^[a-f\d]{24}$/i)).max(10).optional(), dryRun: z.boolean().default(false) }).merge(publishTarget);
const siteQuery = z.object({ siteUrl: site });

/** Opening a pull request needs the person's GitHub sign-in and an installation they own. */
const signedInWhenPublishing = (req: Request, res: Response, next: NextFunction) => (req.body?.installationId || req.body?.publish ? requireUser(req, res, next) : next());
function checkTarget(req: Request, t: { installationId: number; repo: string }) {
  if (!ownsInstallation(req.githubUser!, t.installationId)) throw new AppError(403, 'NOT_YOUR_INSTALLATION', 'That GitHub installation is not connected to your account.');
  assertRepo(t.repo);
}

trendsRouter.get('/keywords', validate(siteQuery, 'query'), asyncHandler(async (req, res) => res.json({ keywords: await keywordStatus(String(req.query.siteUrl)) })));
/** What Discover would pick, without running anything: the phrases, their monthly searches, and where they came from. */
trendsRouter.post(
  '/discover',
  validate(z.object({ siteUrl: site, count: z.number().int().min(1).max(MAX_PER_RUN).default(5), seeds: z.array(z.string().trim().min(3).max(80)).max(3).optional() })),
  asyncHandler(async (req, res) => res.json(await discoverTopics({ siteUrl: req.body.siteUrl, count: req.body.count, seeds: req.body.seeds, cooldownDays: COOLDOWN_DAYS }))),
);
trendsRouter.post(
  '/auto',
  signedInWhenPublishing,
  validate(autoBody),
  asyncHandler(async (req, res) => {
    const b = req.body as z.infer<typeof autoBody>;
    if (b.publish) checkTarget(req, b.publish);
    res.status(201).json(await runAuto({ deadline: workDeadline(), siteUrl: b.siteUrl, count: b.count, keywords: b.keywords, discover: b.discover, seeds: b.seeds, publish: b.publish ? { ...b.publish, userId: String(req.githubUser!._id) } : null }));
  }),
);
const scheduleBody = z.object({
  siteUrl: site,
  installationId: z.number().int().positive(),
  repo: z.string().min(3).max(201),
  base: z.string().min(1).max(100).optional(),
  count: z.number().int().min(1).max(4).optional(),
  everyHours: z.number().int().min(1).max(24).optional(),
  maxOpenPrs: z.number().int().min(1).max(50).optional(),
  enabled: z.boolean().optional(),
});
/** The automatic schedule: keywords from the uploaded Keyword Planner export, a run every few hours, a pull request each. */
/** The settings, the last result, and (when a site is known) the keywords the next run would take from the upload. */
trendsRouter.get(
  '/schedule',
  asyncHandler(async (req, res) => {
    const state = await getState();
    const siteUrl = (req.query.siteUrl as string | undefined) || state.schedule?.siteUrl;
    const next = siteUrl ? await pickFromUploads(siteUrl, state.schedule?.count ?? 3).catch(() => []) : [];
    res.json({ ...state, next });
  }),
);
trendsRouter.put(
  '/schedule',
  requireUser,
  validate(scheduleBody),
  asyncHandler(async (req, res) => {
    const b = req.body as z.infer<typeof scheduleBody>;
    checkTarget(req, b);
    res.json(await saveSchedule({ ...b, userId: String(req.githubUser!._id) }));
  }),
);
trendsRouter.post('/schedule/enable', validate(z.object({ enabled: z.boolean() })), asyncHandler(async (req, res) => res.json(await setEnabled(req.body.enabled))));
trendsRouter.post('/schedule/run', asyncHandler(async (_req, res) => res.status(202).json(await runScheduled({ force: true, deadline: workDeadline() }))));
trendsRouter.get('/guides', validate(siteQuery.partial(), 'query'), asyncHandler(async (req, res) => res.json({ guides: await listGuides(req.query.siteUrl as string | undefined) })));
trendsRouter.get('/guides/:id', validate(oid, 'params'), asyncHandler(async (req, res) => res.json(await getGuide(req.params.id!))));
trendsRouter.post(
  '/guides/publish',
  signedInWhenPublishing,
  validate(guidesPublishBody),
  asyncHandler(async (req, res) => {
    const b = req.body as z.infer<typeof guidesPublishBody>;
    checkTarget(req, b);
    res.json(await publishNewGuides({ siteUrl: b.siteUrl, ids: b.ids, dryRun: b.dryRun, publish: { installationId: b.installationId, repo: b.repo, base: b.base, userId: String(req.githubUser!._id), readBy: req.githubUser!.login } }));
  }),
);

trendsRouter.post('/', validate(runBody), asyncHandler(async (req, res) => res.status(201).json(await runTrend(req.body))));
trendsRouter.get('/', validate(listQuery, 'query'), asyncHandler(async (req, res) => res.json({ runs: await listTrends(req.query.siteUrl as string | undefined, Number(req.query.limit) || 30) })));
trendsRouter.get('/:id', validate(oid, 'params'), asyncHandler(async (req, res) => res.json(await getTrend(req.params.id!))));
trendsRouter.post('/:id/campaign', validate(oid, 'params'), validate(campaignBody), asyncHandler(async (req, res) => res.status(201).json(await createTrendCampaign(req.params.id!, req.body, req.githubUser?.login ? String(req.githubUser.login) : 'anonymous'))));
