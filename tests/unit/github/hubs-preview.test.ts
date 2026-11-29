import { afterEach, describe, expect, it } from 'vitest';
import { config } from '../../../src/config';
import { HELPER_SOURCE, HOMZ_PATCHES, LINKS_SOURCE, emptyHubData, entryFromSpec, serializeHubs } from '../../../src/modules/github/editor/hubs';
import { syntaxProblem } from '../../../src/modules/github/editor/overrides';
import { expectationsFromOverrides, isAllowedPreviewUrl, previewDeps, verifyPreview } from '../../../src/modules/github/services/previewService';
import { hubSpec, normalizeFacets, baseLexicon } from '../../../src/modules/site-model/adapters/homzrealtor/grammar';
import { parseQuery } from '../../../src/modules/site-model/engine/queryParser';

// the exact lines the hook anchors on, as they are in HomzRealtor (a793fd7)
const FILES: Record<string, string> = {
  'lib/listings/facets.ts': `import type { RawHomzProperty } from "@/lib/scraping/homzbackend";\nimport { filterProperties } from "./filters";\n\nexport function resolveFacet(category: PropertyCategory, slug: string): FacetDef | undefined {\n  return staticFacetsFor(category)[slug] ?? resolveLocationHub(category, slug);\n}\n`,
  'app/sitemap.ts': `import { MetadataRoute } from 'next'\nimport { filterProperties } from '@/lib/listings/filters'\n\nconst x = [\n    ...buildLocationHubs(properties, category),\n    ...buildLocalityFloorHubs(properties, category),\n  ]\n`,
  'components/PropertyListing/FacetedListingPage.tsx': `import { notFound } from "next/navigation";\n\nexport default async function F() {\n  const postings = 3;\n  const totalPages = Math.max(1, Math.ceil(filtered.length / LISTING_PAGE_SIZE));\n  return null;\n}\n`,
  'app/buy-property/[city]/[slug]/page.tsx': `import FacetedListingPage from "@/components/PropertyListing/FacetedListingPage";\n\nconst Page = async (props: PageParams) => {\n  const { city, slug } = await props.params;\n  if (facet) {\n    return <FacetedListingPage facet={facet} pageNum={1} category="Sale" />;\n  }\n  return DetailPage(props);\n};\nexport default Page;\n`,
  'app/rent-property/[city]/[slug]/page.tsx': `import FacetedListingPage from "@/components/PropertyListing/FacetedListingPage";\n\nconst Page = async (props: PageParams) => {\n  const { city, slug } = await props.params;\n  if (facet) {\n    return <FacetedListingPage facet={facet} pageNum={1} category="Rent" />;\n  }\n  return DetailPage(props);\n};\nexport default Page;\n`,
};

describe('the hub hook for a data-driven site', () => {
  it('edits each file on its one anchor line, adds the import, and is idempotent', async () => {
    for (const p of HOMZ_PATCHES) {
      const src = FILES[p.path]!;
      const out = p.apply(src)!;
      expect(out, p.path).not.toBeNull();
      expect(out).not.toBe(src);
      expect(await syntaxProblem(p.path, out)).toBeNull();
      expect(p.apply(out)).toBe(out); // a second run changes nothing
    }
    expect(HOMZ_PATCHES[0]!.apply(FILES['lib/listings/facets.ts']!)).toContain('?? resolveLocationHub(category, slug) ?? rankpilotHub(category, slug);');
    expect(HOMZ_PATCHES[0]!.apply(FILES['lib/listings/facets.ts']!)).toContain('import { rankpilotHub } from "@/lib/rankpilot/hubs";');
    expect(HOMZ_PATCHES[2]!.apply(FILES['components/PropertyListing/FacetedListingPage.tsx']!)).toContain('if (isRankpilotHub(facet) && postings < RANKPILOT_MIN_LISTINGS) notFound();');
  });
  it('does not guess when the site changed: a missing anchor is left for a developer', () => {
    expect(HOMZ_PATCHES[0]!.apply('export function resolveFacet() { return undefined; }')).toBeNull();
  });
  it('ships helper files that parse', async () => {
    expect(await syntaxProblem('lib/rankpilot/hubs.ts', HELPER_SOURCE)).toBeNull();
    expect(await syntaxProblem('lib/rankpilot/HubLinks.tsx', LINKS_SOURCE)).toBeNull();
    expect(HELPER_SOURCE).toContain('export function rankpilotHub(');
    expect(HELPER_SOURCE).toContain('RANKPILOT_MIN_LISTINGS = 8');
  });
  it('writes hubs as reviewable data with their evidence', () => {
    const spec = hubSpec(normalizeFacets(parseQuery('ready to move flats in sector 65', baseLexicon()).facets, 'sale'))!;
    const d = emptyHubData();
    d.hubs.push(entryFromSpec(spec, { impressions: 160, listings: 40, proposedAt: '2026-11-29', queries: ['ready to move flats in sector 65'] }));
    const json = JSON.parse(serializeHubs(d));
    expect(json).toEqual({ version: 1, hubs: [{ category: 'Sale', slug: 'ready-to-move-flats-in-sector-65', label: 'Ready to Move Flats for Sale in Sector 65, Gurgaon', description: expect.stringContaining('for sale in Sector 65, Gurgaon'), filters: { possession: 'ready-to-move', sector: '65' }, parent: 'sector-65', evidence: { impressions: 160, listings: 40, proposedAt: '2026-11-29', queries: ['ready to move flats in sector 65'] } }] });
  });
});

