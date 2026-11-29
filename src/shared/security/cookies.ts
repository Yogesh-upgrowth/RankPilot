import crypto from 'node:crypto';
import type { Request, Response } from 'express';
import { config } from '../../config';
import { AppError } from '../errors';

/** Signed values (`payload.signature`, HMAC-SHA256 with SESSION_SECRET) and the cookies that carry them. */

export const sessionSecretConfigured = () => Boolean(config.github.sessionSecret);

const secret = () => {
  if (!config.github.sessionSecret) throw new AppError(503, 'SESSION_NOT_CONFIGURED', 'SESSION_SECRET is not set.');
  return config.github.sessionSecret;
};
const mac = (data: string) => crypto.createHmac('sha256', secret()).update(data).digest('base64url');

/** Tamper-proof, readable by the server only because it holds SESSION_SECRET. */
export function signValue(payload: object): string {
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${body}.${mac(body)}`;
}

/** The payload when the signature is valid and `exp` (if any) has not passed; otherwise null. */
export function verifyValue<T = Record<string, unknown>>(value: string | undefined): T | null {
  if (!value || !sessionSecretConfigured()) return null;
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

/** HttpOnly, SameSite=Lax (never sent on cross-site requests other than top-level navigations), Secure over https. */
export function setCookie(res: Response, name: string, value: string, maxAgeSeconds: number) {
  const secure = config.github.publicBaseUrl.startsWith('https://');
  res.append('Set-Cookie', `${name}=${encodeURIComponent(value)}; Max-Age=${maxAgeSeconds}; Path=/; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`);
}
export const clearCookie = (res: Response, name: string) => setCookie(res, name, '', 0);
