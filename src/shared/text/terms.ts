/**
 * Search-query text, normalized so that the words people type and the words a page uses can be compared: "Gurugram",
 * "ggn" and "Gurgaon" are one place; "3bhk", "3 BHK" and "3 bedroom" one configuration; "flats" and "apartments" one
 * kind of home; "sec-65" and "sector 65" one sector. Numbers that carry meaning are kept attached to their noun
 * ("sector-65", "3-bhk", "phase-2"), so a query for Sector 66 is never mistaken for one about Sector 65.
 */

export const STOPWORDS = new Set(
  (
    'a an and are as at be by for from how in is it of on or the to what when where which who whom why with near me my ' +
    'do does can i you your we our this that these those about into than then there here has have get any all also ' +
    'vs versus per via its it\'s will would should could much many more most very just only ' +
    // Hinglish connectors that appear in Indian queries
    'ke ki ka ko me mein main hai hain se wala wali wale aur ya liye kya kaise kitna kitne'
  ).split(/\s+/),
);

/** Words that say nothing about what a page should state: on a property site, nearly every query has them. */
export const GENERIC_TERMS = new Set(
  (
    'property properties real estate realty flat home house sale buy rent price prices cost rate rates new best top latest list ' +
    'gurgaon delhi ncr india online website site page near nearby located location area city good cheap affordable ' +
    'project projects society societies option options available'
  ).split(' '),
);

const SYNONYMS: [RegExp, string][] = [
  [/\bgurugram\b|\bggn\b|\bgurgoan\b|\bgurgaon\b/g, 'gurgaon'],
  [/\bsec(?:t|tor)?[\s.-]*(\d{1,3})(?:\s?([a-d]))?\b/g, 'sector $1$2'],
  [/\b(\d)\s*-?\s*bhk'?s?\b/g, '$1 bhk'],
  [/\b(\d)\s*-?\s*(?:bed\s*rooms?|bedrooms?|beds?|br)\b/g, '$1 bhk'],
  [/\b(\d)\s*-?\s*rk\b/g, '$1 rk'],
  [/\bpin\s*-?\s*codes?\b|\bpincodes?\b|\bpostal\s+codes?\b|\bzip\s*codes?\b/g, 'pin code'],
  [/\bapartments?\b|\bflats?\b/g, 'flat'],
  [/\bvillas\b/g, 'villa'],
  [/\bplots\b/g, 'plot'],
  [/\bfloors\b/g, 'floor'],
  [/\brentals?\b|\bon\s+lease\b|\bleasing\b|\brenting\b/g, 'rent'],
  [/\bproperties\b/g, 'property'],
  [/\bcr(?:ores?|s)?\b|\bcrore\b/g, 'crore'],
  [/\blakhs?\b|\blacs?\b|\blac\b/g, 'lakh'],
  [/\bsq\.?\s*ft\.?\b|\bsqft\b|\bsquare\s*f(?:ee|oo)t\b/g, 'sqft'],
  [/\bready\s*-?\s*to\s*-?\s*move(?:\s*in)?\b|\brtm\b|\bready\s+possession\b/g, 'ready to move'],
  [/\bunder\s*-?\s*construction\b|\buc\b/g, 'under construction'],
  [/\bnew\s*-?\s*launch(?:es|ed)?\b|\bpre\s*-?\s*launch\b/g, 'new launch'],
  [/\bsemi\s*-?\s*furnished\b/g, 'semi furnished'],
  [/\bfully\s+furnished\b/g, 'furnished'],
];

/** Lower case, accents removed, synonyms folded, punctuation turned into spaces. */
export function foldText(s: string): string {
  let t = s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/&/g, ' and ');
  for (const [re, to] of SYNONYMS) t = t.replace(re, to);
  // keep decimal points ("1.5 crore"), drop every other mark
  return t.replace(/[^a-z0-9.\s]+/g, ' ').replace(/(?<!\d)\.|\.(?!\d)/g, ' ').replace(/\s+/g, ' ').trim();
}

const KEEP_S = new Set(['bus', 'status', 'gas', 'plus', 'campus', 'glass', 'class', 'access', 'address', 'business', 'press', 'express', 'process', 'less', 'ss', 'dlfs', 'its', 'news', 'series', 'analysis', 'basis']);

/** Plural to singular, conservatively ("schools" -> "school", "facilities" -> "facility"; "status" stays). */
export function stem(w: string): string {
  if (w.length <= 3 || KEEP_S.has(w) || /\d/.test(w)) return w;
  if (w.endsWith('ies') && w.length > 4) return `${w.slice(0, -3)}y`;
  if (/(ches|shes|xes|sses)$/.test(w)) return w.slice(0, -2);
  if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us')) return w.slice(0, -1);
  return w;
}

/** Nouns whose number belongs to them: "sector 65" is one term ("sector-65"), as is "3 bhk", "phase 2", "tower b". */
const NUMBERED = new Set(['sector', 'phase', 'block', 'tower', 'pocket', 'nh', 'exit', 'gate', 'plot', 'floor', 'site']);

/**
 * Tokens of a text, folded and stemmed, with meaningful numbers attached: "3 BHK flats in Sec-65 Gurugram" ->
 * ["3-bhk", "flat", "sector-65", "gurgaon"] (stopwords removed unless `keepStop`).
 */
export function tokens(text: string, opts: { keepStop?: boolean } = {}): string[] {
  const raw = foldText(text).split(' ').filter(Boolean);
  const out: string[] = [];
  for (let i = 0; i < raw.length; i++) {
    const w = raw[i]!;
    const next = raw[i + 1];
    if (/^\d+$/.test(w) && (next === 'bhk' || next === 'rk')) {
      out.push(`${w}-${next}`);
      i++;
      continue;
    }
    if (NUMBERED.has(w) && next && /^\d{1,4}[a-d]?$|^[a-d]$/.test(next)) {
      out.push(`${w}-${next}`);
      i++;
      continue;
    }
    if (/^\d+(?:\.\d+)?$/.test(w) && (next === 'crore' || next === 'lakh' || next === 'k')) {
      out.push(`${w}-${next}`);
      i++;
      continue;
    }
    if (!opts.keepStop && STOPWORDS.has(w)) continue;
    out.push(stem(w));
  }
  return out;
}

/** Words and two-word phrases of a query (phrases only from adjacent content words). */
export function termsOf(text: string): string[] {
  const t = tokens(text);
  const out = new Set<string>(t);
  for (let i = 0; i + 1 < t.length; i++) out.add(`${t[i]} ${t[i + 1]}`);
  return [...out];
}

/** True when every word of `term` occurs, in order and adjacent, in the folded `haystack` tokens. */
export function containsTerm(haystackTokens: string[], term: string): boolean {
  const parts = term.split(' ');
  for (let i = 0; i + parts.length <= haystackTokens.length; i++) {
    let ok = true;
    for (let j = 0; j < parts.length; j++) if (haystackTokens[i + j] !== parts[j]) { ok = false; break; }
    if (ok) return true;
  }
  return false;
}

/** A term made only of generic words (see GENERIC_TERMS) or numbers. */
export const isGenericTerm = (term: string) => term.split(' ').every((w) => GENERIC_TERMS.has(w) || /^\d+$/.test(w));

/** Inverse document frequency over a site: how specific a term is (rare across pages = specific). */
export function idf(df: number, docs: number): number {
  return Math.log((docs + 1) / (df + 1)) + 1;
}
