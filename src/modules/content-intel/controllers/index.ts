import type { Request, Response } from 'express';
import * as svc from '../services/qualityService';

export const site = async (req: Request, res: Response) => res.json(await svc.siteQuality(String(req.query.host), Number(req.query.limit ?? 100)));
export const scoreSite = async (req: Request, res: Response) => res.json(await svc.scoreSiteAudit(req.params.id!));
export const scoreOne = async (req: Request, res: Response) => res.json(await svc.scoreAudit(req.params.id!));
