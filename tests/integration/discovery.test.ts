import fs from 'node:fs';
import mongoose from 'mongoose';
import { MongoMemoryServer } from 'mongodb-memory-server';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const MONGOD = process.env.MONGOD_PATH ?? 'C:/Program Files/MongoDB/Server/8.2/bin/mongod.exe';
if (fs.existsSync(MONGOD)) process.env.MONGOMS_SYSTEM_BINARY = MONGOD;

/**
 * Looking past the pages Search Console shows, end to end: the continuous URL inventory (sitemaps, URL Inspection,
 * buckets by template), the opportunity backlog (a new listing hub from demand x supply x coverage, inventory work
 * items), and the new-page publish path as a dry run against the website's repository. Google, the listings feed and
 * GitHub are fakes; MongoDB and every engine are real.
 */
const H = 'https://www.homzrealtor.com';
const SITE = 'sc-domain:homzrealtor.com';

vi.mock('../../src/modules/site-model/adapters/homzrealtor/feed', async (orig) => ({
  ...(await orig<any>()),
  loadProjects: async () => [],
  loadSupply: async (category: 'sale' | 'rent') =>
    category === 'sale'
      ? [
          ...Array.from({ length: 30 }, () => ({ s: '65', c: 'golf-course-extension-road', l: null, b: 3, p: 2.2e7, st: 'Ready to Move', t: 'apartment', f: null })),
          ...Array.from({ length: 90 }, () => ({ s: '65', c: 'golf-course-extension-road', l: null, b: 3, p: 3.1e7, st: 'Under Construction', t: 'apartment', f: null })),
        ]
      : [],
}));

const FILES: Record<string, string> = {
  'lib/listings/facets.ts': 'export function resolveFacet(category: PropertyCategory, slug: string): FacetDef | undefined {\n  return staticFacetsFor(category)[slug] ?? resolveLocationHub(category, slug);\n}\n',
  'app/sitemap.ts': "import { MetadataRoute } from 'next'\nconst x = [\n    ...buildLocalityFloorHubs(properties, category),\n]\n",
  'components/PropertyListing/FacetedListingPage.tsx': 'import { notFound } from "next/navigation";\nexport default async function F() {\n  const postings = 1;\n  const totalPages = Math.max(1, Math.ceil(filtered.length / LISTING_PAGE_SIZE));\n  return null;\n}\n',
  'app/buy-property/[city]/[slug]/page.tsx': 'const Page = async (props: PageParams) => {\n  const { city, slug } = await props.params;\n  if (facet) {\n    return <FacetedListingPage facet={facet} pageNum={1} category="Sale" />;\n  }\n  return null;\n};\nexport default Page;\n',
};
vi.mock('../../src/modules/github/services/repoService', async (orig) => ({
  ...(await orig<any>()),
  listRepos: async () => [{ fullName: 'acme/homz', defaultBranch: 'main', private: true }],
  listFiles: async () => ({ paths: Object.keys(FILES), truncated: false }),
  readFile: async (_i: number, _r: string, p: string) => {
    if (!(p in FILES)) throw new Error('not found');
    return FILES[p]!;
  },
}));

import { createApp } from '../../src/app';
import { config } from '../../src/config';
import { GoogleSearchConsoleClient, gscRuntime, type GscRow, type UrlInspection } from '../../src/modules/search-console/client/googleClient';
import { GscSnapshot } from '../../src/modules/search-console/models';
import { SeoLoop } from '../../src/modules/seo-loop/models';
import { refreshOpportunities } from '../../src/modules/opportunities/services/opportunityService';
import { inventoryDeps } from '../../src/modules/url-inventory/services/inventoryService';
import { refreshInventory, siteInventoryDeps } from '../../src/modules/url-inventory/services/siteInventoryService';
import { connectMongo, disconnectMongo } from '../../src/shared/database';

