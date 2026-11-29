import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { config } from '../../../src/config';
import { GoogleSearchConsoleClient, GscApiError, SCOPE } from '../../../src/modules/search-console/client/googleClient';
import { expectedCtr, rankOpportunities, type PageMetrics } from '../../../src/modules/search-console/engine/opportunities';
import { decryptToken, encryptToken } from '../../../src/modules/search-console/services/tokenCrypto';

const page = (url: string, o: Partial<PageMetrics> = {}): PageMetrics => ({ url, clicks: 10, impressions: 1000, ctr: 0.01, position: 4, prev: null, queries: [], ...o });

describe('opportunity ranking', () => {
  it('flags a page-one page with a CTR far below what its position usually gets', () => {
    const [o] = rankOpportunities([page('https://a.com/x', { position: 3, ctr: 0.02, impressions: 2000 })]);
    expect(o!.kinds).toContain('low_ctr');
    expect(o!.estimatedExtraClicks).toBe(Math.round(2000 * (expectedCtr(3) - 0.02)));
    expect(o!.reasons[0]).toMatch(/Average position 3\.0 but CTR 2\.0%/);
  });
  it('does not flag a page whose CTR is healthy for its position', () => {
    expect(rankOpportunities([page('https://a.com/x', { position: 3, ctr: 0.1 })])).toEqual([]);
  });
  it('flags striking distance (positions 8 to 20)', () => {
    const [o] = rankOpportunities([page('https://a.com/x', { position: 12, ctr: 0.005, impressions: 4000 })]);
    expect(o!.kinds).toEqual(['striking_distance']);
    expect(o!.estimatedExtraClicks).toBeGreaterThan(100);
  });
  it('flags a decline against the previous period, only with enough earlier traffic', () => {
    const d = rankOpportunities([page('https://a.com/x', { position: 3, ctr: 0.2, clicks: 40, impressions: 200, prev: { clicks: 100, impressions: 300, position: 2 } })]);
    expect(d[0]!.kinds).toContain('declining');
    expect(d[0]!.estimatedExtraClicks).toBe(60);
    const small = rankOpportunities([page('https://a.com/y', { position: 3, ctr: 0.2, clicks: 5, impressions: 200, prev: { clicks: 15, impressions: 300, position: 2 } })]);
    expect(small).toEqual([]);
  });
  it('ignores pages below the impressions floor and pages with no opportunity', () => {
    expect(rankOpportunities([page('https://a.com/x', { impressions: 10, position: 12 })])).toEqual([]);
    expect(rankOpportunities([page('https://a.com/x', { impressions: 5000, position: 1, ctr: 0.3 })])).toEqual([]);
  });
  it('orders by estimated extra clicks and keeps the top queries', () => {
    const list = rankOpportunities([
      page('https://a.com/small', { position: 12, ctr: 0.005, impressions: 300 }),
      page('https://a.com/big', { position: 12, ctr: 0.005, impressions: 9000, queries: [1, 2, 3, 4, 5, 6, 7].map((i) => ({ query: `q${i}`, clicks: 0, impressions: i, ctr: 0, position: 12 })) }),
    ]);
    expect(list.map((o) => o.url)).toEqual(['https://a.com/big', 'https://a.com/small']);
    expect(list[0]!.topQueries).toHaveLength(5);
    expect(list[0]!.topQueries[0]!.query).toBe('q7');
  });
});

describe('token encryption', () => {
  // the key material comes from config; set it here so the test never depends on the developer's .env
  const g = config.research.google;
  const saved = { clientSecret: g.clientSecret, encryptionKey: g.encryptionKey };
  beforeEach(() => { g.clientSecret = 'test-client-secret'; g.encryptionKey = undefined; });
  afterEach(() => { g.clientSecret = saved.clientSecret; g.encryptionKey = saved.encryptionKey; });
  it('round-trips, and never stores the token in plain text', () => {
    const enc = encryptToken('1//refresh-token-value');
    expect(enc).not.toContain('refresh-token-value');
    expect(decryptToken(enc)).toBe('1//refresh-token-value');
    expect(encryptToken('1//refresh-token-value')).not.toBe(enc); // fresh IV each time
  });
  it('reports a readable error when the key changed', () => {
    const enc = encryptToken('abc');
    g.clientSecret = 'another-secret';
    expect(() => decryptToken(enc)).toThrow(/Connect Search Console again/);
  });
});

describe('Google client (fake fetch)', () => {
  const g = config.research.google;
  const prev = { ...g };
  const setup = () => { g.clientId = 'cid'; g.clientSecret = 'csecret'; g.redirectUri = 'http://localhost:3000/api/v1/gsc/callback'; };
  const restore = () => Object.assign(g, prev);
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

  it('builds a read-only, offline consent URL carrying the state', () => {
    setup();
    try {
      const u = new URL(new GoogleSearchConsoleClient().authUrl('STATE1'));
      expect(u.searchParams.get('scope')).toBe(SCOPE);
      expect(SCOPE).toMatch(/webmasters\.readonly$/);
      expect(u.searchParams.get('access_type')).toBe('offline');
      expect(u.searchParams.get('state')).toBe('STATE1');
      expect(u.searchParams.get('redirect_uri')).toBe('http://localhost:3000/api/v1/gsc/callback');
    } finally { restore(); }
  });
  it('exchanges a code, caches the access token and maps API rows', async () => {
    setup();
    const calls: string[] = [];
    const f = (async (url: string, init?: RequestInit) => {
      calls.push(String(url));
      if (String(url).includes('oauth2.googleapis.com')) return json({ access_token: 'at', expires_in: 3600, refresh_token: 'rt' });
      expect((init!.headers as Record<string, string>).authorization).toBe('Bearer at');
      return json({ rows: [{ keys: ['https://a.com/x', 'flats'], clicks: 3, impressions: 90, ctr: 0.033, position: 8.2 }] });
    }) as unknown as typeof fetch;
    try {
      const c = new GoogleSearchConsoleClient(f);
      expect((await c.exchangeCode('code')).refreshToken).toBe('rt');
      await c.accessToken('rt'); await c.accessToken('rt');
      expect(calls.filter((u) => u.includes('oauth2')).length).toBe(2); // one exchange + one refresh, then cached
      const rows = await c.query('at', 'sc-domain:a.com', { startDate: 'a', endDate: 'b', dimensions: ['page', 'query'], rowLimit: 10 });
      expect(rows[0]).toMatchObject({ keys: ['https://a.com/x', 'flats'], impressions: 90 });
      expect(calls.at(-1)).toContain(encodeURIComponent('sc-domain:a.com'));
    } finally { restore(); }
  });
  it('turns Google failures into clear errors without leaking secrets', async () => {
    setup();
    try {
      const expired = new GoogleSearchConsoleClient((async () => json({ error: 'invalid_grant' }, 400)) as unknown as typeof fetch);
      await expect(expired.accessToken('rt')).rejects.toThrow(/expired or revoked/);
      expect(await expired.accessToken('rt').catch((e) => e)).toMatchObject({ code: 'GSC_RECONNECT_NEEDED', statusCode: 409 });
      const denied = new GoogleSearchConsoleClient((async () => json({ error: { message: 'x' } }, 403)) as unknown as typeof fetch);
      const err = await denied.listSites('at').catch((e) => e);
      expect(err).toBeInstanceOf(GscApiError);
      expect(err.code).toBe('GSC_FORBIDDEN');
      expect(err.message).not.toContain('csecret');
    } finally { restore(); }
  });
});
