import type { Request, Response } from 'express';
import * as svc from '../services/researchService';
import * as kv from '../services/keywordVolumes';
import { freeKeywordStatus, keywordIdeas, keywordLookup } from '../providers/freeKeywords';

export const startResearch = async (req: Request, res: Response) => {
  const { research, job, deduplicated } = await svc.startResearch(req.body);
  res.status(202).json({
    researchId: String(research._id),
    jobId: String(job._id),
    projectId: String(research.projectId),
    status: job.status,
    deduplicated,
    statusUrl: `/api/v1/research/jobs/${job._id}`,
    reportUrl: `/api/v1/research/${research._id}`,
  });
};

export const jobStatus = async (req: Request, res: Response) => res.json(await svc.getJob(req.params.jobId));
export const report = async (req: Request, res: Response) => res.json(await svc.getReport(req.params.researchId));
export const output = async (req: Request, res: Response) => res.json(await svc.buildOutput(req.params.researchId, (req.query as any).maxKeywords));

export const keywords = async (req: Request, res: Response) => res.json(await svc.listKeywords(req.params.researchId, req.query));
export const keywordDetail = async (req: Request, res: Response) => res.json(await svc.getKeyword(req.params.researchId, req.params.keywordId));
export const clusters = async (req: Request, res: Response) => res.json(await svc.listClusters(req.params.researchId, req.query));
export const competitors = async (req: Request, res: Response) => res.json(await svc.listCompetitors(req.params.researchId, req.query));
export const contentGaps = async (req: Request, res: Response) => res.json(await svc.listOpportunities(req.params.researchId, req.query, true));
export const opportunities = async (req: Request, res: Response) => res.json(await svc.listOpportunities(req.params.researchId, req.query, false));
export const pageMapping = async (req: Request, res: Response) => res.json(await svc.listPageMapping(req.params.researchId, req.query));

const refreshResponse = (res: Response, r: { job: any; deduplicated: boolean }) =>
  res.status(202).json({ jobId: String(r.job._id), researchId: String(r.job.researchId), type: r.job.type, status: r.job.status, deduplicated: r.deduplicated, statusUrl: `/api/v1/research/jobs/${r.job._id}` });

export const refreshKeywords = async (req: Request, res: Response) => refreshResponse(res, await svc.refreshKeywords(req.params.researchId));
export const refreshCompetitors = async (req: Request, res: Response) => refreshResponse(res, await svc.refreshCompetitors(req.params.researchId));

export const providers = async (_req: Request, res: Response) => res.json(svc.providerStatus());

export const volumeImport = async (req: Request, res: Response) => res.json(await kv.importKeywordExport(req.body));
export const volumeLookup = async (req: Request, res: Response) => res.json(await keywordLookup(req.body));
export const ideas = async (req: Request, res: Response) => res.json(await keywordIdeas(req.body));
export const volumeStatus = async (_req: Request, res: Response) => {
  const [chain, stored, ratio] = await Promise.all([freeKeywordStatus(), kv.keywordStoreSummary(), kv.bingRatio({ country: 'IN', language: 'en' })]);
  res.json({ ...chain, stored, bingRatio: ratio });
};
