import fs from 'node:fs';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const MONGOD = process.env.MONGOD_PATH ?? 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe';
if (fs.existsSync(MONGOD)) process.env.MONGOMS_SYSTEM_BINARY = MONGOD;

import { createApp } from '../../src/app';
import { config } from '../../src/config';
import { FreeOffPageProvider } from '../../src/modules/backlinks/services/core';
import { findLink, parseCsv, sourceDeps } from '../../src/modules/backlinks/services/sources';
import { SeoLoop } from '../../src/modules/seo-loop/models';
import { connectMongo, disconnectMongo } from '../../src/shared/database';

/**
 * Backlinks from free sources, end to end through the API: settings, Search Console and other CSV exports, Bing
 * Webmaster Tools, the Common Crawl import, the link gap, authority, and our own re-check of each linking page.
 * Bing and the linking pages are faked; everything else is the real app and MongoDB.
 */
const app = createApp();
let mongod: MongoMemoryServer;
const prev = { fetch: sourceDeps.fetch, fetchPage: sourceDeps.fetchPage, bing: config.backlinks.bingKey, keys: [...config.auth.apiKeys] };
const bingCalls: string[] = [];

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await connectMongo(mongod.getUri('rankpilot_backlinks_test'));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  config.auth.rateLimitMax = 0;
  await SeoLoop.create({ siteUrl: 'https://homzrealtor.com/', enabled: true });
});
afterAll(async () => {
  Object.assign(sourceDeps, { fetch: prev.fetch, fetchPage: prev.fetchPage });
  config.backlinks.bingKey = prev.bing;
  config.auth.apiKeys = prev.keys;
  await disconnectMongo();
  await mongod?.stop();
});

describe('targets', () => {
  it('takes our domain from the closed loop until set, and cleans what it is given', async () => {
    expect((await request(app).get('/api/v1/backlinks/settings')).body).toEqual({ ours: ['homzrealtor.com'], competitors: [] });
    const r = await request(app).put('/api/v1/backlinks/settings').send({ competitors: ['https://www.99acres.com/x', 'magicbricks.com', 'MagicBricks.com', 'housing.com', 'not a domain'] });
    expect(r.status).toBe(200);
    expect(r.body.competitors).toEqual(['99acres.com', 'magicbricks.com', 'housing.com']);
  });
});

describe('CSV exports', () => {
  it('reads quoted fields, tabs and a byte-order mark', () => {
    expect(parseCsv('\uFEFFa,"b, ""c"""\r\n1,2\n')).toEqual([
      ['a', 'b, "c"'],
      ['1', '2'],
    ]);
    expect(parseCsv('x\ty\n1\t2')).toEqual([
      ['x', 'y'],
      ['1', '2'],
    ]);
  });

  it('Search Console "Latest links" (linking pages) become links to re-check', async () => {
    const csv = 'Linking page,Last crawled\nhttps://blog.punepost.in/best-areas,2026-11-02\nhttps://forum.example.org/t/1,2026-10-30\nhttps://homzrealtor.com/self,2026-10-01\n';
    const r = await request(app).post('/api/v1/backlinks/import/csv').send({ target: 'homzrealtor.com', source: 'gsc', csv });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ target: 'homzrealtor.com', rows: 3, links: 2, referringDomains: 2 });
  });

  it('"Top linking sites" (sites with counts) become referring domains', async () => {
    const csv = 'Site,Linking pages,Target pages\npunepost.in,"1,204",3\nwikipedia.org,2,1\n';
    const r = await request(app).post('/api/v1/backlinks/import/csv').send({ target: 'homzrealtor.com', source: 'gsc', csv });
    expect(r.body).toMatchObject({ links: 0, referringDomains: 2 });
  });

  it('says which columns it did not understand', async () => {
    const r = await request(app).post('/api/v1/backlinks/import/csv').send({ target: 'homzrealtor.com', csv: 'foo,bar\n1,2\n' });
    expect(r.status).toBe(400);
    expect(r.body.error.message).toMatch(/No linking-page or linking-site column/);
  });
});

