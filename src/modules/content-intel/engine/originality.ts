import { tokens } from '../../../shared/text/terms';

/**
 * Originality, measured the way a reader notices templated copy: blind the parts a template fills in (numbers, and
 * the page's own names: its place, project or developer), then compare what is left. "Sector 21 is a well-connected
 * sector with 12 projects" and "Sector 45 is a well-connected sector with 30 projects" are the same sentence.
 * (The same idea as HomzRealtor's own anti-spinning check: noun-blinded shingles.)
 */

export const SHINGLE = 6;

/** Stock phrases that stand in for a fact. Each one is a place where the page could say something specific. */
export const STOCK_PHRASES = [
  'nestled in', 'in the heart of', 'a perfect blend', 'perfect blend of', 'world class amenities', 'world-class amenities', 'state of the art', 'state-of-the-art',
  'look no further', 'dream home', 'unparalleled', 'luxurious lifestyle', 'prime location', 'strategically located', 'excellent connectivity', 'seamless connectivity',
  'well connected to all', 'modern amenities', 'lush green', 'serene environment', 'premium living', 'best in class', 'best-in-class', 'hassle free', 'hassle-free',
  'one stop', 'one-stop', 'a wide range of', 'plethora of', 'boasts of', 'elevate your lifestyle', 'redefine luxury', 'redefines luxury', 'unmatched', 'second to none',
  'ideal choice', 'perfect choice', 'if you are looking for', 'whether you are', "in today's", 'it is important to note', 'in conclusion', 'vibrant community',
  'sought after destination', 'sought-after destination', 'everything you need', 'peace of mind', 'top-notch', 'top notch', 'thoughtfully designed', 'meticulously designed',
  'ultimate destination', 'unique blend', 'promising returns', 'great investment opportunity', 'investment hotspot', 'real estate hub',
];

const STOCK_RE = new RegExp(`\\b(${STOCK_PHRASES.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/[\s-]+/g, '[\\s-]+')).join('|')})\\b`, 'gi');

export function stockPhrases(text: string): string[] {
  return [...text.matchAll(STOCK_RE)].map((m) => m[1]!.toLowerCase());
}

/** Tokens with numbers and the page's own subject words replaced, so templates compare equal. */
export function blindedTokens(text: string, subject: Set<string>): string[] {
  return tokens(text, { keepStop: true }).map((w) => (/\d/.test(w) ? '#' : subject.has(w) ? '@' : w));
}

export function shingleSet(blinded: string[], k = SHINGLE): Set<string> {
  const out = new Set<string>();
  for (let i = 0; i + k <= blinded.length; i++) out.add(blinded.slice(i, i + k).join(' '));
  return out;
}

/** Share of the smaller text's shingles that the other also has (0..1). */
export function overlap(a: Set<string>, b: Set<string>): number {
  if (!a.size || !b.size) return 0;
  const [small, big] = a.size <= b.size ? [a, b] : [b, a];
  let shared = 0;
  for (const s of small) if (big.has(s)) shared++;
  return shared / small.size;
}

/** The page's own subject words: from its URL path, title and H1 (blinded when comparing). */
export function subjectOf(url: string, title: string | null, h1: string | null): Set<string> {
  const out = new Set<string>();
  let path = '';
  try {
    path = decodeURIComponent(new URL(url).pathname).replace(/[/_-]+/g, ' ');
  } catch {
    path = url;
  }
  for (const w of tokens(`${path} ${title ?? ''} ${h1 ?? ''}`)) if (!/^(?:gurgaon|flat|property|sale|rent|buy|home|page)$/.test(w)) out.add(w);
  return out;
}

export interface Twin {
  url: string;
  overlap: number;
}

/** The page's closest twin among its peers, by blinded wording. */
export function closestTwin(own: Set<string>, peers: { url: string; shingles: Set<string> }[]): Twin | null {
  let best: Twin | null = null;
  for (const p of peers) {
    const o = overlap(own, p.shingles);
    if (!best || o > best.overlap) best = { url: p.url, overlap: o };
  }
  return best;
}
