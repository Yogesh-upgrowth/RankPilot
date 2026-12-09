import type { Request, Response } from 'express';
import { z } from 'zod';
import { config } from '../../../config';
import { AppError } from '../../../shared/errors';
import { runInBackground, workDeadline } from '../../../shared/runtime/background';
import { hasCronSecret } from '../../../shared/runtime/continuation';
import { accessMode, authenticate } from '../../../shared/security/access';
import { heartbeatPolicy, isGithubHeartbeat } from '../../../shared/security/githubOidc';
import { continueAutopilot } from '../../autopilot/services/autopilotService';
import { continueBenchmark } from '../../competitor-benchmark/services/benchmarkService';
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
 * Who may run the tick: Vercel Cron ("Authorization: Bearer <CRON_SECRET>"), the GitHub Actions heartbeat of this
 * deployment's own repository (a GitHub OIDC token, see src/shared/security/githubOidc.ts: no stored secret), or a
 * signed-in admin / API key by hand. Anyone else is refused.
 */
export const tick = async (req: Request, res: Response) => {
  const viaCron = hasCronSecret(req);
  const viaHeartbeat = !viaCron && (await isGithubHeartbeat(req));
  if (!viaCron && !viaHeartbeat && !authenticate(req).ok) {
    const configured = Boolean(config.auth.cronSecret || heartbeatPolicy());
    throw new AppError(configured ? 401 : 503, configured ? 'UNAUTHORIZED' : 'CRON_NOT_CONFIGURED', configured ? 'A scheduled tick must carry the CRON_SECRET or a heartbeat token from this repository.' : 'Set CRON_SECRET so scheduled runs can authenticate.');
  }
  res.json(await runTick(viaCron ? 'cron' : viaHeartbeat ? 'heartbeat' : 'manual'));
};

const continueBody = z.object({ kind: z.enum(['autopilot', 'cycle', 'benchmark']), id: z.string().regex(/^[a-f\d]{24}$/i) });

/** A job handing off to a fresh invocation (src/shared/runtime/continuation.ts). Answers at once; the work runs after. */
export const continueJob = async (req: Request, res: Response) => {
  if (!hasCronSecret(req)) throw new AppError(401, 'UNAUTHORIZED', 'Continuations must carry the CRON_SECRET.');
  const b = continueBody.parse(req.body);
  void runInBackground(`continue-${b.kind}`, async () => {
    if (b.kind === 'autopilot') await continueAutopilot(b.id);
    else if (b.kind === 'benchmark') await continueBenchmark(b.id);
    else await advanceCycle(b.id, workDeadline(), { force: true });
  });
  res.status(202).json({ accepted: true });
};
