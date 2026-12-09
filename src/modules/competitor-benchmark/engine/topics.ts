import { containsTerm, isGenericTerm, termsOf, tokens } from '../../../shared/text/terms';

/** Headings that are page furniture, not a subject the page covers: whole-heading words, then leading phrases. */
const BOILERPLATE_EXACT =
  /^(home|header|footer|menu|search|contents|author|categories|tags|filters?|navigation|comments?|share|contact|contact us|register|sitemap|newsletter|subscribe|disclaimer|related|similar|popular|trending|recommended|sponsored|advertisement|explore|explore more|breadcrumbs?|reviews?|ratings?)$/i;
const BOILERPLATE_PREFIX =
  /^(related (posts|articles|projects|properties|searches|links)|similar (projects|properties|listings|posts)|popular (searches|localities|projects|posts|cities)|trending (searches|projects|posts)|recently viewed|recent (posts|articles|searches)|recommended (for you|projects|properties)|share (this|on)|leave a (reply|comment)|reviews? \(\d+\)|get in touch|you (may|might) also like|also read|read (more|next)|follow us|quick links|useful links|more (from|on|in) |latest (news|posts|articles|updates)|about (us|the author)|sign (in|up)|log ?in|download (our|the) app|need help|write a review|cookie|privacy policy|terms (and|&|of)|top (cities|localities|searches|builders|projects) |sort by|table of contents|in this article|on this page|post navigation)/i;
const isBoilerplate = (t: string) => BOILERPLATE_EXACT.test(t.replace(/[:.!]+$/, '').trim()) || BOILERPLATE_PREFIX.test(t);

/** Listing data inside a heading (a price, an area): one listing, not a subject. */
const LISTING_DATA = /[₹$€£]|\b\d[\d,.]*\s*(lakhs?|lacs?|crores?|cr|k|sq\.?\s?ft|sqft|sq\.?\s?yds?|sq\.?\s?m|acres?)\b/i;

/** Words a heading uses about itself rather than its subject. */
const FILLER = new Set(
  'overview introduction intro conclusion summary detail information info faq frequently asked question answer more other thing know everything guide ultimate complete read click view see here key quick final thought section page article post'.split(' '),
);

export interface OutlineFilterResult {
  outline: { level: 2 | 3; text: string }[];
  /** headings dropped as repeated listing cards: a strong sign of a listing page */
  repeated: number;
  boilerplate: number;
  listingData: number;
}

const jaccard = (a: Set<string>, b: Set<string>) => {
  if (!a.size || !b.size) return 0;
  let i = 0;
  for (const x of a) if (b.has(x)) i += 1;
  return i / (a.size + b.size - i);
};

/**
 * H2/H3 headings that describe what a page covers. Removes boilerplate, headings that are listing data (prices, areas)
 * and repeated listing cards ("3 BHK Flat in Baner", "2 BHK Flat in Baner", ... six or more near-identical headings),
 * then de-duplicates and caps the list. The same filter runs on our page and on competitors.
 */
export function filterOutline(headings: { level: number; text: string }[], cap = 60): OutlineFilterResult {
  let boilerplate = 0;
  let listingData = 0;
  const candidates: { level: 2 | 3; text: string; toks: Set<string> }[] = [];
  for (const h of headings) {
    if (h.level !== 2 && h.level !== 3) continue;
    const text = h.text.replace(/\s+/g, ' ').trim();
    if (text.length < 3 || text.length > 140) continue;
    if (isBoilerplate(text)) {
      boilerplate += 1;
      continue;
    }
    if (LISTING_DATA.test(text)) {
      listingData += 1;
      continue;
    }
    candidates.push({ level: h.level, text, toks: new Set(tokens(text)) });
  }
  // Listing cards and author boxes are templates, not subtopics: a heading is one when it looks like five or more others,
  // or when six or more headings start the same way ("3 BHK Flat for Sale in ...", digits ignored).
  const repeatedIdx = new Set<number>();
  for (let i = 0; i < candidates.length; i++) {
    let similar = 0;
    for (let j = 0; j < candidates.length && similar < 5; j++) if (i !== j && jaccard(candidates[i]!.toks, candidates[j]!.toks) >= 0.5) similar += 1;
    if (similar >= 5) repeatedIdx.add(i);
  }
  const bySignature = new Map<string, number[]>();
  candidates.forEach((c, i) => {
    const sig = tokens(c.text).slice(0, 3).map((t) => t.replace(/\d+/g, '#'));
    if (sig.length < 3) return;
    const key = sig.join(' ');
    bySignature.set(key, [...(bySignature.get(key) ?? []), i]);
  });
  for (const idx of bySignature.values()) if (idx.length >= 6) idx.forEach((i) => repeatedIdx.add(i));
  const seen = new Set<string>();
  const outline: OutlineFilterResult['outline'] = [];
  candidates.forEach((c, i) => {
    if (repeatedIdx.has(i)) return;
    const key = [...c.toks].join(' ') || c.text.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    if (outline.length < cap) outline.push({ level: c.level, text: c.text });
  });
  return { outline, repeated: repeatedIdx.size, boilerplate, listingData };
}

/**
 * Subject terms of one heading: words and two-word phrases, without the keyword's own words, generic property words
 * and filler. "Price Trends of 2 BHK in Baner" for keyword "2 bhk flats in baner" -> ["price", "trend", "price trend"].
 */
export function headingTerms(heading: string, keywordTokens: Set<string>): string[] {
  return termsOf(heading).filter((t) => {
    const parts = t.split(' ');
    if (parts.some((p) => FILLER.has(p) || (p.length < 3 && !/\d/.test(p)))) return false;
    // a phrase that repeats the keyword ("baner metro" for "flats in baner") is kept only as its other word ("metro")
    if (parts.some((p) => keywordTokens.has(p))) return false;
    return !isGenericTerm(t);
  });
}

export { containsTerm, tokens };
