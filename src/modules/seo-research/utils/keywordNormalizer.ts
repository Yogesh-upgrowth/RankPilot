import crypto from 'node:crypto';

/**
 * Canonical form used for duplicate detection. Only cosmetic differences are removed (case, whitespace, quotes,
 * stray punctuation); words are never dropped or reordered, so "shoes for running" and "running shoes" stay distinct.
 */
export function normalizeKeyword(raw: string): string {
  const s = raw
    // NFKC would turn ™ into the letters "TM" ("Python™" -> "pythontm"), so trademark/copyright marks are dropped first
    .replace(/[™®©℠]/g, ' ')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\u2018\u2019\u201B\u2032]/g, "'")
    .replace(/[\u201C\u201D\u2033]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, '-')
    // keep letters/digits and the few symbols that carry meaning inside keywords (c++, c#, q&a, node.js, o'neil, e-bike)
    .replace(/[^\p{L}\p{N}'\-&+#.]+/gu, ' ')
    .split(/\s+/)
    .map((t) => t.replace(/^[.'\-&]+/, '').replace(/[.'\-&]+$/, ''))
    .filter(Boolean)
    .join(' ');
  return s.trim();
}

export function isUsableKeyword(normalized: string, maxWords = 12, maxLength = 120): boolean {
  if (normalized.length < 2 || normalized.length > maxLength) return false;
  if (!/[\p{L}\p{N}]/u.test(normalized)) return false;
  return normalized.split(' ').length <= maxWords;
}

/** Stable short id for caching / dedupe keys. */
export function hashKey(...parts: (string | number | undefined | null)[]): string {
  return crypto.createHash('sha256').update(parts.map((p) => String(p ?? '')).join('\u241F')).digest('hex').slice(0, 40);
}

/** Collapses duplicates (by normalized form), preserving first-seen order and merging provenance. */
export function dedupeKeywords<T extends { keyword: string }>(items: T[]): { normalized: string; item: T; all: T[] }[] {
  const map = new Map<string, { normalized: string; item: T; all: T[] }>();
  for (const item of items) {
    const normalized = normalizeKeyword(item.keyword);
    if (!isUsableKeyword(normalized)) continue;
    const existing = map.get(normalized);
    if (existing) existing.all.push(item);
    else map.set(normalized, { normalized, item, all: [item] });
  }
  return [...map.values()];
}
