import type { Request, Response } from 'express';
import * as svc from '../services/inventoryService';
import type { Bucket } from '../types';

const actor = (req: Request) => (req.header('x-api-key') || req.header('authorization') ? 'api-key' : 'anonymous');

export const start = async (req: Request, res: Response) => res.status(202).json({ id: await svc.startDiscovery(req.body, actor(req)) });
export const get = async (req: Request, res: Response) => res.json(await svc.getInventory(req.params.id!, (req.query.bucket as Bucket | undefined) ?? undefined));
