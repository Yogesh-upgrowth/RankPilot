import type { Request, Response } from 'express';
import * as svc from '../services/autopilotService';

const actor = (req: Request) => (req.header('x-api-key') || req.header('authorization') ? 'api-key' : 'anonymous');

export const start = async (req: Request, res: Response) => res.status(202).json({ id: await svc.startAutopilot(req.body, actor(req)) });
export const get = async (req: Request, res: Response) => res.json(await svc.getRun(req.params.id!));
export const resume = async (req: Request, res: Response) => res.status(202).json({ id: await svc.resumeAutopilot(req.params.id!) });
