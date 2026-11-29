import type { HubSpec } from '../../site-model/adapters/types';
import { addImport } from './overrides';

/**
 * The publish path for new pages on a data-driven site. A listing hub is data, not code: RankPilot writes its
 * definition (slug, label, description, filters) to `lib/rankpilot/hubs.json`, and the site renders it with its own
 * hub template, its own computed figures and its own inventory floor. The first pull request installs a small,
 * reviewable hook (once); after that, every new hub is a one-file data change.
 *
 * The hook (for HomzRealtor, at a793fd7):
 *   lib/rankpilot/hubs.ts        reads and validates hubs.json; resolves a hub by slug; lists hubs with inventory
 *   lib/rankpilot/HubLinks.tsx   links a hub to its parent and its parent down to it (only hubs that are live)
 *   lib/listings/facets.ts       resolveFacet falls back to RankPilot hubs (the site's own facets always win)
 *   app/sitemap.ts               lists RankPilot hubs that clear the floor, like every other hub
 *   FacetedListingPage.tsx       a RankPilot hub 404s below the floor (it never takes the priority-sector exemption)
 *   the buy and rent [slug] routes show the links under the hub
 * Each edit is anchored on one exact line; an anchor that is missing (the site changed) is not guessed at: the step is
 * listed in the pull request for a developer instead.
 */

export const HUBS_DIR = 'lib/rankpilot';
export const HUBS_DATA = `${HUBS_DIR}/hubs.json`;
export const HUBS_HELPER = `${HUBS_DIR}/hubs.ts`;
export const HUBS_LINKS = `${HUBS_DIR}/HubLinks.tsx`;
export const HUBS_VERSION_MARK = 'RankPilot hubs helper v1';

export interface HubEntry {
  category: 'Sale' | 'Rent';
  slug: string;
  label: string;
  description: string;
  filters: Record<string, string>;
  parent: string | null;
  /** why it exists: evidence at the time it was proposed (kept with the data for reviewers) */
  evidence: { impressions: number; listings: number; proposedAt: string; queries: string[] };
}

export interface HubData {
  version: 1;
  hubs: HubEntry[];
}

export const emptyHubData = (): HubData => ({ version: 1, hubs: [] });

export const serializeHubs = (d: HubData) => `${JSON.stringify({ version: 1, hubs: [...d.hubs].sort((a, b) => a.category.localeCompare(b.category) || a.slug.localeCompare(b.slug)) }, null, 2)}\n`;

export function entryFromSpec(spec: HubSpec, evidence: HubEntry['evidence']): HubEntry {
  const filters: Record<string, string> = {};
  for (const [k, v] of Object.entries(spec.filters)) if (typeof v === 'string' && v) filters[k] = v;
  return { category: spec.category, slug: spec.slug, label: spec.label, description: spec.description, filters, parent: spec.parent, evidence };
}

