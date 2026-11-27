/** Word 5-gram "shingles" of a text, lower-cased with punctuation removed. */
export function shingles(text: string, size = 5): Set<string> {
  const words = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .split(/\s+/)
    .filter(Boolean);
  const out = new Set<string>();
  for (let i = 0; i + size <= words.length; i++) out.add(words.slice(i, i + size).join(' '));
  return out;
}

export interface SimilarCluster {
  urls: string[];
  /** highest pairwise resemblance inside the cluster, 0..1 (share of 5-word phrases the two texts have in common, of the smaller text) */
  maxSimilarity: number;
  /** lowest pairwise resemblance of the pairs that joined the cluster */
  minLinkedSimilarity: number;
}

/**
 * Groups pages whose body text largely repeats. Resemblance of a pair = shared 5-word phrases ÷ phrases in the shorter text, so a page that
 * is mostly a copy of a longer one is caught. Pages with fewer than `minWords` words are ignored (too little text to compare).
 * Pure; the pages are small in number (a site sample), so the pairwise comparison is cheap.
 */
export function nearDuplicateClusters(pages: { url: string; text: string }[], opts: { threshold?: number; minWords?: number } = {}): SimilarCluster[] {
  const threshold = opts.threshold ?? 0.6;
  const minWords = opts.minWords ?? 150;
  const items = pages
    .filter((p) => p.text.split(/\s+/).filter(Boolean).length >= minWords)
    .map((p) => ({ url: p.url, set: shingles(p.text) }))
    .filter((p) => p.set.size > 0);
  const parent = items.map((_, i) => i);
  const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i]!)));
  const pair = new Map<string, number>();
  for (let i = 0; i < items.length; i++) {
    for (let j = i + 1; j < items.length; j++) {
      const a = items[i]!.set;
      const b = items[j]!.set;
      const [small, big] = a.size <= b.size ? [a, b] : [b, a];
      let shared = 0;
      for (const s of small) if (big.has(s)) shared++;
      const sim = shared / small.size;
      if (sim >= threshold) {
        parent[find(i)] = find(j);
        pair.set(`${i}:${j}`, sim);
      }
    }
  }
  const groups = new Map<number, number[]>();
  items.forEach((_, i) => groups.set(find(i), [...(groups.get(find(i)) ?? []), i]));
  const out: SimilarCluster[] = [];
  for (const members of groups.values()) {
    if (members.length < 2) continue;
    const sims = [...pair.entries()].filter(([k]) => members.includes(Number(k.split(':')[0]))).map(([, v]) => v);
    out.push({ urls: members.map((i) => items[i]!.url), maxSimilarity: Math.max(...sims), minLinkedSimilarity: Math.min(...sims) });
  }
  return out.sort((a, b) => b.urls.length - a.urls.length || b.maxSimilarity - a.maxSimilarity);
}
