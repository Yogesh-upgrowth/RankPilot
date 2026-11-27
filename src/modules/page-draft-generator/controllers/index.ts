import type { Request, Response } from 'express';
import { config } from '../../../config';
import { auditProviderName } from '../../seo-auditor/ai/aiAssist';
import { createDraft, getDraft, getDraftMarkdown, listDrafts, serializeDraft, setChangeStatus } from '../services/draftService';
import { ENGINE_VERSION, PROMPT_VERSION } from '../types';

const actor = (req: Request) => (req.header('x-api-key') || req.header('authorization') ? 'api-key' : 'anonymous');

export const create = async (req: Request, res: Response) => {
  const doc = await createDraft(req.body, actor(req));
  res.status(201).json({ ...serializeDraft(doc), links: { self: `/api/v1/page-drafts/${doc._id}`, markdown: `/api/v1/page-drafts/${doc._id}/report?format=markdown` } });
};
export const list = async (req: Request, res: Response) => res.json(await listDrafts(req.query as any));
export const get = async (req: Request, res: Response) => res.json(await getDraft(req.params.id!));
export const report = async (req: Request, res: Response) => {
  if ((req.query as any).format === 'markdown') return res.type('text/markdown; charset=utf-8').send(await getDraftMarkdown(req.params.id!));
  return res.json(((await getDraft(req.params.id!)) as any).report);
};
export const patchChange = async (req: Request, res: Response) => res.json(await setChangeStatus(req.params.id!, req.params.changeId!, req.body.status, req.body.note, req.body.confirmFacts === true));

/** Which model would write the AI drafts (no secrets). */
export const providers = async (_req: Request, res: Response) => {
  const name = auditProviderName();
  const model = name === 'groq' ? config.content.groq.model : name === 'openai' ? config.content.openai.model : name === 'anthropic' ? config.content.anthropic.model : 'mock-1';
  res.json({ engineVersion: ENGINE_VERSION, promptVersion: PROMPT_VERSION, ai: { provider: name, model: model ?? null, synthetic: name === 'mock', note: 'The AI stage runs only when a request sets useAi. Mock output is never used as a draft.' } });
};
