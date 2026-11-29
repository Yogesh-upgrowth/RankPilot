import type { Request, Response } from 'express';
import { actorOf } from '../../../shared/security/access';
import * as svc from '../services/opportunityService';
import type { ListQuery, PublishBody } from '../types';

export const list = async (req: Request, res: Response) => res.json(await svc.listOpportunities(req.query as unknown as ListQuery));
export const refresh = async (req: Request, res: Response) => res.status(202).json(await svc.requestRefresh(req.body.siteUrl));
export const decide = async (req: Request, res: Response) => res.json(await svc.decideOpportunity(req.params.id!, req.body.decision, req.body.note, actorOf(req)));
export const publish = async (req: Request, res: Response) => res.json(await svc.publishNewPages(req.body as PublishBody, actorOf(req)));
export const brief = async (req: Request, res: Response) => {
  res.type('text/markdown; charset=utf-8').send(await svc.briefFor(req.params.id!));
};