export const HELPER_SOURCE = `// Added by RankPilot (${HUBS_VERSION_MARK}). Listing hubs people search for, proposed from Search Console demand and
// the live inventory, and approved by a person in a pull request. They are listed in ./hubs.json (data only).
//
// A hub here is an ordinary FacetDef: the site's own hub template renders it, with its own computed figures. It never
// overrides a facet the site defines itself (resolveFacet tries the site's facets first), it 404s below the same
// inventory floor as every derived hub, and the sitemap lists it only above that floor.
// To remove a hub, delete its entry from hubs.json.
import data from "./hubs.json";
import type { FacetDef } from "@/lib/listings/facets";
import { filterProperties, type PropertyCategory } from "@/lib/listings/filters";
import type { RawHomzProperty } from "@/lib/scraping/homzbackend";

/** Same floor as MIN_HUB_LISTINGS in lib/listings/facets.ts. */
export const RANKPILOT_MIN_LISTINGS = 8;

type Hub = { category: "Sale" | "Rent"; slug: string; label: string; description: string; filters: Record<string, string>; parent?: string | null };

const FILTER_KEYS = new Set(["sector", "corridor", "locality", "bedrooms", "budget", "possession", "propertyType", "furnishing"]);
const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+){1,14}$/;
const PLAIN = /^[^<>{}\`]{8,200}$/;

function valid(h: unknown): h is Hub {
  const x = h as Hub;
  return Boolean(
    x && (x.category === "Sale" || x.category === "Rent") && SLUG.test(x.slug) && PLAIN.test(x.label) && PLAIN.test(x.description) &&
    x.filters && typeof x.filters === "object" && Object.keys(x.filters).length > 0 &&
    Object.entries(x.filters).every(([k, v]) => FILTER_KEYS.has(k) && typeof v === "string" && /^[A-Za-z0-9_-]{1,40}$/.test(v)),
  );
}

const HUBS: Hub[] = (((data as { hubs?: unknown[] }).hubs ?? []) as unknown[]).filter(valid);

export type RankpilotFacet = FacetDef & { rankpilot: true; parent: string | null };

const toFacet = (h: Hub): RankpilotFacet => ({ slug: h.slug, label: h.label, description: h.description, filters: h.filters as FacetDef["filters"], rankpilot: true, parent: h.parent ?? null });

export function isRankpilotHub(f: unknown): f is RankpilotFacet {
  return Boolean(f && (f as { rankpilot?: boolean }).rankpilot);
}

/** The RankPilot hub with this slug, or undefined. Pattern-free: only hubs listed in hubs.json exist. */
export function rankpilotHub(category: PropertyCategory, slug: string): RankpilotFacet | undefined {
  const h = HUBS.find((x) => x.category === category && x.slug === slug);
  return h ? toFacet(h) : undefined;
}

/** RankPilot hubs of a category that clear the inventory floor, most populated first (for the sitemap). */
export function rankpilotHubsWithInventory(properties: RawHomzProperty[], category: PropertyCategory): { facet: FacetDef; count: number }[] {
  return HUBS.filter((h) => h.category === category)
    .map((h) => ({ facet: toFacet(h) as FacetDef, count: filterProperties(properties, h.filters as FacetDef["filters"], category).length }))
    .filter((x) => x.count >= RANKPILOT_MIN_LISTINGS)
    .sort((a, b) => b.count - a.count);
}

/** Hubs that narrow this page, and the page a hub narrows. */
export function rankpilotRelations(category: PropertyCategory, slug: string): { children: Hub[]; parent: Hub | null; parentSlug: string | null } {
  const own = HUBS.find((x) => x.category === category && x.slug === slug);
  return { children: HUBS.filter((x) => x.category === category && x.parent === slug), parent: own?.parent ? HUBS.find((x) => x.category === category && x.slug === own.parent) ?? null : null, parentSlug: own?.parent ?? null };
}
`;

export const LINKS_SOURCE = `// Added by RankPilot (${HUBS_VERSION_MARK}). Links between a page and the RankPilot hubs that narrow it, so a new hub is
// reachable from its parent (and links back up). Only hubs with live inventory are linked: never a page that 404s.
import Link from "next/link";
import { getSegment } from "@/lib/listings/segmentCache";
import { filterProperties, type PropertyCategory } from "@/lib/listings/filters";
import { propertySegment } from "@/lib/scraping/homzbackend";
import type { FacetDef } from "@/lib/listings/facets";
import { RANKPILOT_MIN_LISTINGS, rankpilotRelations } from "./hubs";

export async function RankpilotHubLinks({ category, slug }: { category: PropertyCategory; slug: string }) {
  const { children, parentSlug } = rankpilotRelations(category, slug);
  if (!children.length && !parentSlug) return null;
  const base = category === "Rent" ? "rent-property" : "buy-property";
  const all = children.length ? await getSegment(propertySegment("ggn", category)).catch(() => []) : [];
  const live = children.filter((h) => filterProperties(all, h.filters as FacetDef["filters"], category).length >= RANKPILOT_MIN_LISTINGS);
  if (!live.length && !parentSlug) return null;
  return (
    <nav aria-label="Related listings" data-rankpilot="hub-links" className="mx-auto max-w-7xl px-4 py-6">
      {live.length > 0 && (
        <>
          <h2 className="text-lg font-semibold">Narrow your search</h2>
          <ul className="mt-2 flex flex-wrap gap-2">
            {live.map((h) => (
              <li key={h.slug}>
                <Link className="underline" href={\`/\${base}/gurgaon/\${h.slug}\`}>{h.label}</Link>
              </li>
            ))}
          </ul>
        </>
      )}
      {parentSlug && (
        <p className="mt-3">
          <Link className="underline" href={\`/\${base}/gurgaon/\${parentSlug}\`}>See all listings this page narrows</Link>
        </p>
      )}
    </nav>
  );
}
`;

