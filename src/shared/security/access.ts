import crypto from 'node:crypto';
import type { NextFunction, Request, RequestHandler, Response } from 'express';
import { config } from '../../config';
import { AppError } from '../errors';
import { sessionSecretConfigured } from './cookies';
import { readSession } from './session';

/**
 * Access control for every /api/v1 route.
 *
 * A request is allowed when it carries a valid API key (scripts, machines) or the signed session of a GitHub login listed
 * in ADMIN_GITHUB_LOGINS (people using the UI). When neither is configured the API is open only on a developer machine:
 * a deployed server (Vercel or NODE_ENV=production) refuses everything instead (fail closed).
 * Cookie-authenticated writes must come from this site itself (Sec-Fetch-Site / Origin), so another website cannot
 * make a signed-in browser act on RankPilot.
 */

export type AccessVia = 'api-key' | 'session' | 'open';
export interface AccessContext {
  ok: boolean;
  via: AccessVia | null;
  login: string | null;
  reason?: 'not_configured' | 'unauthenticated' | 'not_allowed';
}

declare module 'express-serve-static-core' {
  interface Request {
    access?: AccessContext;
  }
}

export type AccessMode = 'locked' | 'open' | 'unconfigured';

export function accessMode(): AccessMode {
  const a = config.auth;
  if (a.apiKeys.length || a.adminLogins.length) return 'locked';
  return config.deployed ? 'unconfigured' : 'open';
}

const digest = (s: string) => crypto.createHash('sha256').update(s).digest();
const safeEqual = (a: string, b: string) => crypto.timingSafeEqual(digest(a), digest(b));

export const isAdminLogin = (login: string | null | undefined) => Boolean(login) && config.auth.adminLogins.includes(login!.toLowerCase());

function presentedKey(req: Request): string {
  return req.header('x-api-key') ?? req.header('authorization')?.replace(/^Bearer\s+/i, '') ?? '';
}

export function authenticate(req: Request): AccessContext {
  const key = presentedKey(req);
  if (key && config.auth.apiKeys.some((k) => safeEqual(k, key))) return { ok: true, via: 'api-key', login: null };
  const session = sessionSecretConfigured() ? readSession(req) : null;
  if (session && isAdminLogin(session.login)) return { ok: true, via: 'session', login: session.login };
  const mode = accessMode();
  if (mode === 'open') return { ok: true, via: 'open', login: session?.login ?? null };
  return { ok: false, via: null, login: session?.login ?? null, reason: mode === 'unconfigured' ? 'not_configured' : session ? 'not_allowed' : 'unauthenticated' };
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** A state-changing request a browser sent on behalf of another website. */
export function isCrossSiteWrite(req: Request): boolean {
  if (SAFE_METHODS.has(req.method)) return false;
  const site = req.header('sec-fetch-site');
  if (site) return site !== 'same-origin' && site !== 'none';
  const origin = req.header('origin');
  if (!origin) return false;
  try {
    return new URL(origin).host !== req.get('host');
  } catch {
    return true;
  }
}

/** Per-request guard (also used by each router, so a router mounted on its own in tests is protected too). */
export function requireAccess(req: Request, _res: Response, next: NextFunction) {
  const a = (req.access ??= authenticate(req));
  if (a.ok) {
    if (a.via === 'session' && isCrossSiteWrite(req)) return next(new AppError(403, 'CROSS_SITE_REQUEST', 'This request came from another website and was refused.'));
    return next();
  }
  if (a.reason === 'not_configured') return next(new AppError(503, 'ACCESS_NOT_CONFIGURED', 'This server has no access control configured, so it refuses every request. Set API_KEYS and/or ADMIN_GITHUB_LOGINS.'));
  if (a.reason === 'not_allowed') return next(new AppError(403, 'NOT_ALLOWED', `The GitHub account "${a.login}" is not allowed to use this RankPilot.`));
  return next(new AppError(401, 'UNAUTHORIZED', 'Sign in with GitHub, or send a valid API key (x-api-key header or Bearer token).'));
}

export interface PublicRoute {
  method: string;
  path: RegExp;
}

/**
 * Global gate for /api/v1. Only the listed routes skip it; each of them authenticates in its own way (OAuth state,
 * CRON_SECRET) or exposes nothing private. Everything else, including routers added later, is protected by default.
 */
export function accessGate(publicRoutes: PublicRoute[]): RequestHandler {
  return (req, res, next) => {
    const isPublic = publicRoutes.some((r) => (r.method === '*' || r.method === req.method) && r.path.test(req.path));
    if (isPublic) return next();
    return requireAccess(req, res, next);
  };
}

/** Who did something, for the records each module keeps (never a secret). */
export function actorOf(req: Request): string {
  const a = req.access;
  if (a?.via === 'session' && a.login) return `github:${a.login}`;
  return a?.via ?? 'anonymous';
}