const UNITS = Array.from({ length: 8 }, (_, i) => `${H}/buy-property/gurgaon/unit-${i}`);
const HUBS = [`${H}/buy-property/gurgaon/sector-65`, `${H}/buy-property/gurgaon/3-bhk-in-sector-65`];

class FakeClient extends GoogleSearchConsoleClient {
  override async accessToken() {
    return 'at';
  }
  override async listSitemaps() {
    return [`${H}/sitemap.xml`];
  }
  override async inspectUrl(_t: string, _s: string, url: string): Promise<UrlInspection> {
    const base = { verdict: null, indexingState: null, robotsTxtState: null, pageFetchState: 'SUCCESSFUL', googleCanonical: url, userCanonical: url, lastCrawlTime: null };
    if (HUBS.includes(url)) return { ...base, verdict: 'PASS', coverageState: 'Submitted and indexed' };
    if (url.endsWith('unit-0')) return { ...base, coverageState: 'Excluded by ‘noindex’ tag', indexingState: 'BLOCKED_BY_META_TAG' };
    return { ...base, coverageState: 'Discovered - currently not indexed' };
  }
  override async query(_t: string, _s: string, b: { dimensions: string[] }): Promise<GscRow[]> {
    if (b.dimensions[0] === 'query') {
      return [
        { keys: ['ready to move flats in sector 65 gurgaon', HUBS[0]!], clicks: 1, impressions: 180, ctr: 0.005, position: 12 },
        { keys: ['sector 65 ready to move flats', HUBS[0]!], clicks: 0, impressions: 60, ctr: 0, position: 15 },
        { keys: ['3 bhk flats in sector 65', HUBS[1]!], clicks: 20, impressions: 400, ctr: 0.05, position: 5 },
        { keys: ['homzrealtor sector 65', HUBS[0]!], clicks: 30, impressions: 90, ctr: 0.3, position: 1 },
      ];
    }
    return HUBS.map((u) => ({ keys: [u], clicks: 10, impressions: 500, ctr: 0.02, position: 6 }));
  }
}

const app = createApp();
let mongod: MongoMemoryServer;
const prev = { refresh: config.research.google.refreshToken, fetchText: inventoryDeps.fetchText, pause: siteInventoryDeps.pauseMs, sitemapPause: inventoryDeps.sitemapPauseMs };

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await connectMongo(mongod.getUri('rankpilot_discovery_test'));
  await Promise.all(Object.values(mongoose.models).map((m) => m.init()));
  config.auth.rateLimitMax = 0;
  config.research.google.refreshToken = 'rt';
  gscRuntime.client = new FakeClient();
  inventoryDeps.fetchText = async () => `<?xml version="1.0"?><urlset>${[...HUBS, ...UNITS].map((u) => `<url><loc>${u}</loc></url>`).join('')}</urlset>`;
  Object.assign(inventoryDeps, { sitemapPauseMs: 0 });
  siteInventoryDeps.pauseMs = 0;
  await GscSnapshot.create({ siteUrl: SITE, startDate: '2026-10-01', endDate: '2026-10-28', days: 28, pages: HUBS.map((u) => ({ url: u, clicks: 10, impressions: 500, ctr: 0.02, position: 6, prev: null, queries: [] })), totals: { pages: 2, clicks: 20, impressions: 1000 } });
  await SeoLoop.create({ siteUrl: SITE, enabled: false, github: { installationId: 1, repo: 'acme/homz', base: 'main' } });
});
afterAll(async () => {
  config.research.google.refreshToken = prev.refresh;
  inventoryDeps.fetchText = prev.fetchText;
  inventoryDeps.sitemapPauseMs = prev.sitemapPause;
  siteInventoryDeps.pauseMs = prev.pause;
  await disconnectMongo();
  await mongod?.stop();
});

