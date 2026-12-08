import type { Request, Response } from 'express';
import { BacklinkLink } from '../models';
import { getTargets, linkGap, setTargets, summary, toDomain } from '../services/core';
import { backlinkStatus } from '../services/jobs';
import { importCommonCrawl, importCsv, syncBing, verifyLinks } from '../services/sources';

export const status = async (_req: Request, res: Response) => res.json(await backlinkStatus());
export const getSettings = async (_req: Request, res: Response) => res.json(await getTargets());
export const putSettings = async (req: Request, res: Response) => res.json(await setTargets(req.body));
export const bing = async (req: Request, res: Response) => res.json(await syncBing(req.body.siteUrl, req.body));
export const csv = async (req: Request, res: Response) => res.json(await importCsv(req.body));
export const commoncrawl = async (req: Request, res: Response) => res.json(await importCommonCrawl(req.body));
export const verify = async (req: Request, res: Response) => res.json(await verifyLinks(req.body));
export const getSummary = async (req: Request, res: Response) => res.json(await summary(String(req.query.domain)));
export const gap = async (req: Request, res: Response) => res.json(await linkGap(req.query as never));
export const links = async (req: Request, res: Response) => {
  const q = req.query as unknown as { target: string; status?: string; limit?: number };
  const rows = await BacklinkLink.find({ target: toDomain(q.target), ...(q.status ? { status: q.status } : {}) })
    .sort({ status: 1, lastSeen: -1 })
    .limit(q.limit ?? 100)
    .lean();
  res.json({ target: toDomain(q.target), links: rows });
};
