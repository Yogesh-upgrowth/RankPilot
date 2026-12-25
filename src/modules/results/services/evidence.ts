import { pathKey } from '../../github/editor/overrides';
import { latestSnapshot } from '../../search-console/services/gscService';

interface SnapPage {
  url: string;
  clicks: number;
  impressions: number;
  position: number;
  queries?: { query: string; clicks: number; impressions: number; position: number }[];
}

const n = (x: number) => Math.round(x).toLocaleString('en-US');

/** One plain sentence of Search Console facts about a page, for the reviewer. Null when Google showed it to nobody. */
export function evidenceLine(p: SnapPage, days: number): string | null {
  if (!p.impressions) return null;
  const top = [...(p.queries ?? [])].sort((a, b) => b.impressions - a.impressions)[0];
  const search = top ? ` Most shown for "${top.query}" (position ${top.position.toFixed(1)}).` : '';
  return `Shown ${n(p.impressions)} times in Google in ${days} days, clicked ${n(p.clicks)} ${Math.round(p.clicks) === 1 ? 'time' : 'times'}, average position ${p.position.toFixed(1)}.${search}`;
}

/** What Search Console said about each page last time it was read: path -> sentence. Pages without data are left out. */
export async function pageEvidence(siteUrl: string, urls: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const s = await latestSnapshot(siteUrl).catch(() => null);
  if (!s) return out;
  const by = new Map(((s.pages ?? []) as SnapPage[]).map((p) => [pathKey(p.url), p]));
  for (const u of urls) {
    const p = by.get(pathKey(u));
    const line = p ? evidenceLine(p, Number(s.days) || 28) : null;
    if (line) out.set(pathKey(u), line);
  }
  return out;
}