describe('Bing Webmaster Tools', () => {
  it('reads our most-linked pages, then who links to each, within a bounded number of calls', async () => {
    config.backlinks.bingKey = 'bing-key';
    sourceDeps.fetch = async (url: string) => {
      bingCalls.push(url);
      const u = new URL(url);
      expect(u.searchParams.get('apikey')).toBe('bing-key');
      if (u.pathname.endsWith('/GetLinkCounts'))
        return new Response(JSON.stringify({ d: { Links: [{ Url: 'https://homzrealtor.com/wakad', Count: 7 }, { Url: 'https://homzrealtor.com/', Count: 3 }], TotalPages: 1 } }), { status: 200 });
      const link = u.searchParams.get('link');
      return new Response(JSON.stringify({ d: { Details: link?.endsWith('/wakad') ? [{ Url: 'https://news.example.com/pune', AnchorText: 'flats in Wakad' }, { Url: 'https://blog.punepost.in/best-areas', AnchorText: 'Homz' }] : [{ Url: 'https://dir.example.net/', AnchorText: 'HomzRealtor' }], TotalPages: 1 } }), { status: 200 });
    };
    const r = await request(app).post('/api/v1/backlinks/sync/bing').send({ siteUrl: 'https://homzrealtor.com/' });
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ target: 'homzrealtor.com', pagesWithLinks: 2, links: 3, referringDomains: 3 });
    expect(bingCalls.map((c) => new URL(c).pathname.split('/').pop())).toEqual(['GetLinkCounts', 'GetUrlLinks', 'GetUrlLinks']);
    expect(bingCalls[0]).toMatch(/^https:\/\/ssl\.bing\.com\/webmaster\/api\.svc\/json\/GetLinkCounts\?/);
  });

  it('passes on what Bing says when it refuses the key', async () => {
    sourceDeps.fetch = async () => new Response(JSON.stringify({ ErrorCode: 3, Message: 'InvalidApiKey' }), { status: 400 });
    const r = await request(app).post('/api/v1/backlinks/sync/bing').send({ siteUrl: 'https://homzrealtor.com/' });
    expect(r.status).toBe(502);
    expect(r.body.error.message).toMatch(/InvalidApiKey/);
  });
});

describe('Common Crawl, link gap and authority', () => {
  const cc = (domain: string, refs: [string, number][], finalize = true) => ({ release: 'cc-main-2026-sep-oct-nov', totalDomains: 100_000_000, finalize, targets: [{ domain, rank: { harmonicPos: 5000, prPos: 6000 }, refDomains: refs.map(([d, pos]) => ({ domain: d, harmonicPos: pos, prPos: pos })) }] });

  it('imports linking sites with their ranks, in parts', async () => {
    let r = await request(app).post('/api/v1/backlinks/import/commoncrawl').send(cc('99acres.com', [['bigportal.in', 900], ['news.example.com', 20_000], ['punepost.in', 50_000]], false));
    expect(r.status).toBe(200);
    r = await request(app).post('/api/v1/backlinks/import/commoncrawl').send(cc('99acres.com', [['smallblog.in', 3_000_000]]));
    expect(r.body.targets).toEqual([{ target: '99acres.com', referringDomains: 1 }]);
    await request(app).post('/api/v1/backlinks/import/commoncrawl').send(cc('magicbricks.com', [['bigportal.in', 900], ['smallblog.in', 3_000_000], ['other.org', 400]]));
    await request(app).post('/api/v1/backlinks/import/commoncrawl').send(cc('housing.com', [['other.org', 400]]));
  });

  it('a new release replaces the old one once complete', async () => {
    await request(app).post('/api/v1/backlinks/import/commoncrawl').send({ ...cc('housing.com', [['fresh.in', 700]]), release: 'cc-main-2027-jan-feb-mar' });
    const s = await request(app).get('/api/v1/backlinks/summary').query({ domain: 'housing.com' });
    expect(s.body.referringDomainsBySource).toEqual({ commoncrawl: 1 });
  });

  it('finds sites that link to two or more competitors and not to us, best first', async () => {
    const r = await request(app).get('/api/v1/backlinks/gap');
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ ours: 'homzrealtor.com', min: 2 });
    // punepost.in and news.example.com already link to us (Search Console, Bing); fresh.in only to one competitor
    expect(r.body.opportunities.map((o: { domain: string; competitorCount: number; authority: number }) => [o.domain, o.competitorCount])).toEqual([
      ['bigportal.in', 2],
      ['smallblog.in', 2],
    ]);
    expect(r.body.opportunities[0].authority).toBeGreaterThan(r.body.opportunities[1].authority);
    const one = await request(app).get('/api/v1/backlinks/gap').query({ competitors: 'magicbricks.com,housing.com', min: 1 });
    // each links to one of them; best-connected first
    expect(one.body.opportunities.map((o: { domain: string }) => o.domain)).toEqual(['other.org', 'fresh.in', 'bigportal.in', 'smallblog.in']);
  });

  it('leaves out search engines and other platforms unless asked, and names them', async () => {
    await request(app).post('/api/v1/backlinks/import/csv').send({ target: 'magicbricks.com', source: 'csv', csv: 'Linking site\ngoogle.com\n' });
    await request(app).post('/api/v1/backlinks/import/csv').send({ target: '99acres.com', source: 'csv', csv: 'Linking site\ngoogle.com\n' });
    const r = await request(app).get('/api/v1/backlinks/gap');
    expect(r.body.opportunities.map((o: { domain: string }) => o.domain)).not.toContain('google.com');
    expect(r.body.platformsSkipped).toEqual(['google.com']);
    const all = await request(app).get('/api/v1/backlinks/gap').query({ platforms: 'true' });
    expect(all.body.opportunities.map((o: { domain: string }) => o.domain)).toContain('google.com');
    expect(all.body.platformsSkipped).toEqual([]);
  });

  it('answers the off-page contract with real data or says it has none (never zero)', async () => {
    const p = new FreeOffPageProvider();
    expect(await p.getDomainAuthority('magicbricks.com')).toMatchObject({ available: true, data: { metric: 'commoncrawl_harmonic_0_100' } });
    expect(await p.getDomainAuthority('unknown-site.com')).toMatchObject({ available: false });
    expect(await p.getBrandMentions()).toMatchObject({ available: false });
    const b = await p.getBacklinkSummary('https://homzrealtor.com/');
    expect(b).toMatchObject({ available: true });
    expect((b as { data: { referringDomains: number } }).data.referringDomains).toBe(5);
    const c = await p.getCompetitorBacklinks('homzrealtor.com', ['99acres.com']);
    expect((c as { data: { sharedReferringDomains: number }[] }).data[0]!.sharedReferringDomains).toBe(2);
  });
});

