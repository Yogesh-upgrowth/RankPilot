import type { ChangeType } from '../types';

/**
 * The fact guard. A drafted change that states a specific figure (a pin code, price, distance, phone number, year or percentage)
 * is held until a person confirms it, when either:
 *   - the figure is not in the page, the existing text or the facts the user supplied (`not_on_page`), or
 *   - the page states it with a qualifier ("nearest", "approx.", "from", ...) that the new sentence does not keep (`qualifier_dropped`).
 * The second case is the one that matters most: the number is real, but the claim has become stronger than the page's.
 */
export interface FactIssue {
  fact: string;
  kind: 'pin_code' | 'price' | 'distance' | 'phone' | 'percentage' | 'year';
  issue: 'not_on_page' | 'qualifier_dropped';
  detail: string;
}

const PATTERNS: { kind: FactIssue['kind']; re: RegExp }[] = [
  { kind: 'phone', re: /(?<![\d.])(?:\+?91[\s-]?)?[6-9]\d{9}(?!\d)/g },
  { kind: 'pin_code', re: /(?<![\d.]|\d,)[1-9]\d{5}(?!\d|,\d|\.\d)/g },
  { kind: 'price', re: /(?:₹|\bRs\.?|\bINR)\s?\d[\d,.]*\s?(?:cr(?:ore)?s?|lakhs?|lacs?|k|m|mn)?\b|\b\d[\d,.]*\s?(?:cr(?:ore)?s?|lakhs?|lacs?)\b/gi },
  { kind: 'distance', re: /\b\d+(?:\.\d+)?\s?(?:km|kms|kilometres?|kilometers?|min|mins|minutes?|acres?|sq\.?\s?(?:ft|m|yd)|sqft)\b/gi },
  { kind: 'percentage', re: /\b\d+(?:\.\d+)?\s?%/g },
  { kind: 'year', re: /\b(?:19|20)\d{2}\b/g },
];

const QUALIFIER = /\b(nearest|nearby|near|approx(?:imately|\.)?|about|around|roughly|estimated|expected|indicative|up\s?to|upto|starting|from|may|might|typically|usually|candidate|possible|subject to)\b/i;

const squash = (s: string) => s.toLowerCase().replace(/[\s,]+/g, ' ').trim();
const compact = (s: string) => s.toLowerCase().replace(/[\s,₹]/g, '');

export function extractFacts(text: string): { fact: string; kind: FactIssue['kind']; index: number }[] {
  const out: { fact: string; kind: FactIssue['kind']; index: number }[] = [];
  const taken: [number, number][] = [];
  for (const { kind, re } of PATTERNS) {
    for (const m of text.matchAll(re)) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      if (taken.some(([a, b]) => start < b && end > a)) continue;
      taken.push([start, end]);
      out.push({ fact: m[0].trim(), kind, index: start });
    }
  }
  return out.sort((a, b) => a.index - b.index);
}

/** The clause of `text` around `index`: split on sentence ends, bullets, pipes and middle dots. */
function clauseAround(text: string, index: number): string {
  let a = index;
  let b = index;
  while (a > 0 && !/[.;|·\n•]/.test(text[a - 1]!)) a--;
  while (b < text.length && !/[.;|·\n•]/.test(text[b]!)) b++;
  return text.slice(a, b);
}

const occurrences = (haystack: string, needle: string): number[] => {
  const out: number[] = [];
  const h = haystack.toLowerCase();
  const n = needle.toLowerCase();
  for (let i = h.indexOf(n); i >= 0; i = h.indexOf(n, i + 1)) out.push(i);
  return out;
};

export const FACT_CHECKED_TYPES: ChangeType[] = ['replace_title', 'replace_meta_description', 'replace_h1', 'rename_heading', 'insert_section', 'add_table', 'rewrite_text'];

export interface FactSources {
  /** the stored text of the page */
  pageText: string;
  /** text the user supplied (businessContext): an allowed source */
  context?: string | null;
  /** the text the change replaces */
  before?: string | null;
}

/** Facts in `after` that a person should confirm. Empty when every figure is on the page and keeps the page's qualifier. */
export function checkFacts(after: string, src: FactSources): FactIssue[] {
  const issues: FactIssue[] = [];
  const page = src.pageText ?? '';
  const known = `${page}\n${src.context ?? ''}\n${src.before ?? ''}`;
  const knownCompact = compact(known);
  const seen = new Set<string>();
  for (const f of extractFacts(after)) {
    const key = `${f.kind}:${compact(f.fact)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    // a figure that is already in the text being replaced is not new
    if (src.before && compact(src.before).includes(compact(f.fact))) continue;
    if (!knownCompact.includes(compact(f.fact))) {
      issues.push({ fact: f.fact, kind: f.kind, issue: 'not_on_page', detail: `"${f.fact}" is not on the page or in the facts you supplied. Confirm it is correct before accepting this change.` });
      continue;
    }
    if (f.kind === 'year') continue; // a year on the page is rarely a hedged claim, and the check would be noise
    const pageHits = occurrences(squash(page), squash(f.fact));
    if (!pageHits.length) continue; // it came from the supplied context or the replaced text
    const sq = squash(page);
    const hedged = pageHits.some((at) => QUALIFIER.test(sq.slice(Math.max(0, at - 100), at + f.fact.length + 100)));
    if (!hedged) continue;
    const mine = clauseAround(after, f.index);
    const qualifier = QUALIFIER.exec(mine);
    if (qualifier) continue;
    const onPage = QUALIFIER.exec(sq.slice(Math.max(0, pageHits[0]! - 100), pageHits[0]! + f.fact.length + 100))?.[1] ?? 'a qualifier';
    issues.push({
      fact: f.fact,
      kind: f.kind,
      issue: 'qualifier_dropped',
      detail: `The page puts "${onPage}" next to "${f.fact}", but the new text states it without that. The claim is now stronger than the page's. Confirm it is correct for this page.`,
    });
  }
  return issues;
}
