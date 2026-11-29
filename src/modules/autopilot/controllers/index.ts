import type { Request, Response } from 'express';
import { actorOf } from '../../../shared/security/access';
import * as svc from '../services/autopilotService';

export const start = async (req: Request, res: Response) => res.status(202).json({ id: await svc.startAutopilot(req.body, actorOf(req)) });
export const get = async (req: Request, res: Response) => res.json(await svc.getRun(req.params.id!));
export const resume = async (req: Request, res: Response) => res.status(202).json({ id: await svc.resumeAutopilot(req.params.id!) });
