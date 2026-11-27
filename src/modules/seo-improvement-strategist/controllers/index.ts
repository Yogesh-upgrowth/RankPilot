import type { Request, Response } from 'express';
import { config } from '../../../config';
import { auditProviderName } from '../../seo-auditor/ai/aiAssist';
import { researchRuntime } from '../research/provider';
import { createPlan, getPlan, getPlanMarkdown, listPlans, plansForAudit, serializePlan, setStatus } from '../services/planService';
import { ENGINE_VERSION, PROMPT_VERSION } from '../types';

/** Caller identity for the stored plan: the API key is never stored, only that one was used. */
const actor = (req: Request) => (req.header('x-api-key') || req.header('authorization') ? 'api-key' : 'anonymous');

export const create = async (req: Request, res: Response) => {
  const { doc, reused } = await createPlan(req.body, actor(req));
  res.status(reused ? 200 : 201).json({ reused, ...serializePlan(doc), links: { self: `/api/v1/seo-improvement-plans/${doc._id}`, markdown: `/api/v1/seo-improvement-plans/${doc._id}/report?format=markdown` } });
};
export const list = async (req: Request, res: Response) => res.json(await listPlans(req.query as any));
export const get = async (req: Request, res: Response) => res.json(await getPlan(req.params.id!, req.query as any));
export const forAudit = async (req: Request, res: Response) => res.json(await plansForAudit(req.params.auditId!));
export const report = async (req: Request, res: Response) => {
  if ((req.query as any).format === 'markdown') return res.type('text/markdown; charset=utf-8').send(await getPlanMarkdown(req.params.id!));
  return res.json(((await getPlan(req.params.id!)) as any).report);
};
export const patchRecommendation = async (req: Request, res: Response) => res.json(await setStatus(req.params.id!, req.params.recommendationId!, req.body.status, req.body.note, actor(req)));

/** What the optional AI and research stages would use (no secrets). */
export const providers = async (_req: Request, res: Response) => {
  const name = auditProviderName();
  res.json({
    engineVersion: ENGINE_VERSION,
    promptVersion: PROMPT_VERSION,
    ai: { provider: name, synthetic: name === 'mock', note: 'The AI content-gap stage runs only when a request sets options.useAi. Mock output is never used as a recommendation.', maxTokens: config.audit.aiMaxTokens },
    research: { provider: researchRuntime.provider.name, configured: researchRuntime.provider.configured },
  });
};