export interface Patch {
  path: string;
  /** what the step does, for the pull request */
  what: string;
  apply(src: string): string | null;
}

const once = (src: string, anchor: string) => src.split(anchor).length === 2;

/** The edits that install the hook in HomzRealtor. Each returns null when its anchor is not exactly once in the file. */
export const HOMZ_PATCHES: Patch[] = [
  {
    path: 'lib/listings/facets.ts',
    what: 'resolveFacet falls back to RankPilot hubs after the site\'s own facets and location hubs.',
    apply(src) {
      const anchor = 'return staticFacetsFor(category)[slug] ?? resolveLocationHub(category, slug);';
      if (src.includes('rankpilotHub(category, slug)')) return src;
      if (!once(src, anchor)) return null;
      return addImport(src.replace(anchor, 'return staticFacetsFor(category)[slug] ?? resolveLocationHub(category, slug) ?? rankpilotHub(category, slug);'), 'import { rankpilotHub } from "@/lib/rankpilot/hubs";');
    },
  },
  {
    path: 'app/sitemap.ts',
    what: 'The sitemap lists RankPilot hubs that clear the inventory floor, with the other hubs.',
    apply(src) {
      const anchor = '    ...buildLocalityFloorHubs(properties, category),';
      if (src.includes('rankpilotHubsWithInventory(')) return src;
      if (!once(src, anchor)) return null;
      return addImport(src.replace(anchor, `${anchor}\n    // RankPilot hubs (lib/rankpilot/hubs.json), at the same floor as the route.\n    ...rankpilotHubsWithInventory(properties, category),`), "import { rankpilotHubsWithInventory } from '@/lib/rankpilot/hubs'");
    },
  },
  {
    path: 'components/PropertyListing/FacetedListingPage.tsx',
    what: 'A RankPilot hub 404s below the inventory floor (it never takes the priority-sector exemption).',
    apply(src) {
      const anchor = '  const totalPages = Math.max(1, Math.ceil(filtered.length / LISTING_PAGE_SIZE));';
      if (src.includes('isRankpilotHub(facet)')) return src;
      if (!once(src, anchor)) return null;
      return addImport(src.replace(anchor, `  // RankPilot hubs exist only above the floor, like every derived hub.\n  if (isRankpilotHub(facet) && postings < RANKPILOT_MIN_LISTINGS) notFound();\n\n${anchor}`), 'import { isRankpilotHub, RANKPILOT_MIN_LISTINGS } from "@/lib/rankpilot/hubs";');
    },
  },
  ...(['Sale', 'Rent'] as const).map((category): Patch => {
    const dir = category === 'Sale' ? 'buy-property' : 'rent-property';
    return {
      path: `app/${dir}/[city]/[slug]/page.tsx`,
      what: `The ${category === 'Sale' ? 'sale' : 'rent'} hub route shows links to the RankPilot hubs that narrow it (and back up).`,
      apply(src) {
        const anchor = `    return <FacetedListingPage facet={facet} pageNum={1} category="${category}" />;`;
        if (src.includes('RankpilotHubLinks')) return src;
        if (!once(src, anchor)) return null;
        return addImport(
          src.replace(anchor, `    return (\n      <>\n        <FacetedListingPage facet={facet} pageNum={1} category="${category}" />\n        <RankpilotHubLinks category="${category}" slug={slug} />\n      </>\n    );`),
          'import { RankpilotHubLinks } from "@/lib/rankpilot/HubLinks";',
        );
      },
    };
  }),
];
