import type { Request, Response } from 'express';
import { createImpact, getImpact, impactReport, listImpacts, measureImpact, serializeImpact } from '../services/impactService';

export const create = async (req: Request, res: Response) => {
  const d = await createImpact(req.body);
  res.status(201).json({ ...serializeImpact(d), links: { self: `/api/v1/impact/${d._id}`, measure: `/api/v1/impact/${d._id}/measure`, markdown: `/api/v1/impact/${d._id}/report?format=markdown` } });
};
export const measure = async (req: Request, res: Response) => res.json(serializeImpact(await measureImpact(req.params.id!)));
export const get = async (req: Request, res: Response) => res.json(serializeImpact(await getImpact(req.params.id!)));
export const list = async (req: Request, res: Response) => res.json(await listImpacts(req.query as any));
export const report = async (req: Request, res: Response) => {
  const f = (req.query as any).format as 'json' | 'markdown';
  const out = await impactReport(req.params.id!, f);
  if (f === 'markdown') return res.type('text/markdown; charset=utf-8').send(out);
  return res.json(out);
};
