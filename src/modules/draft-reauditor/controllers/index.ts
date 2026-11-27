import type { Request, Response } from 'express';
import { createReaudit, getReaudit, getReauditMarkdown, listReaudits, serializeReaudit } from '../services/reauditService';

const actor = (req: Request) => (req.header('x-api-key') || req.header('authorization') ? 'api-key' : 'anonymous');

export const create = async (req: Request, res: Response) => {
  const doc = await createReaudit(req.body, actor(req));
  res.status(201).json({ ...serializeReaudit(doc), links: { self: `/api/v1/draft-audits/${doc._id}`, markdown: `/api/v1/draft-audits/${doc._id}/report?format=markdown` } });
};
export const list = async (req: Request, res: Response) => res.json(await listReaudits(req.query as any));
export const get = async (req: Request, res: Response) => res.json(serializeReaudit(await getReaudit(req.params.id!)));
export const report = async (req: Request, res: Response) => {
  if ((req.query as any).format === 'markdown') return res.type('text/markdown; charset=utf-8').send(await getReauditMarkdown(req.params.id!));
  return res.json((await getReaudit(req.params.id!)).report);
};