describe('preview verification', () => {
  const realFetch = previewDeps.fetch;
  const secret = config.preview.bypassSecret;
  afterEach(() => {
    previewDeps.fetch = realFetch;
    config.preview.bypassSecret = secret;
  });
  const page = (title: string, description: string) => `<html><head><title>${title}</title><meta name="description" content="${description}"></head><body></body></html>`;

  it('opens only https preview hosts on the allowed list', () => {
    expect(isAllowedPreviewUrl('https://homzrealtor-git-x-team.vercel.app')).toBe(true);
    expect(isAllowedPreviewUrl('http://homzrealtor-git-x.vercel.app')).toBe(false);
    expect(isAllowedPreviewUrl('https://evil.example.com')).toBe(false);
    expect(isAllowedPreviewUrl('https://vercel.app.evil.com')).toBe(false);
  });
  it('passes when every page shows the expected title and description, and sends the bypass secret only there', async () => {
    config.preview.bypassSecret = 'bypass-1';
    const seen: { url: string; secret: string | null }[] = [];
    previewDeps.fetch = async (url: string, init: RequestInit) => {
      seen.push({ url, secret: (init.headers as Record<string, string>)['x-vercel-protection-bypass'] ?? null });
      return new Response(page('Sector 21 Gurgaon projects | Pin Code | HomzRealtor', 'Sector 21. Pin code 122016.'), { status: 200 });
    };
    const x = expectationsFromOverrides({ '/sectors/sector-21': { titleAppend: '| Pin Code', description: 'Sector 21. Pin code 122016.' } }, ' | HomzRealtor');
    const r = await verifyPreview('https://site-git-x.vercel.app', x);
    expect(r.status).toBe('passed');
    expect(seen).toEqual([{ url: 'https://site-git-x.vercel.app/sectors/sector-21', secret: 'bypass-1' }]);
  });
  it('fails on a wrong title, and is "unavailable" (not passed) when the preview refuses access', async () => {
    previewDeps.fetch = async () => new Response(page('Old title | HomzRealtor', 'x'), { status: 200 });
    const failed = await verifyPreview('https://site-git-x.vercel.app', expectationsFromOverrides({ '/a': { title: 'New title' } }, ' | HomzRealtor'));
    expect(failed.status).toBe('failed');
    expect(failed.note).toMatch(/expected "New title \| HomzRealtor"/);
    previewDeps.fetch = async () => new Response('denied', { status: 401 });
    const denied = await verifyPreview('https://site-git-x.vercel.app', [{ path: '/a', title: 'New title' }]);
    expect(denied.status).toBe('unavailable');
    expect(denied.note).toMatch(/SITE_PREVIEW_BYPASS_SECRET/);
  });
  it('never follows a redirect off the preview host', async () => {
    previewDeps.fetch = async () => new Response('', { status: 302, headers: { location: 'https://evil.example.com/steal' } });
    const r = await verifyPreview('https://site-git-x.vercel.app', [{ path: '/a' }]);
    expect(r.status).toBe('unavailable');
    expect(r.pages[0]!.problems[0]).toMatch(/redirected away/);
  });
});
