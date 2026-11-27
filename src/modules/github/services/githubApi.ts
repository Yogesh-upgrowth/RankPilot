import crypto from 'node:crypto';
import { config } from '../../../config';
import { AppError } from '../../../shared/errors';

const b64url = (b: Buffer | string) => Buffer.from(b).toString('base64url');

export function githubConfigured(): boolean {
  const g = config.github;
  return !!(g.appId && g.slug && g.clientId && g.clientSecret && g.privateKey && g.sessionSecret);
}

export function requireGithub() {
  if (!githubConfigured()) throw new AppError(503, 'GITHUB_NOT_CONFIGURED', 'GitHub is not set up on this server. Set GITHUB_APP_ID, GITHUB_APP_SLUG, GITHUB_APP_CLIENT_ID, GITHUB_APP_CLIENT_SECRET, GITHUB_APP_PRIVATE_KEY and SESSION_SECRET.');
  return config.github;
}

/** A short-lived (9 minute) JWT that proves we are the GitHub App. Signed with the app's private key. */
export function appJwt(now = Math.floor(Date.now() / 1000)): string {
  const g = requireGithub();
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify({ iat: now - 30, exp: now + 540, iss: g.appId }));
  const sig = crypto.createSign('RSA-SHA256').update(`${head}.${body}`).sign(g.privateKey!);
  return `${head}.${body}.${b64url(sig)}`;
}

export async function ghRequest<T = any>(token: string, method: string, path: string, body?: unknown, scheme: 'Bearer' | 'token' = 'Bearer'): Promise<T> {
  const url = path.startsWith('http') ? path : `${config.github.apiBaseUrl}${path}`;
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: { Authorization: `${scheme} ${token}`, Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28', 'User-Agent': 'RankPilot', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(25_000),
    });
  } catch {
    throw new AppError(502, 'GITHUB_UNREACHABLE', 'GitHub did not answer in time. Try again in a moment.');
  }
  if (res.status === 204) return undefined as T;
  const text = await res.text();
  let json: any = null;
  try { json = text ? JSON.parse(text) : null; } catch { /* not JSON */ }
  if (!res.ok) {
    const why = json?.message ? String(json.message).slice(0, 200) : `HTTP ${res.status}`;
    if (res.status === 401) throw new AppError(401, 'GITHUB_AUTH', `GitHub rejected the credentials (${why}). Sign in with GitHub again.`);
    if (res.status === 403 || res.status === 404) throw new AppError(res.status, 'GITHUB_FORBIDDEN', `GitHub says no access (${why}). Check that the app is installed on this repository with the right permissions.`);
    if (res.status === 422) throw new AppError(422, 'GITHUB_REJECTED', `GitHub rejected the request (${why}).`);
    throw new AppError(502, 'GITHUB_ERROR', `GitHub error (${why}).`);
  }
  return json as T;
}

const tokens = new Map<number, { token: string; expiresAt: number }>();
export const clearInstallationTokens = () => tokens.clear();

/** A token for one installation (the repos the user chose), cached until a minute before it expires. */
export async function installationToken(installationId: number): Promise<string> {
  const hit = tokens.get(installationId);
  if (hit && hit.expiresAt - Date.now() > 60_000) return hit.token;
  requireGithub();
  const r = await ghRequest<{ token: string; expires_at: string }>(appJwt(), 'POST', `/app/installations/${installationId}/access_tokens`);
  tokens.set(installationId, { token: r.token, expiresAt: Date.parse(r.expires_at) });
  return r.token;
}
