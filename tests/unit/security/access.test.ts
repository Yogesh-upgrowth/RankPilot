import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../../../src/app';
import { config } from '../../../src/config';
import { accessMode, isCrossSiteWrite } from '../../../src/shared/security/access';
import { signValue } from '../../../src/shared/security/cookies';
import { SESSION_COOKIE } from '../../../src/shared/security/session';

/**
 * The global access gate, exercised on the real app: every check here is decided before any database work, so no
 * MongoDB is needed. Protected routes answer 401/403/503 instead of reaching their handlers.
 */
const app = createApp();
const saved = { keys: config.auth.apiKeys, admins: config.auth.adminLogins, deployed: config.deployed, secret: config.github.sessionSecret, cron: config.auth.cronSecret, rate: config.auth.rateLimitMax };

const session = (login: string, exp = Date.now() + 60_000) => `${SESSION_COOKIE}=${encodeURIComponent(signValue({ uid: 'a'.repeat(24), login, exp }))}`;

beforeEach(() => {
  config.github.sessionSecret = 'test-session-secret-that-is-long';
  config.auth.rateLimitMax = 0;
});
afterEach(() => {
  Object.assign(config.auth, { apiKeys: saved.keys, adminLogins: saved.admins, cronSecret: saved.cron, rateLimitMax: saved.rate });
  (config as { deployed: boolean }).deployed = saved.deployed;
  config.github.sessionSecret = saved.secret;
});

describe('access mode', () => {
  it('is open only on a developer machine with nothing configured, and fails closed when deployed', () => {
    Object.assign(config.auth, { apiKeys: [], adminLogins: [] });
    (config as { deployed: boolean }).deployed = false;
    expect(accessMode()).toBe('open');
    (config as { deployed: boolean }).deployed = true;
    expect(accessMode()).toBe('unconfigured');
    config.auth.adminLogins = ['owner'];
    expect(accessMode()).toBe('locked');
  });

  it('refuses every protected route on a deployed server with no access control (503)', async () => {
    Object.assign(config.auth, { apiKeys: [], adminLogins: [] });
    (config as { deployed: boolean }).deployed = true;
    const r = await request(app).post('/api/v1/crawl/url').send({ url: 'https://example.com' }).expect(503);
    expect(r.body.error.code).toBe('ACCESS_NOT_CONFIGURED');
    await request(app).get('/api/v1/autopilot/aaaaaaaaaaaaaaaaaaaaaaaa').expect(503);
    await request(app).get('/openapi.json').expect(503);
  });
});

describe('locked API', () => {
  beforeEach(() => {
    Object.assign(config.auth, { apiKeys: ['key-1'], adminLogins: ['owner-login'] });
    (config as { deployed: boolean }).deployed = true;
  });

  it('protects every router, including Module 1 crawl routes that used to be open', async () => {
    for (const [m, p] of [['post', '/api/v1/crawl/url'], ['post', '/api/v1/crawl/domain'], ['get', '/api/v1/gsc/status'], ['post', '/api/v1/autopilot'], ['get', '/api/v1/loops'], ['get', '/api/v1/system/status'], ['get', '/api/v1/seo-audits'], ['get', '/api/v1/research/jobs/x'], ['get', '/openapi.json']] as const) {
      const r = await request(app)[m](p).send({});
      expect(r.status, `${m} ${p}`).toBe(401);
    }
  });

  it('accepts a valid API key (header or Bearer) and rejects a wrong one', async () => {
    expect((await request(app).get('/api/v1/auth/me').set('x-api-key', 'key-1')).body).toMatchObject({ authenticated: true, via: 'api-key' });
    expect((await request(app).get('/api/v1/auth/me').set('authorization', 'Bearer key-1')).body.authenticated).toBe(true);
    expect((await request(app).get('/api/v1/auth/me').set('x-api-key', 'key-2')).body.authenticated).toBe(false);
    await request(app).get('/api/v1/gsc/opportunities').set('x-api-key', 'nope').expect(401);
  });

  it('accepts the signed session of an allowed GitHub login, case-insensitively', async () => {
    const me = await request(app).get('/api/v1/auth/me').set('cookie', session('Owner-Login')).expect(200);
    expect(me.body).toMatchObject({ authenticated: true, via: 'session', login: 'Owner-Login' });
  });

  it('refuses another GitHub login (403), a tampered or expired session (401)', async () => {
    expect((await request(app).get('/api/v1/loops').set('cookie', session('someone-else'))).status).toBe(403);
    const forged = session('owner-login').replace(/.$/, (c) => (c === 'A' ? 'B' : 'A'));
    expect((await request(app).get('/api/v1/loops').set('cookie', forged)).status).toBe(401);
    expect((await request(app).get('/api/v1/loops').set('cookie', session('owner-login', Date.now() - 1000))).status).toBe(401);
  });

  it('refuses cookie-authenticated writes sent by another website', async () => {
    const r = await request(app).post('/api/v1/autopilot').set('cookie', session('owner-login')).set('sec-fetch-site', 'cross-site').send({ siteUrl: '' });
    expect(r.status).toBe(403);
    expect(r.body.error.code).toBe('CROSS_SITE_REQUEST');
    // the same request from the page itself reaches validation (400), so it passed the gate
    await request(app).post('/api/v1/autopilot').set('cookie', session('owner-login')).set('sec-fetch-site', 'same-origin').send({ siteUrl: '' }).expect(400);
    // API keys are not cookies: a cross-site header does not matter for them
    await request(app).post('/api/v1/autopilot').set('x-api-key', 'key-1').set('sec-fetch-site', 'cross-site').send({ siteUrl: '' }).expect(400);
  });

  it('keeps only the documented routes public', async () => {
    expect((await request(app).get('/api/v1/auth/me')).status).toBe(200);
    expect((await request(app).get('/health')).status).toBe(200);
    // the Google callback is public (Google redirects the browser there); without a valid state it only redirects back
    expect((await request(app).get('/api/v1/gsc/callback?error=access_denied')).status).toBe(302);
    // cron and continuations check their own secret
    config.auth.cronSecret = 'cron-secret';
    expect((await request(app).get('/api/v1/cron/tick')).status).toBe(401);
    expect((await request(app).post('/api/v1/internal/continue').send({ kind: 'autopilot', id: 'a'.repeat(24) })).status).toBe(401);
    expect((await request(app).post('/api/v1/internal/continue').set('authorization', 'Bearer wrong').send({ kind: 'autopilot', id: 'a'.repeat(24) })).status).toBe(401);
  });

  it('marks API responses as never cacheable and sends no CORS header', async () => {
    const r = await request(app).get('/api/v1/auth/me').set('origin', 'https://evil.example');
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('cross-site detection', () => {
  const req = (method: string, headers: Record<string, string>) => ({ method, header: (n: string) => headers[n.toLowerCase()], get: () => 'rankpilot.example' }) as never;
  it('trusts Sec-Fetch-Site first, then Origin, and never blocks safe methods', () => {
    expect(isCrossSiteWrite(req('GET', { 'sec-fetch-site': 'cross-site' }))).toBe(false);
    expect(isCrossSiteWrite(req('POST', { 'sec-fetch-site': 'same-site' }))).toBe(true);
    expect(isCrossSiteWrite(req('POST', { 'sec-fetch-site': 'same-origin' }))).toBe(false);
    expect(isCrossSiteWrite(req('POST', { origin: 'https://evil.example' }))).toBe(true);
    expect(isCrossSiteWrite(req('POST', { origin: 'https://rankpilot.example' }))).toBe(false);
    expect(isCrossSiteWrite(req('POST', {}))).toBe(false);
  });
});
