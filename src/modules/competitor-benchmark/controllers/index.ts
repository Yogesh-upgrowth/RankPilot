import type { Request, Response } from 'express';
import { config } from '../../../config';
import { getBenchmark, serializeBenchmark, startBenchmark } from '../services/benchmarkService';
import { suggestKeyword } from '../services/keywordService';
import { competitorSerpStatus } from '../services/serpSource';

/** Caller identity for the stored run: the API key is never stored, only that one was used. */
const actor = (req: Request) => (req.header('x-api-key') || req.header('authorization') ? 'api-key' : 'anonymous');
const links = (id: string) => ({ self: `/api/v1/competitor-benchmarks/${id}` });

export const create = async (req: Request, res: Response) => {
  const { doc, reused } = await startBenchmark(req.body, actor(req));
  const s = serializeBenchmark(doc);
  res.status(reused ? 200 : 202).json({ reused, ...s, links: links(s.id) });
};

export const get = async (req: Request, res: Response) => res.json(await getBenchmark(req.params.id!));

export const keywordSuggestion = async (req: Request, res: Response) => res.json(await suggestKeyword(req.body.url, req.body.gscSnapshotId));

/** What the competitor step can use, for the form (no secrets). */
export const providers = async (_req: Request, res: Response) => {
  const c = config.competitors;
  res.json({
    serp: competitorSerpStatus(),
    defaults: { market: c.market, topN: c.topN, maxUserUrls: c.maxUserUrls, maxPages: c.maxPages },
    firecrawl: c.useFirecrawl && config.extraction.enableFirecrawl && !!config.firecrawl.apiKey,
  });
};
