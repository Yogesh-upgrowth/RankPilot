import type { Recommendation } from '../../seo-improvement-strategist/types';

/** Audit rules whose fix is rewriting text that is already on the page (not adding a section). */
export type RewriteKind = 'spam' | 'readability';

export function rewriteKind(r: Recommendation): RewriteKind | null {
  const ids = r.evidence?.sourceRuleIds ?? [];
  if (ids.includes('SPM-001')) return 'spam';
  if (ids.includes('AIO-004')) return 'readability';
  return null;
}
export const isRewriteRec = (r: Recommendation) => rewriteKind(r) !== null;

/** The repeated word or phrase a keyword-stuffing recommendation names, e.g. `The term "office" makes up 8.9%`. */
export function repeatedTerm(r: Recommendation): string | null {
  const m = /"([^"]{2,40})"/.exec(`${r.evidence?.observed ?? ''} ${r.issue ?? ''}`);
  return m ? m[1]! : null;
}
