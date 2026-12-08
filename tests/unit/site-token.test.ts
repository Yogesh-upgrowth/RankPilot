import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { config } from '../../src/config';

// Only the two local test servers are exempt from the SSRF policy (they listen on random ports on loopback).
vi.mock('../../src/modules/scraper/utils/ssrf', async (orig) => {
  const actual = await orig<typeof import('../../src/modules/scraper/utils/ssrf')>();
  const dns = await import('node:dns');
  return {
    ...actual,
    assertSafeUrl: async (u: string | URL) => {
      const url = typeof u === 'string' ? new URL(u) : u;
      return url.hostname === '127.0.0.1' || url.hostname === 'localhost' ? url : actual.assertSafeUrl(url);
    },
    safeLookup: (hostname: string, options: unknown, callback: unknown) =>
      hostname === 'localhost'
        ? dns.lookup(hostname, options as never, callback as never)
        : (actual.safeLookup as (...a: unknown[]) => void)(hostname, options, callback),
  };
});

import { safeFetch } from '../../src/modules/scraper/utils/safeHttp';
import { fetchWithSiteToken, SITE_TOKEN_HEADER, siteTokenDeps, siteTokenHeaders } from '../../src/modules/scraper/utils/siteToken';

const saved = { ...config.siteFetch };
beforeEach(() => {
  config.siteFetch.token = 'secret-1';
  config.siteFetch.hosts = ['homzrealtor.com'];
  siteTokenDeps.requireHttps = true;
});
afterEach(() => {
  Object.assign(config.siteFetch, saved);
  siteTokenDeps.requireHttps = true;
});

describe('siteTokenHeaders', () => {
  it('adds the token for the website and its subdomains, over https', () => {
    expect(siteTokenHeaders('https://homzrealtor.com/sale/sector-57')).toEqual({ [SITE_TOKEN_HEADER]: 'secret-1' });
    expect(siteTokenHeaders('https://www.homzrealtor.com/')).toEqual({ [SITE_TOKEN_HEADER]: 'secret-1' });
    expect(siteTokenHeaders(new URL('https://WWW.HomzRealtor.com./x'))).toEqual({ [SITE_TOKEN_HEADER]: 'secret-1' });
  });

  it('never adds it for other hosts, look-alike hosts, plain http or bad URLs', () => {
    for (const u of [
      'https://competitor.example/sale',
      'https://evilhomzrealtor.com/',
      'https://homzrealtor.com.evil.example/',
      'http://homzrealtor.com/',
      'not a url',
    ]) expect(siteTokenHeaders(u)).toEqual({});
  });

  it('sends nothing without a token, or without hosts', () => {
    config.siteFetch.token = undefined;
    expect(siteTokenHeaders('https://homzrealtor.com/')).toEqual({});
    config.siteFetch.token = 'secret-1';
    config.siteFetch.hosts = [];
    expect(siteTokenHeaders('https://homzrealtor.com/')).toEqual({});
  });
});

