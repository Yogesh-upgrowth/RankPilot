import { ExpertPage, type LeanDoc } from '../expert/models';
import { InventoryPage } from '../url-inventory/models';
import { belongs, spread, terms } from '../verification/better';

/**
 * The pages of the site a search is about, the closest and most viewed first. None means the site has no page for it yet:
 * then it needs one, instead of being pressed into the title of a page about something else.
 */
export async function pagesAbout(siteUrl: string, search: string, limit = 3): Promise<string[]> {
  let rows = (await ExpertPage.find({ siteUrl, verdict: { $nin: ['off', 'fix', 'merge'] } }, { _id: 0, url: 1, name: 1, impressions: 1 }).lean()) as unknown as { url: string; name?: string; impressions?: number }[];
  if (!rows.length) rows = ((await InventoryPage.find({ siteUrl }, { _id: 0, url: 1 }).limit(20_000).lean()) as unknown as LeanDoc[]).map((r) => ({ url: r.url as string }));
  const common = spread(rows.map((r) => r.url));
  const asked = new Set(terms(search));
  return rows
    .filter((r) => belongs(search, r.url, common, r.name || null))
    .map((r) => ({ url: r.url, close: new Set(terms(`${decodeURIComponent(new URL(r.url).pathname)} ${r.name ?? ''}`).filter((w) => asked.has(w))).size, views: r.impressions ?? 0 }))
    .sort((a, b) => b.close - a.close || b.views - a.views || a.url.length - b.url.length)
    .slice(0, limit)
    .map((r) => r.url);
}
