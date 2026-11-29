import type { Request, Response } from 'express';
import { z } from 'zod';
import { config } from '../../../config';
import { AppError } from '../../../shared/errors';
import { runInBackground, workDeadline } from '../../../shared/runtime/background';
import { hasCronSecret } from '../../../shared/runtime/continuation';
import { accessMode, authenticate } from '../../../shared/security/access';
import { continueAutopilot } from '../../autopilot/services/autopilotService';
import { githubConfigured } from '../../github/services/githubApi';
import { advanceCycle } from '../../seo-loop/services/loopService';
import { buildStatus } from '../services/status';
import { runTick } from '../services/tick';

/** Public: whether this browser (or key) may use RankPilot, and how to sign in. Exposes nothing private. */
export const me = async (req: Request, res: Response) => {
  const a = authenticate(req);
  res.json({ authenticated: a.ok, via: a.via, login: a.login, reason: a.reason ?? null, mode: accessMode(), signInUrl: githubConfigured() ? '/api/v1/github/login' : null, apiKeysEnabled: config.auth.apiKeys.length > 0 });
};

export const status = async (req: Request, res: Response) => res.json(await buildStatus(req));

/**
 * Vercel Cron sends "Authorization: Bearer <CRON_SECRET>". A signed-in admin (or API key) may also run a tick by hand.
 * A deployed server without CRON_SECRET refuses unauthenticated ticks rather than running them for anyone.
 */
export const tick = async (req: Request, res: Response) => {
  if (!hasCronSecret(req) && !authenticate(req).ok) throw new AppError(config.auth.cronSecret ? 401 : 503, config.auth.cronSecret ? 'UNAUTHORIZED' : 'CRON_NOT_CONFIGURED', config.auth.cronSecret ? 'A cron request must carry the CRON_SECRET.' : 'Set CRON_SECRET so scheduled runs can authenticate.');
  res.json(await runTick(hasCronSecret(req) ? 'cron' : 'manual'));
};

const continueBody = z.object({ kind: z.enum(['autopilot', 'cycle']), id: z.string().regex(/^[a-f\d]{24}$/i) });

/** A job handing off to a fresh invocation (src/shared/runtime/continuation.ts). Answers at once; the work runs after. */
export const continueJob = async (req: Request, res: Response) => {
  if (!hasCronSecret(req)) throw new AppError(401, 'UNAUTHORIZED', 'Continuations must carry the CRON_SECRET.');
  const b = continueBody.parse(req.body);
  void runInBackground(`continue-${b.kind}`, async () => {
    if (b.kind === 'autopilot') await continueAutopilot(b.id);
    else await advanceCycle(b.id, workDeadline(), { force: true });
  });
  res.status(202).json({ accepted: true });
};