describe('our own re-check of each linking page', () => {
  it('reads how a page links to us', () => {
    const html = '<a href="https://other.com">x</a><a rel="nofollow ugc" href="/x">y</a><a href="https://www.homzrealtor.com/wakad" rel="nofollow">  Wakad  flats </a><a href="https://homzrealtor.com/">Homz</a>';
    expect(findLink(html, 'https://blog.punepost.in/a', 'homzrealtor.com')).toEqual({ found: true, rel: 'follow', anchor: 'Homz', href: 'https://homzrealtor.com/' });
    expect(findLink('<a rel="sponsored nofollow" href="https://homzrealtor.com/x"><img alt="logo"></a>', 'https://a.in/', 'homzrealtor.com')).toMatchObject({ rel: 'sponsored', anchor: 'logo' });
    expect(findLink('<p>no links</p>', 'https://a.in/', 'homzrealtor.com').found).toBe(false);
  });

  it('marks each page live, gone or unreachable, least recently checked first', async () => {
    const pages: Record<string, { status: number; body: string }> = {
      'https://blog.punepost.in/best-areas': { status: 200, body: '<a href="https://homzrealtor.com/wakad" rel="nofollow">Wakad</a>' },
      'https://forum.example.org/t/1': { status: 404, body: '' },
      'https://news.example.com/pune': { status: 200, body: '<p>link removed</p>' },
      'https://dir.example.net/': { status: 200, body: '<a href="https://homzrealtor.com/">HomzRealtor</a>' },
    };
    sourceDeps.fetchPage = async (url: string) => {
      const p = pages[url];
      if (!p) throw new Error('unreachable');
      return { url, finalUrl: url, status: p.status, headers: {}, contentType: 'text/html', body: p.body, bytes: p.body.length, redirectChain: [] };
    };
    const r = await request(app).post('/api/v1/backlinks/verify').send({ target: 'homzrealtor.com' });
    expect(r.body).toEqual({ checked: 4, live: 2, gone: 2, error: 0 });
    const live = await request(app).get('/api/v1/backlinks/links').query({ target: 'homzrealtor.com', status: 'live' });
    expect(live.body.links.map((l: { sourceUrl: string; rel: string }) => [l.sourceUrl, l.rel]).sort()).toEqual([
      // known from Search Console and from Bing (two of our pages): one fetch, both rows updated
      ['https://blog.punepost.in/best-areas', 'nofollow'],
      ['https://blog.punepost.in/best-areas', 'nofollow'],
      ['https://dir.example.net/', 'follow'],
    ]);
    // gone links are not checked again
    expect((await request(app).post('/api/v1/backlinks/verify').send({})).body.checked).toBe(2);
  });
});

describe('status and access', () => {
  it('reports sources, what is held and the last runs', async () => {
    const r = await request(app).get('/api/v1/backlinks/status');
    expect(r.body.sources.find((s: { name: string }) => s.name === 'bing')).toMatchObject({ configured: true, lastRun: expect.any(Object) });
    expect(r.body.held.rankedDomains).toBeGreaterThan(5);
  });

  it("the monthly job's routes need a key or the workflow's own GitHub token", async () => {
    config.auth.apiKeys = ['secret-key'];
    expect((await request(app).get('/api/v1/backlinks/workflow/settings')).status).toBe(401);
    expect((await request(app).get('/api/v1/backlinks/workflow/settings').set('authorization', 'Bearer a.b.c')).status).toBe(401);
    expect((await request(app).get('/api/v1/backlinks/settings')).status).toBe(401);
    const ok = await request(app).get('/api/v1/backlinks/workflow/settings').set('x-api-key', 'secret-key');
    expect(ok.status).toBe(200);
    expect(ok.body.competitors).toContain('99acres.com');
    config.auth.apiKeys = prev.keys;
  });
});
