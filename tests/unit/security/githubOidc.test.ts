import crypto from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { BACKLINKS_WORKFLOW, isGithubHeartbeat, oidcDeps, resetOidcCache, verifyHeartbeatToken, type HeartbeatPolicy } from '../../../src/shared/security/githubOidc';

/** GitHub Actions OIDC tokens signed with a test key that the fake JWKS endpoint publishes. */
const github = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const stranger = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwk = { ...(github.publicKey.export({ format: 'jwk' }) as Record<string, string>), kid: 'k1', alg: 'RS256', use: 'sig' };
const policy: HeartbeatPolicy = { repository: 'Acme/RankPilot', repositoryId: '123', branch: 'main', audience: 'rankpilot' };
const now = Math.floor(Date.now() / 1000);

function sign(claims: Record<string, unknown>, opts: { key?: crypto.KeyObject; kid?: string; alg?: string } = {}) {
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const head = enc({ alg: opts.alg ?? 'RS256', kid: opts.kid ?? 'k1', typ: 'JWT' });
  const body = enc({
    iss: 'https://token.actions.githubusercontent.com', aud: 'rankpilot', iat: now - 5, nbf: now - 5, exp: now + 300,
    repository: 'Acme/RankPilot', repository_id: '123', repository_owner: 'Acme', ref: 'refs/heads/main', ref_type: 'branch',
    workflow_ref: 'Acme/RankPilot/.github/workflows/heartbeat.yml@refs/heads/main', event_name: 'schedule', run_id: '9',
    ...claims,
  });
  const sig = crypto.sign('RSA-SHA256', Buffer.from(`${head}.${body}`), opts.key ?? github.privateKey).toString('base64url');
  return `${head}.${body}.${sig}`;
}

const realFetch = oidcDeps.fetch;
let fetches = 0;
beforeEach(() => {
  resetOidcCache();
  fetches = 0;
  oidcDeps.fetch = async () => {
    fetches++;
    return new Response(JSON.stringify({ keys: [jwk] }), { status: 200 });
  };
});
afterEach(() => {
  oidcDeps.fetch = realFetch;
});

describe('heartbeat tokens (GitHub Actions OIDC)', () => {
  it("accepts this repository's heartbeat on its production branch, from the schedule or by hand", async () => {
    expect(await verifyHeartbeatToken(sign({}), policy)).toEqual({ ok: true, repository: 'Acme/RankPilot', runId: '9' });
    expect((await verifyHeartbeatToken(sign({ event_name: 'workflow_dispatch' }), policy)).ok).toBe(true);
    // the key set is fetched once and cached
    await verifyHeartbeatToken(sign({}), policy);
    expect(fetches).toBe(1);
  });
  it('refuses another repository, even one with the same name (the numeric id must match)', async () => {
    expect(await verifyHeartbeatToken(sign({ repository_id: '999' }), policy)).toMatchObject({ ok: false, reason: 'another repository' });
    expect(await verifyHeartbeatToken(sign({ repository: 'evil/RankPilot', workflow_ref: 'evil/RankPilot/.github/workflows/heartbeat.yml@refs/heads/main' }), policy)).toMatchObject({ ok: false, reason: 'another repository' });
  });
  it('refuses other workflows, other branches and other events', async () => {
    expect(await verifyHeartbeatToken(sign({ workflow_ref: 'Acme/RankPilot/.github/workflows/ci.yml@refs/heads/main' }), policy)).toMatchObject({ reason: 'not the heartbeat workflow' });
    expect(await verifyHeartbeatToken(sign({ ref: 'refs/heads/feature', workflow_ref: 'Acme/RankPilot/.github/workflows/heartbeat.yml@refs/heads/feature' }), policy)).toMatchObject({ reason: 'not the production branch' });
    expect(await verifyHeartbeatToken(sign({ event_name: 'pull_request' }), policy)).toMatchObject({ reason: 'not a scheduled or manual run' });
  });
  it('refuses forged, expired, mis-addressed and unsigned tokens', async () => {
    expect(await verifyHeartbeatToken(sign({}, { key: stranger.privateKey }), policy)).toMatchObject({ reason: 'bad signature' });
    expect(await verifyHeartbeatToken(sign({ exp: now - 600 }), policy)).toMatchObject({ reason: 'expired' });
    expect(await verifyHeartbeatToken(sign({ aud: 'someone-else' }), policy)).toMatchObject({ reason: 'wrong audience' });
    expect(await verifyHeartbeatToken(sign({ iss: 'https://evil.example' }), policy)).toMatchObject({ reason: 'wrong issuer' });
    expect(await verifyHeartbeatToken(sign({}, { alg: 'none' }), policy)).toMatchObject({ reason: 'unexpected signing algorithm' });
    expect(await verifyHeartbeatToken(sign({}, { kid: 'unknown' }), policy)).toMatchObject({ reason: 'unknown signing key' });
    expect(await verifyHeartbeatToken('not-a-token', policy)).toMatchObject({ ok: false });
  });
  it('accepts the monthly backlinks workflow only where it is asked for, and the heartbeat token never opens it', async () => {
    const backlinks = sign({ workflow_ref: 'Acme/RankPilot/.github/workflows/backlinks-commoncrawl.yml@refs/heads/main' });
    expect((await verifyHeartbeatToken(backlinks, policy, BACKLINKS_WORKFLOW)).ok).toBe(true);
    expect(await verifyHeartbeatToken(backlinks, policy)).toMatchObject({ ok: false, reason: 'not the heartbeat workflow' });
    expect(await verifyHeartbeatToken(sign({}), policy, BACKLINKS_WORKFLOW)).toMatchObject({ ok: false, reason: `not ${BACKLINKS_WORKFLOW}` });
  });
  it('accepts nothing when no repository is configured', async () => {
    expect(await verifyHeartbeatToken(sign({}), null)).toMatchObject({ ok: false, reason: 'heartbeat tokens are not configured' });
  });
  it('reads the token from the Authorization header and ignores anything that is not a JWT', async () => {
    const req = (h: string) => ({ header: (n: string) => (n.toLowerCase() === 'authorization' ? h : undefined) }) as never;
    expect(await isGithubHeartbeat(req('Bearer plain-secret'))).toBe(false);
    expect(fetches).toBe(0); // no key fetch for a value that cannot be a token
  });
});
