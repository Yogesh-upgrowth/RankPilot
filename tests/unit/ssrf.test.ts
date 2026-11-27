import dns from 'node:dns';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { config } from '../../src/config';
import { FetchError, UnsafeUrlError } from '../../src/shared/errors';
import { safeFetch } from '../../src/modules/scraper/utils/safeHttp';
import { assertSafeUrl, assertSafeUrlSync, isPrivateIp, safeLookup } from '../../src/modules/scraper/utils/ssrf';
import { startTestSite, type TestSite } from '../test-sites/server';

describe('isPrivateIp', () => {
  it.each([
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '0.0.0.0', '100.64.0.1',
    '::1', '::', 'fe80::1', 'fc00::1', 'fd12:3456::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:10.0.0.1', '224.0.0.1', '255.255.255.255',
  ])('blocks %s', (ip) => expect(isPrivateIp(ip)).toBe(true));

  it.each(['8.8.8.8', '1.1.1.1', '93.184.216.34', '172.32.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8'])('allows %s', (ip) =>
    expect(isPrivateIp(ip)).toBe(false),
  );

  it('fails closed on garbage', () => expect(isPrivateIp('not-an-ip')).toBe(true));

  // NAT64 / DNS64 networks resolve public sites to 64:ff9b::<ipv4>. The embedded IPv4 decides.
  it.each(['64:ff9b::22c6:47c9', '64:ff9b::8.8.8.8', '64:ff9b:0:0:0:0:808:808'])('allows NAT64 address embedding a public IPv4: %s', (ip) => expect(isPrivateIp(ip)).toBe(false));
  it.each([
    '64:ff9b::a00:1', // 10.0.0.1
    '64:ff9b::7f00:1', // 127.0.0.1
    '64:ff9b::a9fe:a9fe', // 169.254.169.254 (cloud metadata)
    '64:ff9b::192.168.1.1',
    '64:ff9b::169.254.169.254',
    '64:ff9b::c0a8:101', // 192.168.1.1
    '64:ff9b:1::1', // local-use NAT64 prefix is never public
  ])('still blocks NAT64 address embedding a private IPv4: %s', (ip) => expect(isPrivateIp(ip)).toBe(true));
});

describe('assertSafeUrlSync / assertSafeUrl (private networks disallowed)', () => {
  const prev = config.security.allowPrivateNetworks;
  beforeAll(() => { config.security.allowPrivateNetworks = false; });
  afterAll(() => { config.security.allowPrivateNetworks = prev; });

  it.each([
    'ftp://example.com/', 'file:///etc/passwd', 'gopher://x', 'javascript:alert(1)',
    'http://localhost/', 'http://foo.localhost/', 'http://127.0.0.1/', 'http://[::1]/', 'http://10.0.0.5/', 'http://169.254.169.254/latest/meta-data',
    'http://example.com:22/', 'http://example.com:6379/', 'https://user:pass@example.com/', 'http://service.internal/',
  ])('rejects %s', (u) => {
    let err: unknown;
    try { assertSafeUrlSync(new URL(u)); } catch (e) { err = e; }
    expect(err).toBeInstanceOf(UnsafeUrlError);
  });

  it('accepts ordinary public URLs on allowed ports', () => {
    expect(() => assertSafeUrlSync(new URL('https://example.com/path'))).not.toThrow();
    expect(() => assertSafeUrlSync(new URL('http://example.com:80/'))).not.toThrow();
  });

  it('rejects hostnames that resolve to private IPs (DNS check)', async () => {
    const spy = vi.spyOn(dns.promises, 'lookup').mockResolvedValue([{ address: '10.0.0.7', family: 4 }] as any);
    await expect(assertSafeUrl('http://innocent.example.com/')).rejects.toBeInstanceOf(UnsafeUrlError);
    spy.mockRestore();
  });
});

