import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { config } from '../../../config';
import { AppError } from '../../../shared/errors';

export const SESSION_COOKIE = 'rp_session';
export const STATE_COOKIE = 'rp_oauth_state';
const SESSION_DAYS = 7;

const secret = () => {
  if (!config.github.sessionSecret) throw new AppError(503, 'GITHUB_NOT_CONFIGURED', 'SESSION_SECRET is not set.');
  return config.github.sessionSecret;
};
const mac = (data: string) => crypto.createHmac('sha256', secret()).update(data).digest('base64url');

/** `payload.signature`: tamper-proof, readable by the server only because it holds SESSION_SECRET. */
export function signValue(payload: object): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${mac(body)}`;
}

export function verifyValue<T = Record<string, unknown>>(value: string | undefined): T | null {
  if (!value) return null;
  const [body, sig] = value.split('.');
  if (!body || !sig) return null;
  const expected = Buffer.from(mac(body));
  const got = Buffer.from(sig);
  if (expected.length !== got.length || !crypto.timingSafeEqual(expected, got)) return null;
  try {
    const p = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as T & { exp?: number };
    return typeof p.exp === 'number' && p.exp < Date.now() ? null : p;
  } catch {
    return null;
  }
}

export function readCookie(req: Request, name: string): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return undefined;
}

export function setCookie(res: Response, name: string, value: string, maxAgeSeconds: number) {
  const secure = config.github.publicBaseUrl.startsWith('https://');
  res.append('Set-Cookie', `${name}=${encodeURIComponent(value)}; Max-Age=${maxAgeSeconds}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`);
}
export const clearCookie = (res: Response, name: string) => setCookie(res, name, '', 0);

export function startSession(res: Response, userId: string) {
  setCookie(res, SESSION_COOKIE, signValue({ uid: userId, exp: Date.now() + SESSION_DAYS * 86_400_000 }), SESSION_DAYS * 86_400);
}
export const sessionUserId = (req: Request): string | null => verifyValue<{ uid?: string }>(readCookie(req, SESSION_COOKIE))?.uid ?? null;
