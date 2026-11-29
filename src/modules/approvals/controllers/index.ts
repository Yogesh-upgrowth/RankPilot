import type { Request, Response } from 'express';
import { actorOf } from '../../../shared/security/access';
import * as svc from '../services/approvalService';
import type { DecideApprovalBody, ListApprovalsQuery } from '../types';

export const list = async (req: Request, res: Response) => res.json(await svc.listApprovals(req.query as unknown as ListApprovalsQuery));
export const get = async (req: Request, res: Response) => res.json(await svc.getApproval(req.params.id!));
export const decide = async (req: Request, res: Response) => res.json(await svc.decideApproval(req.params.id!, req.body as DecideApprovalBody, actorOf(req)));
