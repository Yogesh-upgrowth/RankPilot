import type { Request, Response } from 'express';
import { AppError } from '../../../shared/errors';
import * as svc from '../services/gscService';

const actor = (req: Request) => (req.header('x-api-key') || req.header('authorization') ? 'api-key' : 'anonymous');

export const status = async (_req: Request, res: Response) => res.json(await svc.getStatus());
export const connect = async (_req: Request, res: Response) => res.json(await svc.startConnect());
export const disconnect = async (_req: Request, res: Response) => res.json(await svc.disconnect());
export const properties = async (_req: Request, res: Response) => res.json(await svc.listProperties());
export const sync = async (req: Request, res: Response) => res.status(201).json(await svc.sync(req.body));
export const snapshot = async (req: Request, res: Response) => res.json(svc.serializeSnapshot(await svc.getSnapshot(req.params.id!), true));
export const opportunities = async (req: Request, res: Response) => res.json(await svc.opportunities(req.query as any));
export const improve = async (req: Request, res: Response) => res.status(202).json(await svc.improve(req.body.snapshotId, req.body.top, req.body.minImpressions, actor(req)));

/** Google redirects the browser here; the user is sent back to the analyze page with the outcome (a short code, never a token). */
export const callback = async (req: Request, res: Response) => {
  const back = (q: string) => res.redirect(`/analyze/?${q}`);
  if (typeof req.query.error === 'string') return back('gsc=denied');
  try {
    await svc.completeConnect(req.query.state as string | undefined, req.query.code as string | undefined);
    return back('gsc=connected');
  } catch (e) {
    return back(`gsc=error&reason=${encodeURIComponent(e instanceof AppError ? e.code : 'UNKNOWN')}`);
  }
};
