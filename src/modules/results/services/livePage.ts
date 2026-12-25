import * as cheerio from 'cheerio';
import { safeFetch } from '../../scraper/utils/safeHttp';
import type { PageExpect } from '../engine/entry';

/** One look at a live page: does it show what was merged? */
export interface LiveCheck {
  ok: boolean;
  status: number | null;
  title: string | null;
  problems: string[];
  /** the site refused to show the page to RankPilot, which says nothing about the change */
  blocked: boolean;
}

/** Replaceable in tests so nothing contacts the network. */
export const liveDeps = {
  fetch: async (url: string): Promise<{ status: number; finalUrl: string; body: string }> => {
    const r = await safeFetch(url, { accept: 'text/html', headers: { 'cache-control': 'no-cache' } });
    return { status: r.status, finalUrl: r.finalUrl, body: r.body };
  },
};

const clean = (s: string | null | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim();
/** Bold words and links split a sentence into pieces, so added text is compared without spaces. */
const bare = (s: string): string => s.replace(/\s+/g, '').toLowerCase();
const path = (u: string): string => new URL(u).pathname.replace(/\/+$/, '').toLowerCase() || '/';

export async function checkLivePage(url: string, x: PageExpect): Promise<LiveCheck> {
  let r: Awaited<ReturnType<typeof liveDeps.fetch>>;
  try {
    r = await liveDeps.fetch(url);
  } catch (e) {
    return { ok: false, status: null, title: null, problems: [`The page did not answer (${(e as Error).message.slice(0, 120)}).`], blocked: true };
  }
  if ([401, 403, 429].includes(r.status)) return { ok: false, status: r.status, title: null, problems: [`The site refused to show the page to RankPilot (${r.status}).`], blocked: true };
  if (r.status !== 200) return { ok: false, status: r.status, title: null, problems: [`The page answers ${r.status}.`], blocked: r.status >= 500 };
  if (path(r.finalUrl) !== path(url)) return { ok: false, status: r.status, title: null, problems: [`The page sends visitors to ${path(r.finalUrl)}.`], blocked: false };
  const $ = cheerio.load(r.body);
  const title = clean($('head > title').first().text()) || clean($('title').first().text()) || null;
  const description = clean($('meta[name="description"]').attr('content')) || null;
  $('script, style, noscript, template').remove();
  const text = bare($('body').text());
  const problems: string[] = [];
  if (x.title !== undefined && title !== clean(x.title)) problems.push(`The title is still "${title ?? ''}".`);
  if (x.titleIncludes && !clean(title).includes(clean(x.titleIncludes))) problems.push(`The title "${title ?? ''}" does not hold "${x.titleIncludes}".`);
  if (x.description !== undefined && description !== clean(x.description)) problems.push(`The description is still "${(description ?? '').slice(0, 160)}".`);
  if (x.descriptionIncludes && !clean(description).includes(clean(x.descriptionIncludes))) problems.push(`The description does not hold "${x.descriptionIncludes}".`);
  for (const t of x.text ?? []) if (!text.includes(bare(t))) problems.push(`The text "${t.slice(0, 80)}" is not on the page.`);
  return { ok: !problems.length, status: r.status, title, problems, blocked: false };
}
