import type { Request, Response } from 'express';
import * as svc from '../services/inventoryService';
import * as site from '../services/siteInventoryService';
import type { Bucket } from '../types';

const actor = (req: Request) => (req.header('x-api-key') || req.header('authorization') ? 'api-key' : 'anonymous');

export const start = async (req: Request, res: Response) => res.status(202).json({ id: await svc.startDiscovery(req.body, actor(req)) });
export const get = async (req: Request, res: Response) => res.json(await svc.getInventory(req.params.id!, (req.query.bucket as Bucket | undefined) ?? undefined));

export const siteSummary = async (req: Request, res: Response) => res.json(await site.siteInventory(String(req.query.siteUrl)));
export const sitePages = async (req: Request, res: Response) => res.json(await site.inventoryPages(req.query as never));
export const siteRefresh = async (req: Request, res: Response) => res.status(202).json(await site.requestRefresh(req.body.siteUrl));
