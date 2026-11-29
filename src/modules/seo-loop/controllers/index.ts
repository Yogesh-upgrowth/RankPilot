import type { Request, Response } from 'express';
import { workDeadline } from '../../../shared/runtime/background';
import { actorOf } from '../../../shared/security/access';
import * as svc from '../services/loopService';

export const list = async (_req: Request, res: Response) => res.json(await svc.listLoops());
export const upsert = async (req: Request, res: Response) => res.json(await svc.upsertLoop(req.body, actorOf(req)));
export const runNow = async (req: Request, res: Response) => res.status(202).json(await svc.runLoopNow(req.params.id!, actorOf(req)));
export const cycle = async (req: Request, res: Response) => res.json(await svc.getCycle(req.params.cycleId!));
export const cancel = async (req: Request, res: Response) => res.json(await svc.cancelCycle(req.params.cycleId!, actorOf(req)));
/** Looks at a cycle now instead of at its next scheduled check (e.g. right after merging its pull request by hand). */
export const advance = async (req: Request, res: Response) => {
  const outcome = await svc.advanceCycle(req.params.cycleId!, workDeadline(), { force: true });
  res.json({ outcome, cycle: await svc.getCycle(req.params.cycleId!) });
};
