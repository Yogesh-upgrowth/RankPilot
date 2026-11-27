import { normalizeKeyword } from './keywordNormalizer';

export const STOPWORDS = new Set(
  'a an and are as at be by can do does for from has have how i if in into is it its of on or our s that the their there these this to was we were what when where which who why will with you your vs versus'.split(' '),
);

/**
 * Words that describe *how* someone searches rather than *what* they search for. They are removed when comparing
 * topics ("best running shoes" and "running shoes" are the same topic) but kept in the keyword itself.
 */
export const MODIFIERS = new Set(
  'best top cheap cheapest buy purchase order online near me nearby review reviews guide guides tips tutorial free new good great affordable popular recommended comparison compare vs versus alternative alternatives price prices cost deal deals sale discount official website site shop store stores beginner beginners lightweight comfortable cushioned durable breathable stylish premium quality'.split(' '),
);

/** Very light stemmer: plural/-ing normalisation good enough for token overlap; not linguistic stemming. */
export function stem(token: string): string {
  if (token.length <= 3) return token;
  if (token.endsWith('ies') && token.length > 4) return `${token.slice(0, -3)}y`;
  if (/(ches|shes|sses|xes|zes)$/.test(token)) return token.slice(0, -2);
  if (token.endsWith('ves') && token.length > 4) return `${token.slice(0, -3)}f`;
  if (token.endsWith('s') && !token.endsWith('ss') && !token.endsWith('us') && !token.endsWith('is')) return token.slice(0, -1);
  if (token.endsWith('ing') && token.length > 5) return token.slice(0, -3);
  return token;
}

export function tokenize(text: string): string[] {
  return normalizeKeyword(text)
    .split(' ')
    .filter((t) => t.length > 0);
}

/** Stemmed non-stopword tokens (modifiers kept). */
export function contentTokens(text: string): string[] {
  return tokenize(text)
    .filter((t) => !STOPWORDS.has(t))
    .map(stem);
}

/** Stemmed tokens describing the topic only (stopwords and search modifiers removed). */
export function topicTokens(text: string): string[] {
  const out = tokenize(text)
    .filter((t) => !STOPWORDS.has(t) && !MODIFIERS.has(t))
    .map(stem);
  // A keyword made only of modifiers ("best") still needs *something* to compare on
  return out.length ? out : contentTokens(text);
}

export function jaccard<T>(a: Iterable<T>, b: Iterable<T>): number {
  const A = new Set(a);
  const B = new Set(b);
  if (A.size === 0 && B.size === 0) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter += 1;
  return inter / (A.size + B.size - inter);
}

/** Share of `needle` tokens present in `haystack` (0-1). */
export function coverage(needle: string[], haystack: Set<string>): number {
  if (needle.length === 0) return 0;
  let hit = 0;
  for (const t of needle) if (haystack.has(t)) hit += 1;
  return hit / needle.length;
}

export function percentile(sortedAsc: number[], value: number): number {
  if (sortedAsc.length === 0) return 0;
  let below = 0;
  let equal = 0;
  for (const v of sortedAsc) {
    if (v < value) below += 1;
    else if (v === value) equal += 1;
  }
  return (below + equal / 2) / sortedAsc.length;
}

export const clamp = (n: number, lo = 0, hi = 1) => Math.min(hi, Math.max(lo, n));
export const round = (n: number, digits = 2) => Math.round(n * 10 ** digits) / 10 ** digits;

export function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
}

/** Accepts "https://www.Example.com/path" or "example.com" and returns "example.com". */
export function normalizeDomain(input: string): string | null {
  const h = hostOf(/^https?:\/\//i.test(input.trim()) ? input.trim() : `https://${input.trim()}`);
  return h && /^[a-z0-9.-]+\.[a-z]{2,}$/.test(h) ? h : null;
}

/** Words that describe the *kind* of page rather than its subject ("choosing", "ultimate", "2026"). */
const PAGE_NOISE = new Set(
  ['choose', 'choosing', 'pick', 'picking', 'select', 'selecting', 'buying', 'complete', 'ultimate', 'definitive', 'full', 'everything', 'know', 'need', 'work', 'works', 'use', 'using'].map(stem),
);

/** Subject terms of a page title/H1 for comparing two pages' topics (stopwords, search modifiers, how-to words and years removed). */
export function pageTopicTokens(text: string): string[] {
  const t = topicTokens(text).filter((x) => !PAGE_NOISE.has(x) && !/^(19|20)\d\d$/.test(x));
  return t.length ? t : topicTokens(text);
}
