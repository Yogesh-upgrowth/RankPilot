import robotsParser from 'robots-parser';
import { safeFetch } from '../../scraper/utils/safeHttp';
import { rankingUpdates, type RankingUpdate } from '../engine/health';

/** Replaceable in tests, so nothing contacts the network. */
export const marketDeps = {
  fetch: async (url: string): Promise<{ status: number; finalUrl: string; body: string; headers: Record<string, unknown> }> => {
    const r = await safeFetch(url, { timeoutMs: 20_000, accept: 'text/html,application/json,text/plain;q=0.8,*/*;q=0.5' });
    return { status: r.status, finalUrl: r.finalUrl, body: r.body, headers: r.headers };
  },
};

/** Google's own list of ranking updates: released ones, and those it has announced. Public; no key needed. */
export async function googleUpdates(): Promise<RankingUpdate[]> {
  try {
    const r = await marketDeps.fetch('https://status.search.google.com/incidents.json');
    return r.status === 200 ? rankingUpdates(JSON.parse(r.body)) : [];
  } catch {
    return [];
  }
}

/** The bots that decide whether a site can appear in search and in AI answers (training bots are not among them). */
export const SEARCH_BOTS: [bot: string, what: string][] = [
  ['Googlebot', 'Google Search, AI Overviews and AI Mode'],
  ['Bingbot', 'Bing and Copilot'],
  ['OAI-SearchBot', 'ChatGPT search'],
  ['PerplexityBot', 'Perplexity'],
  ['Claude-SearchBot', 'Claude'],
];
export interface BotAccess {
  bot: string;
  what: string;
  allowed: boolean;
}
/** Which of them robots.txt lets in; null when robots.txt could not be read. */
export async function botAccess(origin: string): Promise<BotAccess[] | null> {
  try {
    const r = await marketDeps.fetch(`${origin}/robots.txt`);
    if (r.status >= 400 && r.status !== 404) return null;
    const robots = robotsParser(`${origin}/robots.txt`, r.status === 404 ? '' : r.body);
    return SEARCH_BOTS.map(([bot, what]) => ({ bot, what, allowed: robots.isAllowed(`${origin}/`, bot) !== false }));
  } catch {
    return null;
  }
}

// Search Console names countries with three letters; Google's results are asked for with two
const ISO3 = 'ind:IN usa:US gbr:GB can:CA aus:AU nzl:NZ irl:IE deu:DE fra:FR esp:ES ita:IT nld:NL bel:BE che:CH aut:AT swe:SE nor:NO dnk:DK fin:FI pol:PL prt:PT bra:BR mex:MX arg:AR col:CO chl:CL per:PE zaf:ZA nga:NG ken:KE egy:EG are:AE sau:SA qat:QA kwt:KW omn:OM bhr:BH isr:IL tur:TR pak:PK bgd:BD lka:LK npl:NP sgp:SG mys:MY idn:ID tha:TH vnm:VN phl:PH hkg:HK twn:TW jpn:JP kor:KR chn:CN rus:RU ukr:UA rou:RO cze:CZ hun:HU grc:GR';
const TO_ISO2 = new Map(ISO3.split(' ').map((x) => x.split(':') as [string, string]));
/** The country most of the site's visitors search from, or the one its address names, or null. */
export function countryOf(rows: { key: string; impressions: number }[], host: string): string | null {
  const top = [...rows].sort((a, b) => b.impressions - a.impressions)[0];
  const known = top && TO_ISO2.get(top.key.toLowerCase());
  if (known) return known;
  const tld = host.split('.').pop()!.toUpperCase();
  return tld === 'UK' ? 'GB' : [...TO_ISO2.values()].includes(tld) && !['CO', 'ME', 'TV', 'IO', 'AI'].includes(tld) ? tld : null;
}