describe('DNS rebinding protection (connect-time lookup)', () => {
  const prev = config.security.allowPrivateNetworks;
  afterEach(() => { config.security.allowPrivateNetworks = prev; vi.restoreAllMocks(); });

  it('safeLookup rejects when ANY resolved address is private, even if the pre-check passed', async () => {
    config.security.allowPrivateNetworks = false;
    vi.spyOn(dns, 'lookup').mockImplementation(((_h: string, _o: unknown, cb: (...a: unknown[]) => void) =>
      cb(null, [{ address: '93.184.216.34', family: 4 }, { address: '127.0.0.1', family: 4 }])) as any);
    const err = await new Promise<any>((resolve) => safeLookup('rebind.example.com', {}, (e) => resolve(e)));
    expect(err).toBeInstanceOf(UnsafeUrlError);
  });

  it('safeLookup returns the validated address for public hosts', async () => {
    config.security.allowPrivateNetworks = false;
    vi.spyOn(dns, 'lookup').mockImplementation(((_h: string, _o: unknown, cb: (...a: unknown[]) => void) => cb(null, [{ address: '93.184.216.34', family: 4 }])) as any);
    const [addr] = await new Promise<any[]>((resolve) => safeLookup('ok.example.com', {}, (e, a, f) => resolve([a, f])));
    expect(addr).toBe('93.184.216.34');
  });
});

describe('safeFetch against local test site', () => {
  let site: TestSite;
  const prev = config.security.allowPrivateNetworks;
  beforeAll(async () => { site = await startTestSite(); config.security.allowPrivateNetworks = true; });
  afterAll(async () => { config.security.allowPrivateNetworks = prev; await site.close(); });

  it('fetches a page and returns body/status/headers', async () => {
    const r = await safeFetch(`${site.baseUrl}/standard`);
    expect(r.status).toBe(200);
    expect(r.body).toContain('<h1>A Practical Guide');
    expect(r.headers['x-robots-tag']).toBe('all');
  });

  it('follows redirects manually and records the chain', async () => {
    const r = await safeFetch(`${site.baseUrl}/redirect-a`);
    expect(r.finalUrl).toBe(`${site.baseUrl}/standard`);
    expect(r.redirectChain.map((h) => h.status)).toEqual([301, 302]);
  });

  it('stops redirect loops', async () => {
    await expect(safeFetch(`${site.baseUrl}/redirect-loop`)).rejects.toMatchObject({ kind: 'redirect' });
  });

  it('times out slow responses with a retryable error', async () => {
    const err = await safeFetch(`${site.baseUrl}/slow`, { timeoutMs: 300 }).catch((e) => e);
    expect(err).toBeInstanceOf(FetchError);
    expect(err.kind).toBe('timeout');
    expect(err.retryable).toBe(true);
  });

  it('fails with a network error for a closed port', async () => {
    const err = await safeFetch('http://127.0.0.1:1/', { timeoutMs: 2000 }).catch((e) => e);
    expect(err).toBeInstanceOf(FetchError);
    expect(err.kind).toBe('network');
  });

  it('enforces the response size cap', async () => {
    await expect(safeFetch(`${site.baseUrl}/standard`, { maxBytes: 200 })).rejects.toMatchObject({ kind: 'too_large' });
  });

  it('is blocked entirely when private networks are disallowed', async () => {
    config.security.allowPrivateNetworks = false;
    try {
      await expect(safeFetch(`${site.baseUrl}/standard`)).rejects.toBeInstanceOf(UnsafeUrlError);
    } finally {
      config.security.allowPrivateNetworks = true;
    }
  });
});

describe('redirect destination policy (strict mode)', () => {
  it('assertSafeUrl rejects the metadata IP that a redirect would point to', async () => {
    const prev = config.security.allowPrivateNetworks;
    config.security.allowPrivateNetworks = false;
    try {
      await expect(assertSafeUrl('http://169.254.169.254/latest/meta-data/')).rejects.toBeInstanceOf(UnsafeUrlError);
    } finally {
      config.security.allowPrivateNetworks = prev;
    }
  });
});
