import type { Request, Response } from 'express';
import { createHandoff, decide, getHandoff, getHandoffReport, listHandoffs, serializeHandoff } from '../services/handoffService';

const actor = (req: Request) => (req.header('x-api-key') || req.header('authorization') ? 'api-key' : 'anonymous');

export const create = async (req: Request, res: Response) => {
  const doc = await createHandoff(req.body, actor(req));
  res.status(201).json({ ...serializeHandoff(doc), links: { self: `/api/v1/handoff/${doc._id}`, html: `/api/v1/handoff/${doc._id}/report?format=html`, markdown: `/api/v1/handoff/${doc._id}/report?format=markdown` } });
};
export const list = async (req: Request, res: Response) => res.json(await listHandoffs(req.query as any));
export const get = async (req: Request, res: Response) => res.json(serializeHandoff(await getHandoff(req.params.id!)));
export const report = async (req: Request, res: Response) => {
  const f = (req.query as any).format as string;
  if (f === 'markdown') return res.type('text/markdown; charset=utf-8').send(await getHandoffReport(req.params.id!, 'markdown'));
  if (f === 'html') return res.type('text/html; charset=utf-8').send(await getHandoffReport(req.params.id!, 'html'));
  return res.json((await getHandoff(req.params.id!)).report);
};
export const decideChange = async (req: Request, res: Response) => res.json(await decide(req.params.id!, req.params.changeId!, req.body));
