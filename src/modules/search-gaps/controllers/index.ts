import type { Request, Response } from 'express';
import * as svc from '../services/searchGapService';

const actor = (req: Request) => (req.header('x-api-key') || req.header('authorization') ? 'api-key' : 'anonymous');

export const start = async (req: Request, res: Response) => res.status(202).json({ id: await svc.startScan(req.body, actor(req)) });
export const get = async (req: Request, res: Response) => res.json(await svc.getScan(req.params.id!));
