import { parseDuration, parseLength, parseMoney, parsePercent, type Quantity } from './numbers';

/**
 * Sensitive claims: statements in proposed text that a person must approve before they reach the site, however they were
 * written (AI or rules) and even when the page already states the same figure. On a property site these are the claims
 * that mislead a buyer when they are wrong or stale, and that regulators and portals police:
 *
 *   price        an asking price, a rate per sq ft, a rent ("₹1.2 Cr", "45 lakh", "₹12,500/sq ft", "₹35,000 a month")
 *   rera         a RERA registration number, or any statement of RERA status ("RERA approved" is never allowed on HomzRealtor)
 *   distance     a distance or a travel time ("2.4 km from the metro", "10 minutes from Cyber City"), or a vague proximity
 *                claim ("walking distance", "minutes away")
 *   returns      an investment return, yield or appreciation ("8% rental yield", "assured returns")
 *   possession   a possession or completion date ("possession by Dec 2026", "ready by 2027")
 *   count        a listing or project count ("143 flats", "18 projects"): it changes daily, so frozen in a title or
 *                description it is soon wrong (HomzRealtor's content standard: never type a figure the site computes)
 *
 * Detection is deliberately broad: a false alarm costs a person one click; a missed claim can put a wrong price on a page.
 */

export const SENSITIVE_KINDS = ['price', 'rera', 'distance', 'returns', 'possession', 'count'] as const;
export type ClaimKind = (typeof SENSITIVE_KINDS)[number];

export interface Claim {
  kind: ClaimKind;
  /** the words of the claim, as written */
  text: string;
  start: number;
  end: number;
  /** the figure, when the claim states one */
  quantity: Quantity | null;
  /** a claim with no figure ("walking distance", "RERA approved") */
  vague: boolean;
  /** a phrase the site's own content rules forbid outright */
  forbidden?: string;
}

export const CLAIM_LABELS: Record<ClaimKind, string> = {
  price: 'price',
  rera: 'RERA number or status',
  distance: 'distance or travel time',
  returns: 'investment return',
  possession: 'possession date',
  count: 'listing or project count (it changes daily: keep the site\'s live title and add words, or confirm it)',
};

const NUM = String.raw`\d[\d,]*(?:\.\d+)?`;
const MONTHS = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';

interface Pattern {
  kind: ClaimKind;
  re: RegExp;
  vague?: boolean;
  forbidden?: string;
  quantity?: (s: string) => Quantity | null;
}

