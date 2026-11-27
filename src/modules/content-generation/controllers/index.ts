import type { Request, Response } from 'express';
import { providerStatus } from '../providers/factory';
import * as brand from '../services/brandVoiceService';
import * as brief from '../services/briefService';
import * as gen from '../services/generationService';
import { createQualityJob } from '../services/jobRunner';
import * as jobs from '../services/jobs';
import * as quality from '../services/qualityService';
import * as refresh from '../services/refreshService';
import * as strategy from '../services/strategyService';

/** Who made a change, for version history and review trails. Header is optional and sanitised; never trusted for access control. */
const actor = (req: Request) => {
  const raw = req.header('x-actor-id') ?? '';
  const clean = raw.replace(/[^A-Za-z0-9._@-]/g, '').slice(0, 64);
  return clean || 'api-user';
};
const scope = (req: Request) => (req.query as any).projectId as string | undefined;
const accepted = (res: Response, body: Record<string, unknown>, job: any, deduplicated: boolean) =>
  res.status(202).json({ ...body, jobId: String(job._id ?? job.jobId), status: job.status, deduplicated, statusUrl: `/api/v1/content/jobs/${job._id ?? job.jobId}` });

// ---------------------------------------------------------------- meta / jobs
export const providers = async (_req: Request, res: Response) => res.json(providerStatus());
export const jobStatus = async (req: Request, res: Response) => res.json(await jobs.getJob(req.params.jobId, scope(req)));
export const cancelJob = async (req: Request, res: Response) => res.json(await jobs.cancelJob(req.params.jobId));

// ---------------------------------------------------------------- strategy
export const createStrategy = async (req: Request, res: Response) => {
  const r = await strategy.createStrategy(req.body, actor(req));
  accepted(res, { strategyId: r.strategy.strategyId, projectId: r.strategy.projectId, researchId: r.strategy.researchId, strategyUrl: `/api/v1/content/strategies/${r.strategy.strategyId}` }, r.job, r.deduplicated);
};
export const getStrategy = async (req: Request, res: Response) => res.json(await strategy.getStrategy(req.params.strategyId, scope(req)));
export const patchStrategy = async (req: Request, res: Response) => {
  await strategy.getStrategy(req.params.strategyId, scope(req)); // ownership check when projectId is given
  res.json(await strategy.patchStrategy(req.params.strategyId, req.body));
};

// ---------------------------------------------------------------- briefs / outlines
export const createBrief = async (req: Request, res: Response) => {
  const r = await brief.createBrief(req.body, actor(req));
  accepted(res, { briefId: r.brief.briefId, projectId: r.brief.projectId, briefUrl: `/api/v1/content/briefs/${r.brief.briefId}` }, r.job, r.deduplicated);
};
export const getBrief = async (req: Request, res: Response) => res.json(await brief.getBrief(req.params.briefId, scope(req)));
export const patchBrief = async (req: Request, res: Response) => {
  await brief.getBrief(req.params.briefId, scope(req));
  res.json(await brief.patchBrief(req.params.briefId, req.body));
};
export const approveBrief = async (req: Request, res: Response) => {
  await brief.getBrief(req.params.briefId, scope(req));
  res.json(await brief.approveBrief(req.params.briefId, actor(req)));
};
export const requestBriefRevision = async (req: Request, res: Response) => {
  await brief.getBrief(req.params.briefId, scope(req));
  res.json(await brief.requestBriefRevision(req.params.briefId, req.body.notes));
};
export const regenerateBrief = async (req: Request, res: Response) => {
  await brief.getBrief(req.params.briefId, scope(req));
  const r = await brief.regenerateBrief(req.params.briefId, actor(req));
  accepted(res, { briefId: r.brief.briefId }, r.job, r.deduplicated);
};
export const createOutline = async (req: Request, res: Response) => {
  await brief.getBrief(req.params.briefId, scope(req));
  const r = await brief.createOutline(req.params.briefId, req.body, actor(req));
  accepted(res, { briefId: req.params.briefId }, r.job, r.deduplicated);
};
export const patchOutline = async (req: Request, res: Response) => {
  await brief.getBrief(req.params.briefId, scope(req));
  res.json(await brief.patchOutline(req.params.briefId, req.body));
};
export const approveOutline = async (req: Request, res: Response) => {
  await brief.getBrief(req.params.briefId, scope(req));
  res.json(await brief.approveOutline(req.params.briefId));
};

