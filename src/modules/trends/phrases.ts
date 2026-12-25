/**
 * Search phrases, the pure part: which phrases are about real estate in Gurgaon, and how to rank them by how strongly
 * the sources show them and how many people search for them. No network here.
 */
import type { SearchPhrase, Source } from './engine';

/** A phrase and how it was seen: `weight` is how high and how often Google's search box offered it. */
export interface Candidate {
  keyword: string;
  weight: number;
  from: Set<Source>;
}

const NOISE = /\b(weather|aqi|temperature|pin ?code|post office|bus|train|flight|hotel|restaurant|cab|taxi|jobs?|vacanc\w*|salary|college|school|hospital|police|court|cinema|movie|news|map|distance|time|timings?|helpline|number|address|phone|email)\b/i;
/** Prices, rates and RERA are never rewritten, so a phrase about them is not taken as a topic to write about. */
const SENSITIVE = /\b(lakhs?|lacs?|crores?|cr|price|prices|rate|rates|cost|rera|emi|loan|per sq|psf|budget|under|below|above)\b|[₹]|\d{3,}/i;
export const PLACE = /gurgaon|gurugram|sector\s*\d+|dlf|golf course|sohna|dwarka expressway|new gurgaon|southern peripheral/i;
export const REAL_ESTATE = /\b(property|properties|flats?|apartments?|bhk|villas?|plots?|sector|projects?|builders?|developers?|rent|buy|sale|resale|floors?|house|homes?|society|launch|real estate|penthouse|studio|office|commercial|pg|township|luxury|affordable)\b/i;

/** Is this phrase one to research and write about? Real estate in Gurgaon, with no price, RERA or noise. */
export function isTopicPhrase(k: string): boolean {
  const s = k.trim();
  if (s.length < 6 || s.length > 90) return false;
  return PLACE.test(s) && REAL_ESTATE.test(s) && !NOISE.test(s) && !SENSITIVE.test(s);
}

const words = (k: string) => new Set(k.toLowerCase().replace(/[^a-z0-9 ]+/g, ' ').split(/\s+/).filter((w) => w && !['in', 'for', 'of', 'the', 'a', 'near', 'me', 'to', 'at'].includes(w)));
/** Two phrases that say nearly the same thing ("flats in gurgaon" / "flat in gurgaon"). */
export function similar(a: string, b: string): boolean {
  const x = words(a.replace(/\b(flats|villas|plots|apartments)\b/gi, (m) => m.slice(0, -1)));
  const y = words(b.replace(/\b(flats|villas|plots|apartments)\b/gi, (m) => m.slice(0, -1)));
  if (!x.size || !y.size) return false;
  let n = 0;
  for (const w of x) if (y.has(w)) n++;
  return n / (x.size + y.size - n) >= 0.75;
}

/** Adds one sighting of a phrase to the map (a higher place in the list counts more). */
export function addSighting(map: Map<string, Candidate>, keyword: string, source: Source, place: number, base = 1): void {
  const k = keyword.toLowerCase().replace(/\s+/g, ' ').trim();
  if (!k) return;
  const c = map.get(k) ?? map.set(k, { keyword: k, weight: 0, from: new Set() }).get(k)!;
  c.weight += base * (1 + Math.max(0, 10 - place) / 10);
  c.from.add(source);
}

export interface Measured {
  volume: number | null;
  kind: SearchPhrase['kind'];
  source: string | null;
}

/**
 * Candidates -> ranked phrases. The base score is how strongly the sources show the phrase (more when several do); a
 * known monthly figure raises it by its size on a log scale, so a phrase with 5,000 searches beats one with 50 that
 * the sources show equally, but a phrase with no figure is never dropped, only not raised.
 */
export function rankPhrases(cands: Candidate[], measured: Map<string, Measured> = new Map()): SearchPhrase[] {
  return cands
    .map((c) => {
      const m = measured.get(c.keyword) ?? { volume: null, kind: 'none' as const, source: null };
      const base = c.weight * (1 + 0.5 * (c.from.size - 1));
      const score = base * (1 + (m.volume ? Math.log10(1 + m.volume) / 2 : 0));
      return { keyword: c.keyword, volume: m.volume, kind: m.kind, volumeSource: m.source, from: [...c.from], score: Math.round(score * 10) / 10 };
    })
    .sort((a, b) => b.score - a.score || a.keyword.localeCompare(b.keyword));
}

/** The top `n` phrases, skipping near-duplicates of ones already taken. */
export function takeDistinct<T extends { keyword: string }>(rows: T[], n: number): T[] {
  const out: T[] = [];
  for (const r of rows) {
    if (out.length >= n) break;
    if (out.some((o) => similar(o.keyword, r.keyword))) continue;
    out.push(r);
  }
  return out;
}
