import crypto from 'node:crypto';
import type { Request } from 'express';
import { config } from '../../config';
import { logger } from '../logger';

/**
 * The heartbeat proves who it is without any stored secret: a GitHub Actions run asks GitHub for a short-lived OpenID
 * Connect token (`permissions: id-token: write`), and RankPilot verifies it against GitHub's published keys. A token
 * is accepted only when every claim holds:
 *   - signed by GitHub Actions (RS256, a key from https://token.actions.githubusercontent.com/.well-known/jwks),
 *     issued for the audience RankPilot expects, and not expired;
 *   - from this deployment's own repository (by its numeric id when known, which survives renames and cannot be
 *     claimed by a look-alike repository), on its production branch;
 *   - from the heartbeat workflow itself (.github/workflows/heartbeat.yml), started by its schedule or by hand.
 * On Vercel the repository and branch come from Vercel's own system variables (VERCEL_GIT_REPO_ID, ...), so nothing
 * has to be configured. Elsewhere, set TICK_OIDC_REPOSITORY (owner/name).
 *
 * The token only lets its holder run the housekeeping tick, which is idempotent and returns counts; it opens no data.
 * The same check, for another workflow of the repository, lets the monthly backlinks job read the backlink targets and
 * send its Common Crawl results (BACKLINKS_WORKFLOW, and nothing else).
 */

const ISSUER = 'https://token.actions.githubusercontent.com';
const JWKS_URL = `${ISSUER}/.well-known/jwks`;
const SKEW_S = 60;
export const HEARTBEAT_WORKFLOW = '.github/workflows/heartbeat.yml';
export const BACKLINKS_WORKFLOW = '.github/workflows/backlinks-commoncrawl.yml';

/** Replaceable in tests. */
export const oidcDeps = { fetch: (url: string, init?: RequestInit) => fetch(url, init), now: () => Date.now() };

interface Jwk {
  kid: string;
  kty: string;
  n: string;
  e: string;
}

let jwks: { at: number; keys: Jwk[] } | null = null;
let lastFetch = 0;

/** Test seam: forget the cached keys. */
export function resetOidcCache(): void {
  jwks = null;
  lastFetch = 0;
}

async function publicKey(kid: string): Promise<crypto.KeyObject | null> {
  const fresh = jwks && oidcDeps.now() - jwks.at < 3600_000;
  let k = fresh ? jwks!.keys.find((x) => x.kid === kid) : undefined;
  // an unknown key id refetches the key set, at most once a minute (GitHub rotates keys rarely)
  if (!k && oidcDeps.now() - lastFetch > 60_000) {
    lastFetch = oidcDeps.now();
    try {
      const res = await oidcDeps.fetch(JWKS_URL, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(10_000) });
      if (res.ok) {
        const body = (await res.json()) as { keys?: Jwk[] };
        jwks = { at: oidcDeps.now(), keys: (body.keys ?? []).filter((x) => x && x.kty === 'RSA' && x.kid && x.n && x.e) };
        k = jwks.keys.find((x) => x.kid === kid);
      }
    } catch (err) {
      logger.warn({ err: (err as Error).message }, 'GitHub OIDC keys not fetched');
    }
  }
  if (!k) return null;
  try {
    return crypto.createPublicKey({ key: { kty: 'RSA', n: k.n, e: k.e }, format: 'jwk' });
  } catch {
    return null;
  }
}

const b64urlJson = (s: string): Record<string, unknown> | null => {
  try {
    return JSON.parse(Buffer.from(s, 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch {
    return null;
  }
};

export interface HeartbeatPolicy {
  /** owner/name, compared case-insensitively */
  repository: string | null;
  /** GitHub's numeric repository id (string), preferred when known */
  repositoryId: string | null;
  branch: string;
  audience: string;
}

/** What a heartbeat token must say, from the settings (on Vercel: from the deployment's own Git metadata). */
export function heartbeatPolicy(): HeartbeatPolicy | null {
  const h = config.heartbeat;
  if (!h.repository && !h.repositoryId) return null;
  return { repository: h.repository, repositoryId: h.repositoryId, branch: h.branch, audience: h.audience };
}

export type HeartbeatCheck = { ok: true; repository: string; runId: string } | { ok: false; reason: string };

/** Verifies a GitHub Actions OIDC token against the heartbeat policy. Never throws. */
export async function verifyHeartbeatToken(token: string, policy = heartbeatPolicy(), workflow = HEARTBEAT_WORKFLOW): Promise<HeartbeatCheck> {
  if (!policy) return { ok: false, reason: 'heartbeat tokens are not configured' };
  const parts = token.split('.');
  if (parts.length !== 3) return { ok: false, reason: 'not a JWT' };
  const header = b64urlJson(parts[0]!);
  const claims = b64urlJson(parts[1]!);
  if (!header || !claims) return { ok: false, reason: 'unreadable token' };
  if (header.alg !== 'RS256' || typeof header.kid !== 'string') return { ok: false, reason: 'unexpected signing algorithm' };
  const key = await publicKey(header.kid);
  if (!key) return { ok: false, reason: 'unknown signing key' };
  const signed = crypto.verify('RSA-SHA256', Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2]!, 'base64url'));
  if (!signed) return { ok: false, reason: 'bad signature' };
  const now = Math.floor(oidcDeps.now() / 1000);
  const num = (v: unknown) => (typeof v === 'number' ? v : NaN);
  if (claims.iss !== ISSUER) return { ok: false, reason: 'wrong issuer' };
  const aud = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
  if (!aud.includes(policy.audience)) return { ok: false, reason: 'wrong audience' };
  if (!(num(claims.exp) > now - SKEW_S)) return { ok: false, reason: 'expired' };
  if (num(claims.nbf) > now + SKEW_S || num(claims.iat) > now + SKEW_S) return { ok: false, reason: 'not yet valid' };
  const repo = String(claims.repository ?? '');
  if (policy.repositoryId && String(claims.repository_id ?? '') !== policy.repositoryId) return { ok: false, reason: 'another repository' };
  if (policy.repository && repo.toLowerCase() !== policy.repository.toLowerCase()) return { ok: false, reason: 'another repository' };
  if (claims.ref !== `refs/heads/${policy.branch}`) return { ok: false, reason: 'not the production branch' };
  if (!String(claims.workflow_ref ?? '').toLowerCase().startsWith(`${repo}/${workflow}@`.toLowerCase())) return { ok: false, reason: workflow === HEARTBEAT_WORKFLOW ? 'not the heartbeat workflow' : `not ${workflow}` };
  if (!['schedule', 'workflow_dispatch'].includes(String(claims.event_name ?? ''))) return { ok: false, reason: 'not a scheduled or manual run' };
  return { ok: true, repository: repo, runId: String(claims.run_id ?? '') };
}

/** True when the request carries a valid heartbeat token (Authorization: Bearer <GitHub OIDC token>). */
export async function isGithubHeartbeat(req: Request, workflow = HEARTBEAT_WORKFLOW): Promise<boolean> {
  const token = (req.header('authorization') ?? '').replace(/^Bearer\s+/i, '').trim();
  if (token.split('.').length !== 3 || token.length > 8000) return false;
  const r = await verifyHeartbeatToken(token, heartbeatPolicy(), workflow);
  if (!r.ok) logger.warn({ reason: r.reason, workflow }, 'GitHub Actions token refused');
  return r.ok;
}
