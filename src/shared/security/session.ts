import type { Request, Response } from 'express';
import { readCookie, setCookie, signValue, verifyValue } from './cookies';

/** The signed-in user (GitHub identity) as a stateless signed cookie: works on any number of server instances. */

export const SESSION_COOKIE = 'rp_session';
export const STATE_COOKIE = 'rp_oauth_state';
const SESSION_DAYS = 7;

export interface SessionPayload {
  uid: string;
  /** GitHub login, checked against ADMIN_GITHUB_LOGINS on every request */
  login: string;
  exp: number;
}

export function startSession(res: Response, userId: string, login: string) {
  setCookie(res, SESSION_COOKIE, signValue({ uid: userId, login, exp: Date.now() + SESSION_DAYS * 86_400_000 } satisfies SessionPayload), SESSION_DAYS * 86_400);
}

/** The signed session, or null (missing, tampered, expired, or issued before logins were recorded in it). */
export function readSession(req: Request): SessionPayload | null {
  const s = verifyValue<Partial<SessionPayload>>(readCookie(req, SESSION_COOKIE));
  return s?.uid && typeof s.login === 'string' ? (s as SessionPayload) : null;
}

export const sessionUserId = (req: Request): string | null => readSession(req)?.uid ?? null;