describe('fetchWithSiteToken', () => {
  type Call = { url: string; token: string | null; redirect: RequestRedirect | undefined };
  const fake = (routes: Record<string, () => Response>) => {
    const calls: Call[] = [];
    const impl = (async (url: string, init: RequestInit = {}) => {
      calls.push({ url, token: new Headers(init.headers).get(SITE_TOKEN_HEADER), redirect: init.redirect });
      return routes[url]?.() ?? new Response('missing', { status: 404 });
    }) as typeof fetch;
    return { calls, impl };
  };
  const redirect = (to: string) => () => new Response(null, { status: 301, headers: { location: to } });

  it('keeps the token on a redirect within the website', async () => {
    const f = fake({ 'https://homzrealtor.com/sitemap.xml': redirect('https://www.homzrealtor.com/sitemap.xml'), 'https://www.homzrealtor.com/sitemap.xml': () => new Response('<urlset/>') });
    const res = await fetchWithSiteToken('https://homzrealtor.com/sitemap.xml', { headers: { accept: 'application/xml' } }, f.impl);
    expect(await res.text()).toBe('<urlset/>');
    expect(f.calls.map((c) => c.token)).toEqual(['secret-1', 'secret-1']);
    expect(f.calls.every((c) => c.redirect === 'manual')).toBe(true);
  });

  it('drops the token when a redirect leaves the website', async () => {
    const f = fake({ 'https://homzrealtor.com/out': redirect('https://cdn.example/sitemap.xml'), 'https://cdn.example/sitemap.xml': () => new Response('ok') });
    await fetchWithSiteToken('https://homzrealtor.com/out', {}, f.impl);
    expect(f.calls).toEqual([
      { url: 'https://homzrealtor.com/out', token: 'secret-1', redirect: 'manual' },
      { url: 'https://cdn.example/sitemap.xml', token: null, redirect: 'manual' },
    ]);
  });

  it('is a plain fetch for any other URL', async () => {
    const f = fake({ 'https://other.example/sitemap.xml': () => new Response('ok') });
    await fetchWithSiteToken('https://other.example/sitemap.xml', {}, f.impl);
    expect(f.calls).toEqual([{ url: 'https://other.example/sitemap.xml', token: null, redirect: undefined }]);
  });

  it('stops after five redirects', async () => {
    const f = fake({ 'https://homzrealtor.com/loop': redirect('/loop') });
    await expect(fetchWithSiteToken('https://homzrealtor.com/loop', {}, f.impl)).rejects.toThrow(/Too many redirects/);
  });
});

describe('safeFetch works the token out for every hop', () => {
  // two loopback servers on different host names: "the website" (127.0.0.1) and "another host" (localhost)
  const seen: { server: string; path: string; token: string | undefined }[] = [];
  let site: http.Server;
  let other: http.Server;
  let siteBase = '';
  let otherBase = '';
  const listen = (name: string, handler: (req: http.IncomingMessage, res: http.ServerResponse) => void) =>
    new Promise<http.Server>((resolve) => {
      const s = http.createServer((req, res) => {
        seen.push({ server: name, path: req.url ?? '', token: req.headers[SITE_TOKEN_HEADER] as string | undefined });
        handler(req, res);
      });
      s.listen(0, '127.0.0.1', () => resolve(s));
    });

  beforeAll(async () => {
    other = await listen('other', (_req, res) => res.writeHead(200, { 'content-type': 'text/html' }).end('<p>other</p>'));
    otherBase = `http://localhost:${(other.address() as AddressInfo).port}`;
    site = await listen('site', (req, res) => {
      if (req.url === '/away') return res.writeHead(302, { location: `${otherBase}/landing` }).end();
      if (req.url === '/inside') return res.writeHead(301, { location: '/page' }).end();
      res.writeHead(200, { 'content-type': 'text/html' }).end('<p>site</p>');
    });
    siteBase = `http://127.0.0.1:${(site.address() as AddressInfo).port}`;
  });
  afterAll(() => {
    site?.close();
    other?.close();
  });
  beforeEach(() => {
    seen.length = 0;
    siteTokenDeps.requireHttps = false; // the local servers speak plain http
    config.siteFetch.hosts = ['127.0.0.1'];
  });

  it('sends it to the website on every hop of a redirect within the site', async () => {
    const res = await safeFetch(`${siteBase}/inside`, { timeoutMs: 3000 });
    expect(res.body).toContain('site');
    expect(seen).toEqual([
      { server: 'site', path: '/inside', token: 'secret-1' },
      { server: 'site', path: '/page', token: 'secret-1' },
    ]);
  });

  it('never sends it to the host a redirect leads to', async () => {
    const res = await safeFetch(`${siteBase}/away`, { timeoutMs: 3000 });
    expect(res.body).toContain('other');
    expect(seen).toEqual([
      { server: 'site', path: '/away', token: 'secret-1' },
      { server: 'other', path: '/landing', token: undefined },
    ]);
  });

  it('sends nothing to another host fetched directly', async () => {
    await safeFetch(`${otherBase}/landing`, { timeoutMs: 3000 });
    expect(seen).toEqual([{ server: 'other', path: '/landing', token: undefined }]);
  });
});
