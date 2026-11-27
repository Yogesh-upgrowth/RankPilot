import type { KeywordClusterResult, SearchIntent } from '../types';
import { MODIFIERS, STOPWORDS, jaccard, round, tokenize, topicTokens } from '../utils/text';

export interface ClusterInput {
  id: string;
  keyword: string;
  normalized: string;
  searchVolume: number | null;
  intent: SearchIntent;
  intentConfidence: number;
  /** Result URLs from the keyword's SERP, when fetched. Used as an extra similarity signal. */
  serpUrls?: Set<string>;
}

export interface ClusterOptions {
  /** Minimum average similarity (0-1) to join an existing cluster. Configurable; there is no universally right value. */
  threshold: number;
  /** Similarity multiplier when two known intent families differ and SERPs do not overlap (default 0.4). */
  intentPenalty?: number;
  maxCompare?: number;
}

export const INTENT_FAMILY: Record<SearchIntent, string> = {
  informational: 'info',
  navigational: 'nav',
  commercial: 'money',
  transactional: 'money',
  local: 'local',
  uncertain: 'any',
};

/**
 * Pairwise keyword similarity in [0,1]. Lexical part: Jaccard over topic tokens (stopwords and search modifiers such as
 * "best"/"buy" removed, light stemming). When both keywords have SERP URL sets, SERP overlap (a much stronger signal of
 * shared intent than wording) is blended in at 40%. Different known intent families are penalised.
 */
export function similarity(a: ClusterInput, b: ClusterInput, opts: Pick<ClusterOptions, 'intentPenalty'> = {}): number {
  const lex = jaccard(topicTokens(a.normalized), topicTokens(b.normalized));
  let s = lex;
  let serpOverlap: number | null = null;
  if (a.serpUrls && b.serpUrls && a.serpUrls.size > 0 && b.serpUrls.size > 0) {
    serpOverlap = jaccard(a.serpUrls, b.serpUrls);
    s = 0.6 * lex + 0.4 * serpOverlap;
  }
  const fa = INTENT_FAMILY[a.intent];
  const fb = INTENT_FAMILY[b.intent];
  // Different known intent families belong on different pages ("what is X" vs "buy X"), unless the SERPs themselves
  // overlap strongly, which is evidence the search engine treats them as the same need.
  if (fa !== 'any' && fb !== 'any' && fa !== fb && !(serpOverlap !== null && serpOverlap >= 0.5)) s *= opts.intentPenalty ?? 0.4;
  return s;
}

const volOf = (k: ClusterInput) => k.searchVolume ?? -1;

export interface BuiltCluster {
  id: string;
  members: ClusterInput[];
  primary: ClusterInput;
  confidence: number;
  name: string;
  searchIntent: SearchIntent;
}

/**
 * Deterministic "leader" clustering: keywords are processed from highest volume (unknown last) to lowest and join the
 * existing cluster they are on average most similar to (if >= threshold), else start a new one. Averaging against the
 * members (not just the first keyword) limits chaining ("a~b~c" merging unrelated a and c). Same input => same output.
 * Limitation: lexical overlap cannot tell "trail" (a distinct product type) from "beginners" (an audience); SERP overlap,
 * when available, is what separates those cases.
 */
export function clusterKeywords(keywords: ClusterInput[], opts: ClusterOptions): BuiltCluster[] {
  const maxCompare = opts.maxCompare ?? 25;
  const ordered = [...keywords].sort((a, b) => volOf(b) - volOf(a) || tokenize(a.normalized).length - tokenize(b.normalized).length || a.normalized.localeCompare(b.normalized));
  const clusters: { members: ClusterInput[] }[] = [];

  for (const kw of ordered) {
    let best = -1;
    let bestSim = 0;
    for (let i = 0; i < clusters.length; i += 1) {
      const members = clusters[i].members.slice(0, maxCompare);
      const avg = members.reduce((s, m) => s + similarity(kw, m, opts), 0) / members.length;
      if (avg > bestSim) {
        bestSim = avg;
        best = i;
      }
    }
    if (best >= 0 && bestSim >= opts.threshold) clusters[best].members.push(kw);
    else clusters.push({ members: [kw] });
  }

  return clusters.map((c, idx) => finalizeCluster(c.members, idx, opts));
}

function finalizeCluster(members: ClusterInput[], idx: number, opts: ClusterOptions): BuiltCluster {
  // primary: highest known volume, else the shortest (most generic) phrase
  const primary = [...members].sort((a, b) => volOf(b) - volOf(a) || tokenize(a.normalized).length - tokenize(b.normalized).length || a.normalized.localeCompare(b.normalized))[0];
  const confidence = members.length === 1 ? 0.5 : round(members.filter((m) => m !== primary).reduce((s, m) => s + similarity(m, primary, opts), 0) / (members.length - 1), 2);
  return { id: `c${idx + 1}`, members, primary, confidence, name: clusterName(members, primary), searchIntent: majorityIntent(members) };
}

/** Name = words present in >=60% of members, in the order they appear in the primary keyword (title-cased). */
export function clusterName(members: ClusterInput[], primary: ClusterInput): string {
  const tokenSets = members.map((m) => new Set(tokenize(m.normalized)));
  const need = Math.max(1, Math.ceil(members.length * 0.6));
  const common = tokenize(primary.normalized).filter((w) => !STOPWORDS.has(w) && !MODIFIERS.has(w) && tokenSets.filter((s) => s.has(w)).length >= need);
  const words = common.length ? common : tokenize(primary.normalized).filter((w) => !STOPWORDS.has(w));
  const name = (words.length ? words : tokenize(primary.normalized)).join(' ');
  return name.replace(/\b\p{L}/gu, (c) => c.toUpperCase());
}

export function majorityIntent(members: ClusterInput[]): SearchIntent {
  const w = new Map<SearchIntent, number>();
  for (const m of members) if (m.intent !== 'uncertain') w.set(m.intent, (w.get(m.intent) ?? 0) + m.intentConfidence);
  if (w.size === 0) return 'uncertain';
  return [...w.entries()].sort((a, b) => b[1] - a[1])[0][0];
}

export function recommendContentType(intent: SearchIntent, memberKeywords: string[]): KeywordClusterResult['recommendedContentType'] {
  const text = memberKeywords.join(' ').toLowerCase();
  const questions = memberKeywords.filter((k) => /^(what|why|how|when|where|who|which|can|does|is|are|should)\b/.test(k.toLowerCase())).length;
  if (memberKeywords.length >= 3 && questions / memberKeywords.length >= 0.6) return 'faq_page';
  switch (intent) {
    case 'transactional':
      return /\b(buy|shop|order|for sale)\b/.test(text) ? 'product_page' : 'landing_page';
    case 'commercial':
      return /\b(vs|versus|compare|comparison|alternatives?)\b/.test(text) ? 'comparison_page' : 'category_page';
    case 'informational':
      return /\b(how to|guide|tutorial|steps|tips)\b/.test(text) ? 'guide' : 'blog_article';
    case 'local':
      return 'local_page';
    case 'navigational':
      return 'landing_page';
    default:
      return 'blog_article';
  }
}
