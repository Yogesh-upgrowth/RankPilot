import { spread, type Spread } from '../verification/better';
import { ExpertPage, type LeanDoc } from './models';

/** What people type to find each of these pages, the main search first, as the study of the site knows it. */
export async function searchesOf(urls: string[]): Promise<(url: string) => string[]> {
  const rows = urls.length ? ((await ExpertPage.find({ url: { $in: [...new Set(urls)] } }, { url: 1, 'focus.query': 1, 'focus.searches': 1, wanted: 1 }).lean()) as LeanDoc[]) : [];
  const by = new Map(rows.map((r) => [r.url as string, [...new Set([r.focus?.query, ...(r.focus?.searches ?? []), ...(r.wanted ?? [])].filter(Boolean) as string[])]]));
  return (url) => by.get(url) ?? [];
}

/** How the names of the site's pages are made up; `urls` stand in while the site has not been studied. */
export async function siteSpread(siteUrl: string, urls: string[] = []): Promise<Spread> {
  const rows = (await ExpertPage.find({ siteUrl }, { _id: 0, url: 1 }).lean()) as LeanDoc[];
  return spread(rows.length ? rows.map((r) => r.url as string) : urls);
}