const PATTERNS: Pattern[] = [
  // ---- RERA (first: its numbers contain digits that the other patterns would otherwise read)
  { kind: 'rera', re: /\b(?:rc\/rep\/)?h?-?rera[/-][a-z]{2,4}[/-][\w/-]{3,40}\b/gi },
  { kind: 'rera', re: /\b(?:ggm|pkl|gr?gm)\/\d{1,4}\/\d{1,4}\/\d{4}\/\d{1,4}\b/gi },
  { kind: 'rera', re: /\b(?:h-?)?rera\b(?:\s*(?:registration|regn?\.?|reg\.?|no\.?|number|id|#)){1,3}\s*[:.-]?\s*[a-z0-9][a-z0-9/.-]{3,40}/gi },
  { kind: 'rera', re: /\b(?:h-?)?rera[\s-]*(?:approved|registered|certified|compliant|verified|sanctioned)\b|\b(?:approved|registered|certified)\s+(?:by|with|under)\s+(?:h-?)?rera\b/gi, vague: true, forbidden: 'States a RERA status. HomzRealtor content never says a project "is RERA approved"; show the registration and its source instead.' },
  { kind: 'rera', re: /\b(?:h-?)?rera\b/gi, vague: true },

  // ---- investment returns
  { kind: 'returns', re: new RegExp(String.raw`\b${NUM}\s*(?:%|per\s*cent|percent)\s*(?:p\.?a\.?\s*)?(?:annual\s+|rental\s+|net\s+|gross\s+)?(?:yield|returns?|roi|appreciation|growth|cagr|irr)\b`, 'gi'), quantity: parsePercent },
  { kind: 'returns', re: new RegExp(String.raw`\b(?:yields?|returns?|roi|appreciation|cagr|irr)\s+(?:of\s+|up\s*to\s+|around\s+|about\s+)?${NUM}\s*(?:%|per\s*cent|percent)`, 'gi'), quantity: parsePercent },
  { kind: 'returns', re: /\b(?:assured|guaranteed|fixed|high|double)\s+(?:rental\s+)?(?:returns?|yield|income|appreciation)\b/gi, vague: true },

  // ---- possession / completion dates
  { kind: 'possession', re: new RegExp(String.raw`\b(?:possession|handover|hand-over|completion|delivery|ready(?:\s+to\s+move)?)\s+(?:date\s+)?(?:is\s+|expected\s+|scheduled\s+|planned\s+)?(?:by|in|from|on|before|after|of|:)?\s*(?:(?:the\s+)?(?:end|middle|start|beginning)\s+of\s+)?(?:(?:${MONTHS})[\s,.-]*\d{2,4}|q[1-4][\s,-]*\d{2,4}|(?:19|20)\d{2})\b`, 'gi') },

  // ---- prices (currency mark, crore/lakh words, rates)
  { kind: 'price', re: new RegExp(String.raw`(?:₹|\brs\.?|\binr)\s*${NUM}\s*(?:crores?|crs?|cr|lakhs?|lacs?|lac|l|k|thousand|mn|million)?\b(?:\s*(?:\/|per|a)\s*(?:sq\.?\s*ft|sqft|sq\.?\s*feet|square\s*f(?:ee|oo)t|psf|sq\.?\s*m|sqm|sq\.?\s*yds?|gaj|month|mo|mth|year|yr|annum))?\.?`, 'gi'), quantity: parseMoney },
  { kind: 'price', re: new RegExp(String.raw`\b${NUM}\s*(?:crores?|crs?|cr|lakhs?|lacs?|lac)\b(?:\s*(?:\/|per|a)\s*(?:sq\.?\s*ft|sqft|month|year))?`, 'gi'), quantity: parseMoney },
  { kind: 'price', re: new RegExp(String.raw`\b${NUM}\s*(?:\/|per)\s*(?:sq\.?\s*ft|sqft|square\s*f(?:ee|oo)t|psf)\b`, 'gi'), quantity: parseMoney },
  { kind: 'price', re: /\b(?:price|prices|priced|rate|rates|rent|rents|cost|costs|asking|budget)\s+(?:starts?|starting|begins?|from|at|of|is|are)\s+(?:at\s+|from\s+)?(?:just\s+|only\s+)?(?:₹|rs\.?|inr)?\s*\d/gi },

  // ---- counts the site computes (they change daily)
  { kind: 'count', re: new RegExp(String.raw`\b${NUM}\+?\s+(?:verified\s+|live\s+|new\s+|ready\s+to\s+move\s+)?(?:flats|apartments|homes|houses|properties|listings|plots|villas|units|projects|societies|options|builder\s+floors|rentals)\b`, 'gi') },

  // ---- distances and travel times
  { kind: 'distance', re: new RegExp(String.raw`\b${NUM}(?:\s*(?:-|to)\s*${NUM})?\s*-?\s*(?:kms?|kilomet(?:er|re)s?|mtrs?|met(?:er|re)s?|miles?)\b`, 'gi'), quantity: parseLength },
  { kind: 'distance', re: new RegExp(String.raw`\b${NUM}(?:\s*(?:-|to)\s*${NUM})?\s*m\b(?=\s+(?:from|away|to|of|walk|distance))`, 'gi'), quantity: parseLength },
  { kind: 'distance', re: new RegExp(String.raw`\b${NUM}(?:\s*(?:-|to)\s*${NUM})?\s*-?\s*(?:mins?|minutes?|hrs?|hours?)\b(?:\s+(?:drive|walk|walking|ride|commute|away|from|to|by\s+(?:car|road|metro)))?`, 'gi'), quantity: parseDuration },
  { kind: 'distance', re: /\b(?:walking\s+distance|minutes?\s+(?:away|from|to)|close\s+proximity|stone'?s\s+throw|next\s+door\s+to|a\s+short\s+(?:drive|walk)|just\s+off|adjacent\s+to|opposite\s+(?:to\s+)?the|well[\s-]connected\s+to)\b/gi, vague: true },
];

/** Every sensitive claim in `text`, in reading order. Overlapping matches keep the first (most specific) pattern. */
export function detectClaims(text: string): Claim[] {
  if (!text) return [];
  const out: Claim[] = [];
  const taken: [number, number][] = [];
  for (const p of PATTERNS) {
    for (const m of text.matchAll(p.re)) {
      const start = m.index ?? 0;
      const raw = m[0].replace(/[\s.,;:]+$/, '');
      const end = start + raw.length;
      if (!raw.trim() || taken.some(([a, b]) => start < b && end > a)) continue;
      taken.push([start, end]);
      out.push({ kind: p.kind, text: raw.trim(), start, end, quantity: p.quantity ? p.quantity(raw) : null, vague: Boolean(p.vague), ...(p.forbidden ? { forbidden: p.forbidden } : {}) });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

export interface ClaimReview {
  /** a person must approve the text before it is published */
  requiresApproval: boolean;
  claims: Claim[];
  /** plain-words reasons, one per kind found */
  reasons: string[];
}

/** The approval rule applied to one proposed text. */
export function reviewClaims(text: string): ClaimReview {
  const claims = detectClaims(text);
  const kinds = [...new Set(claims.map((c) => c.kind))];
  const reasons = kinds.map((k) => {
    const examples = claims.filter((c) => c.kind === k).slice(0, 3).map((c) => `"${c.text}"`).join(', ');
    return `It states a ${CLAIM_LABELS[k]} (${examples}).`;
  });
  for (const c of claims) if (c.forbidden && !reasons.includes(c.forbidden)) reasons.push(c.forbidden);
  return { requiresApproval: claims.length > 0, claims, reasons };
}

/** Text with each claim wrapped, for showing a person exactly what to check: [[price: ₹1.2 Cr]]. */
export function markClaims(text: string, claims = detectClaims(text)): string {
  let out = '';
  let at = 0;
  for (const c of claims) {
    out += `${text.slice(at, c.start)}[[${c.kind}: ${text.slice(c.start, c.end)}]]`;
    at = c.end;
  }
  return out + text.slice(at);
}
