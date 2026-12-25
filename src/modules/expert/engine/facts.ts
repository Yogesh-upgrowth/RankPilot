import * as cheerio from 'cheerio';
import { covers } from './demand';
import type { PageRead } from './judge';

/**
 * What one page says, read the way search engines and AI answer engines first see it: the HTML as it is sent, without
 * running JavaScript (most AI search bots do not run it).
 */
export type Facts = Omit<PageRead, 'at' | 'status' | 'finalUrl' | 'twin' | 'linksIn'> & {
  /** fingerprint of the text: near-equal pages have near-equal fingerprints */
  sim: string | null;
  /** hashes of the pages of this site it links to */
  links: number[];
  /** the date of its last update, if it states one */
  updated: string | null;
  /** its own description, and the site's name */
  description: string;
  siteName: string;
};

export function hash(s: string, seed = 2166136261): number {
  let h = seed >>> 0;
  for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619) >>> 0;
  h ^= h >>> 15;
  return Math.imul(h, 2246822519) >>> 0;
}
/** One spelling per page: no protocol, www, hash or closing slash. */
export const pageKey = (url: string): string => url.replace(/^https?:\/\/(www\.)?/i, '').replace(/#.*$/, '').replace(/\/+$/, '');

export function simhash(words: string[]): string | null {
  if (words.length < 40) return null;
  const c = new Int32Array(64);
  for (let i = 0; i + 2 < words.length; i++) {
    const g = `${words[i]} ${words[i + 1]} ${words[i + 2]}`;
    const a = hash(g);
    const b = hash(g, 0x9747b28c);
    for (let k = 0; k < 32; k++) {
      c[k]! += (a >>> k) & 1 ? 1 : -1;
      c[32 + k]! += (b >>> k) & 1 ? 1 : -1;
    }
  }
  let out = '';
  for (let n = 0; n < 64; n += 4) out += ((c[n]! > 0 ? 8 : 0) + (c[n + 1]! > 0 ? 4 : 0) + (c[n + 2]! > 0 ? 2 : 0) + (c[n + 3]! > 0 ? 1 : 0)).toString(16);
  return out;
}
const BITS = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];
const distance = (a: string, b: string): number => {
  let d = 0;
  for (let i = 0; i < 16; i++) d += BITS[parseInt(a[i]!, 16) ^ parseInt(b[i]!, 16)]!;
  return d;
};
/** For each page, a stronger page of the site that says almost the same (about 95% of its text). Expects the strongest first. */
export function twins(pages: { url: string; sim: string | null }[]): Map<string, string> {
  const out = new Map<string, string>();
  const bands = new Map<string, { url: string; sim: string }[]>();
  for (const p of pages) {
    if (!p.sim) continue;
    const keys = [0, 4, 8, 12].map((i) => `${i}:${p.sim!.slice(i, i + 4)}`);
    const twin = keys.flatMap((k) => bands.get(k) ?? []).find((o) => distance(o.sim, p.sim!) <= 3);
    if (twin) out.set(p.url, twin.url);
    else for (const k of keys) bands.set(k, [...(bands.get(k) ?? []), { url: p.url, sim: p.sim }]);
  }
  return out;
}

const squeeze = (s: string): string => s.replace(/\s+/g, ' ').trim();
const wordsOf = (s: string): string[] => s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];

export function factsOf(html: string, url: string, robotsHeader = ''): Facts {
  // a space before every tag, so the words of two blocks never run together
  const $ = cheerio.load(html.replace(/</g, ' <'));
  const meta = (name: string): string => squeeze($(`meta[name="${name}" i], meta[property="${name}" i]`).first().attr('content') ?? '');
  const title = squeeze($('title').first().text());
  const h1 = squeeze($('h1').first().text());
  const host = pageKey(url).split('/')[0]!;
  const links = new Set<number>();
  $('a[href]').each((_, a) => {
    if (links.size >= 250) return false;
    try {
      const to = new URL(($(a).attr('href') ?? '').trim(), url);
      const key = pageKey(to.origin + to.pathname);
      if (/^https?:$/.test(to.protocol) && key.split('/')[0] === host && key !== pageKey(url)) links.add(hash(key));
    } catch {
      /* not a link to a page */
    }
    return undefined;
  });
  const ld = $('script[type="application/ld+json"]').text();
  const updated = /"dateModified"\s*:\s*"(\d{4}-\d{2}-\d{2})/.exec(ld)?.[1] ?? (/^\d{4}-\d{2}-\d{2}/.exec(meta('article:modified_time') || ($('time[datetime]').first().attr('datetime') ?? ''))?.[0] || null);
  let canonical: string | null = null;
  try {
    const c = $('link[rel="canonical" i]').attr('href')?.trim();
    canonical = c ? new URL(c, url).href : null;
  } catch {
    /* a canonical that is no address says nothing */
  }
  $('script,style,noscript,template,svg,nav,header,footer,aside,form').remove();
  const main = $('main').length ? $('main').first() : $('body');
  const words = wordsOf(squeeze(main.text()));
  const questions = main.find('h2,h3,h4,summary,dt').filter((_, e) => /\?\s*$/.test($(e).text())).length + (/"FAQPage"/.test(ld) ? 1 : 0);
  const first = main
    .find('p')
    .toArray()
    .slice(0, 4)
    .map((p) => squeeze($(p).text()))
    .find((t) => wordsOf(t).length >= 12);
  const direct = first !== undefined && wordsOf(first).length <= 90 && covers(h1 || title, first) >= 0.5;
  const answerGaps = words.length < 80 ? ['text that shows without JavaScript (most AI search bots do not run it)'] : [...(direct ? [] : ['a short, direct answer in the first lines that can be quoted']), ...(questions ? [] : ['answers to the questions people ask about it'])];
  return {
    title,
    h1,
    words: words.length,
    tables: main.find('table').length,
    questions,
    noindex: /\b(noindex|none)\b/i.test([meta('robots'), meta('googlebot'), robotsHeader].join(',')),
    canonical,
    answerGaps,
    sim: simhash(words),
    links: [...links],
    updated,
    description: meta('description').slice(0, 300),
    siteName: meta('og:site_name').slice(0, 80),
  };
}
