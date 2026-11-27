import type { Request, Response } from 'express';
import { config } from '../../../config';
import { validatorProviderName } from '../providers/semantic';
import { getContract, getJob, getSummary, getValidation, latestForContent, listForContent, listIssues, revalidateContent, runValidation, serValidation } from '../services/validationService';
import { listRules, updateRule } from '../services/rulesService';

/** Caller identity for audit logs: the API key is never logged, only that one was used. */
const actor = (req: Request) => (req.header('x-api-key') || req.header('authorization') ? 'api-key' : 'anonymous');

const respond = async (res: Response, r: Awaited<ReturnType<typeof runValidation>>) => {
  const body = await serValidation(r.validation);
  if (r.job) return res.status(202).json({ ...body, jobId: String(r.job._id), jobStatus: r.job.status, deduplicated: r.deduplicated, statusUrl: `/api/v1/validation/jobs/${r.job._id}` });
  return res.status(r.deduplicated ? 200 : 201).json({ ...body, deduplicated: r.deduplicated });
};

export const run = async (req: Request, res: Response) => {
  const b = req.body;
  return respond(res, await runValidation({ contentId: b.contentId, projectId: b.projectId, version: b.version, versionId: b.versionId, options: b.options, force: b.force, actor: actor(req) }));
};

export const revalidate = async (req: Request, res: Response) => respond(res, await revalidateContent(req.params.contentId, { projectId: req.body.projectId, options: req.body.options, actor: actor(req) }));

export const get = async (req: Request, res: Response) => res.json(await getValidation(req.params.validationId, (req.query as any).projectId));
export const history = async (req: Request, res: Response) => {
  const q = req.query as any;
  res.json(await listForContent(req.params.contentId, { projectId: q.projectId, version: q.version, page: q.page, limit: q.limit }));
};
export const latest = async (req: Request, res: Response) => {
  const q = req.query as any;
  res.json(await latestForContent(req.params.contentId, { projectId: q.projectId, version: q.version }));
};
export const issues = async (req: Request, res: Response) => {
  const q = req.query as any;
  res.json(await listIssues(req.params.validationId, { projectId: q.projectId, severity: q.severity, category: q.category, requiresHumanReview: q.requiresHumanReview, source: q.source, page: q.page, limit: q.limit }));
};
export const summary = async (req: Request, res: Response) => res.json(await getSummary(req.params.validationId, (req.query as any).projectId));
export const contract = async (req: Request, res: Response) => res.json(await getContract(req.params.validationId, (req.query as any).projectId));
export const job = async (req: Request, res: Response) => res.json(await getJob(req.params.jobId, (req.query as any).projectId));

export const rules = async (req: Request, res: Response) => {
  const q = req.query as any;
  res.json(await listRules({ projectId: q.projectId, category: q.category, enabled: q.enabled, page: q.page, limit: q.limit }));
};
export const patchRule = async (req: Request, res: Response) => res.json(await updateRule(req.params.ruleId, req.body, actor(req)));

export const providers = async (_req: Request, res: Response) => {
  const name = validatorProviderName();
  const v = config.validation;
  const model = name === 'openai' ? (v.openaiModel ?? config.content.openai.model) : name === 'anthropic' ? (v.anthropicModel ?? config.content.anthropic.model) : 'mock-1';
  const configured = name === 'mock' || (name === 'openai' ? !!(config.content.openai.apiKey && model) : !!(config.content.anthropic.apiKey && model));
  res.json({
    provider: name,
    model: model ?? null,
    configured,
    synthetic: name === 'mock',
    aiIsOptional: true,
    note: 'AI semantic validation only runs when a request sets options.aiSemantic=true. Rule-based validation never calls an AI provider.',
    limits: { maxTokens: v.aiMaxTokens, maxContentChars: v.aiMaxContentChars, jobTimeoutMs: v.jobTimeoutMs, maxAiRunsPerProjectPerDay: v.maxAiRunsPerProjectPerDay || null, projectTokenLimit: v.projectTokenLimit || null, projectBudgetUsd: v.projectBudgetUsd ?? null },
    pricingConfigured: (v.usdPerMTokInput ?? config.content.usdPerMTokInput) !== undefined && (v.usdPerMTokOutput ?? config.content.usdPerMTokOutput) !== undefined,
  });
};