// ---------------------------------------------------------------- content
export const generate = async (req: Request, res: Response) => {
  const r = await gen.createContent(req.body, actor(req));
  if ('dryRun' in r) return res.json(r);
  accepted(res, { contentId: r.content.contentId, projectId: r.content.projectId, estimate: r.estimate, contentUrl: `/api/v1/content/${r.content.contentId}` }, r.job, r.deduplicated);
};
export const getContent = async (req: Request, res: Response) => res.json(await gen.getContent(req.params.contentId, scope(req)));
export const getContract = async (req: Request, res: Response) => res.json(gen.toContract(await gen.mustContent(req.params.contentId, scope(req))));
export const patchContent = async (req: Request, res: Response) => res.json(await gen.editContent(req.params.contentId, req.body, actor(req), scope(req)));
export const regenerate = async (req: Request, res: Response) => {
  await gen.mustContent(req.params.contentId, scope(req));
  const r = await gen.regenerateContent(req.params.contentId, req.body, actor(req));
  accepted(res, { contentId: req.params.contentId }, r.job, r.deduplicated);
};
export const regenerateSection = async (req: Request, res: Response) => {
  await gen.mustContent(req.params.contentId, scope(req));
  const r = await gen.regenerateSection(req.params.contentId, req.params.sectionId, req.body, actor(req));
  accepted(res, { contentId: req.params.contentId, sectionId: req.params.sectionId }, r.job, r.deduplicated);
};

// ---------------------------------------------------------------- quality
export const qualityCheck = async (req: Request, res: Response) => {
  await gen.mustContent(req.params.contentId, scope(req));
  if (req.body.aiReview) {
    // The AI review costs tokens, so it runs as a tracked background job.
    const r = await createQualityJob(req.params.contentId, { aiReview: true }, actor(req));
    return accepted(res, { contentId: req.params.contentId }, r.job, r.deduplicated);
  }
  res.json(await gen.runQualityCheck(req.params.contentId, { aiReview: false }, actor(req)));
};
export const qualityReport = async (req: Request, res: Response) => res.json(await quality.getQualityReport(req.params.contentId, scope(req)));

// ---------------------------------------------------------------- review workflow
export const approve = async (req: Request, res: Response) => res.json(await gen.approveContent(req.params.contentId, actor(req), req.body, scope(req)));
export const reject = async (req: Request, res: Response) => res.json(await gen.rejectContent(req.params.contentId, actor(req), req.body.notes, scope(req)));
export const requestRevision = async (req: Request, res: Response) => res.json(await gen.requestContentRevision(req.params.contentId, actor(req), req.body.notes, scope(req)));
export const archive = async (req: Request, res: Response) => res.json(await gen.archiveContent(req.params.contentId, actor(req), scope(req)));

// ---------------------------------------------------------------- versions
export const listVersions = async (req: Request, res: Response) => res.json(await gen.listVersions(req.params.contentId, scope(req)));
export const getVersion = async (req: Request, res: Response) => res.json(await gen.getVersion(req.params.contentId, req.params.versionId, scope(req)));
export const compareVersions = async (req: Request, res: Response) => res.json(await gen.compareVersions(req.params.contentId, (req.query as any).from, (req.query as any).to, scope(req)));
export const restoreVersion = async (req: Request, res: Response) => res.json(await gen.restoreVersion(req.params.contentId, req.params.versionId, actor(req), req.body.confirmOverwriteApproved, scope(req)));

// ---------------------------------------------------------------- brand voices
export const createBrandVoice = async (req: Request, res: Response) => res.status(201).json(await brand.createBrandVoice(req.body));
export const listBrandVoices = async (req: Request, res: Response) => res.json(await brand.listBrandVoices((req.query as any).projectId));
export const getBrandVoice = async (req: Request, res: Response) => res.json(await brand.getBrandVoice((req.query as any).projectId as string, req.params.brandVoiceId));
export const updateBrandVoice = async (req: Request, res: Response) => res.json(await brand.updateBrandVoice((req.query as any).projectId as string, req.params.brandVoiceId, req.body));
export const deleteBrandVoice = async (req: Request, res: Response) => res.json(await brand.deleteBrandVoice((req.query as any).projectId as string, req.params.brandVoiceId));

// ---------------------------------------------------------------- refresh
export const analyzeRefresh = async (req: Request, res: Response) => {
  const r = await refresh.createRefresh(req.body, actor(req));
  accepted(res, { refreshId: r.refresh.refreshId, projectId: r.refresh.projectId, refreshUrl: `/api/v1/content/refresh/${r.refresh.refreshId}` }, r.job, r.deduplicated);
};
export const getRefresh = async (req: Request, res: Response) => res.json(await refresh.getRefresh(req.params.refreshId, scope(req)));