describe('URL inventory, opportunities and the new-page publish path', () => {
  it('keeps a per-URL inventory with buckets by template, inside the daily inspection budget', async () => {
    const r = await refreshInventory(SITE, Date.now() + 120_000);
    expect(r).toMatchObject({ collected: true, inspected: 10, quotaHit: false });
    const s = (await request(app).get('/api/v1/url-inventory/site').query({ siteUrl: SITE }).expect(200)).body;
    expect(s.summary).toMatchObject({ total: 10, inspected: 10, A: 2, C: 1, D: 7 });
    expect(s.summary.templates.find((t: any) => t.template === '/buy-property/gurgaon/*')).toMatchObject({ total: 10, D: 7, C: 1 });
    expect(s.quota.used).toBe(10);
    const d = (await request(app).get('/api/v1/url-inventory/site/pages').query({ siteUrl: SITE, bucket: 'D' }).expect(200)).body;
    expect(d.total).toBe(7);
    expect(d.pages[0].reason).toMatch(/not crawled it yet|discovered/i);
  });

  it('builds the backlog: one new hub from demand and supply, and inventory work items by template', async () => {
    const sum = await refreshOpportunities(SITE);
    expect(sum).toMatchObject({ adapter: 'homzrealtor', newPages: 1 });
    const list = (await request(app).get('/api/v1/opportunities').query({ siteUrl: SITE }).expect(200)).body;
    const hub = list.opportunities.find((o: any) => o.kind === 'new_page');
    expect(hub).toMatchObject({ status: 'open', url: '/buy-property/gurgaon/ready-to-move-flats-in-sector-65', spec: { slug: 'ready-to-move-flats-in-sector-65', parent: 'sector-65', filters: { sector: '65', possession: 'ready-to-move' } } });
    expect(hub.evidence).toMatchObject({ supply: 30, parentSupply: 120 });
    expect(hub.evidence.demand.exact).toBe(240);
    expect(list.opportunities.map((o: any) => o.kind)).toEqual(expect.arrayContaining(['technical', 'indexing']));
    // the existing 3 BHK hub is coverage, not an opportunity, and the brand search is ignored
    expect(list.opportunities.some((o: any) => /3-bhk/.test(o.url ?? ''))).toBe(false);
    // a second refresh updates, never duplicates
    await refreshOpportunities(SITE);
    const again = (await request(app).get('/api/v1/opportunities').query({ siteUrl: SITE }).expect(200)).body;
    expect(again.opportunities.filter((o: any) => o.kind === 'new_page')).toHaveLength(1);
    const brief = await request(app).get(`/api/v1/opportunities/${hub.id}/brief`).expect(200);
    expect(brief.text).toContain('ready to move flats in sector 65 gurgaon');
    expect(brief.text).toMatch(/Never type a figure/);
  });

  it('publishes accepted hubs as data, installing the hook once (dry run here); never other kinds', async () => {
    const list = (await request(app).get('/api/v1/opportunities').query({ siteUrl: SITE }).expect(200)).body;
    const hub = list.opportunities.find((o: any) => o.kind === 'new_page');
    const tech = list.opportunities.find((o: any) => o.kind === 'technical');
    await request(app).post(`/api/v1/opportunities/${tech.id}/decision`).send({ decision: 'accepted' }).expect(422);
    await request(app).post(`/api/v1/opportunities/${hub.id}/decision`).send({ decision: 'accepted' }).expect(200);
    const r = (await request(app).post('/api/v1/opportunities/publish').send({ siteUrl: SITE, dryRun: true }).expect(200)).body;
    expect(r).toMatchObject({ dryRun: true, install: true, added: ['ready-to-move-flats-in-sector-65'], pullRequest: null });
    expect(r.files).toEqual(expect.arrayContaining(['lib/rankpilot/hubs.ts', 'lib/rankpilot/HubLinks.tsx', 'lib/listings/facets.ts', 'app/sitemap.ts', 'components/PropertyListing/FacetedListingPage.tsx', 'app/buy-property/[city]/[slug]/page.tsx', 'lib/rankpilot/hubs.json']));
    // the rent route is not in this repository: listed for a developer, not guessed at
    expect(r.manualSteps.join(' ')).toMatch(/rent-property/);
  });
});
