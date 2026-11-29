import { detectClaims, type Claim } from './claims';
import { quantitiesIn, sameQuantity, type Quantity } from './numbers';

/**
 * Grounding: for each claim in a proposed text, is the same figure stated by a source we trust (the page itself, the
 * site's own data, facts the owner supplied)? A grounded claim can still be wrong (the page can be stale), which is why
 * sensitive claims always go to a person; grounding tells that person where to look and flags the claims nothing backs.
 */

export interface GroundingSource {
  /** e.g. "page text", "structured data", "listing feed", "owner's facts" */
  name: string;
  text: string;
}

export interface GroundedClaim {
  claim: Pick<Claim, 'kind' | 'text' | 'vague'>;
  status: 'grounded' | 'qualifier_dropped' | 'not_found' | 'vague';
  /** the source and the words around the matching figure */
  evidence: { source: string; excerpt: string } | null;
  detail: string;
}

/** Words that soften a figure, read only right next to it: before ("from ₹1.2 Cr", "approx. 2 km") or after ("₹1.2 Cr onwards"). */
const PRE_QUALIFIER = /\b(nearest|nearby|near|approx(?:imately|\.)?|about|around|roughly|estimated|expected|indicative|up\s?to|upto|starting(?:\s+(?:at|from))?|from|may|might|typically|usually|average|median|nearly|almost|over|under|within|less\s+than|more\s+than|below|above)\b[^\d₹]{0,12}$/i;
const POST_QUALIFIER = /^[^a-z]{0,3}(onwards|approx(?:imately|\.)?|or\s+so|on\s+average|\(approx)/i;
const hedgeAt = (text: string, start: number, end: number): string | null =>
  PRE_QUALIFIER.exec(text.slice(Math.max(0, start - 28), start))?.[1] ?? POST_QUALIFIER.exec(text.slice(end, end + 16))?.[1] ?? null;

const kindOf = (q: Quantity | null): Quantity['kind'] | null => q?.kind ?? null;

function excerptAround(text: string, needle: string): { at: number; excerpt: string } | null {
  const i = text.toLowerCase().indexOf(needle.toLowerCase());
  if (i < 0) return null;
  return { at: i, excerpt: text.slice(Math.max(0, i - 60), i + needle.length + 60).replace(/\s+/g, ' ').trim() };
}

/** Finds where a source states the same figure as the claim (by value, not spelling). */
function findFigure(c: Claim, src: GroundingSource): { excerpt: string; hedge: string | null } | null {
  const kind = kindOf(c.quantity);
  if (!kind || !c.quantity) {
    const hit = excerptAround(src.text, c.text);
    return hit ? { excerpt: hit.excerpt, hedge: hedgeAt(src.text, hit.at, hit.at + c.text.length) } : null;
  }
  // scan the source in windows: a figure on the page is matched by value and unit
  const text = src.text;
  const re = /(?:₹|\brs\.?\s*|\binr\s*)?\d[\d,]*(?:\.\d+)?/gi;
  for (const m of text.matchAll(re)) {
    const at = m.index ?? 0;
    if (at > 0 && /[\d.,]/.test(text[at - 1]!)) continue;
    const q = quantitiesIn(text.slice(at, at + 48), kind)[0];
    if (q && sameQuantity(q, c.quantity)) {
      return { excerpt: text.slice(Math.max(0, at - 60), at + 80).replace(/\s+/g, ' ').trim(), hedge: hedgeAt(text, at, at + m[0].length + 8) };
    }
  }
  return null;
}

/** Grounds every claim of `text` against `sources`, in order of trust. */
export function groundClaims(text: string, sources: GroundingSource[]): GroundedClaim[] {
  const out: GroundedClaim[] = [];
  for (const c of detectClaims(text)) {
    const claim = { kind: c.kind, text: c.text, vague: c.vague };
    if (c.vague) {
      const hit = sources.map((s) => ({ s, h: excerptAround(s.text, c.text) })).find((x) => x.h);
      out.push({ claim, status: 'vague', evidence: hit ? { source: hit.s.name, excerpt: hit.h!.excerpt } : null, detail: hit ? `The ${hit.s.name} uses the same words. It states no figure, so check that it is true for this page.` : 'It states no figure, so nothing can confirm it. Check that it is true for this page, or remove it.' });
      continue;
    }
    let found: { source: string; excerpt: string; hedge: string | null } | null = null;
    for (const s of sources) {
      const f = findFigure(c, s);
      if (f) {
        found = { source: s.name, ...f };
        break;
      }
    }
    if (!found) {
      out.push({ claim, status: 'not_found', evidence: null, detail: `"${c.text}" is not stated by the ${sources.map((s) => s.name).join(', ') || 'sources'}. Confirm it from a reliable source before approving, or remove it.` });
      continue;
    }
    // the page hedges the figure ("from ₹1.2 Cr", "approx. 2 km") but the new text states it flatly
    const pageHedge = found.hedge;
    if (pageHedge && !hedgeAt(text, c.start, c.end)) {
      out.push({ claim, status: 'qualifier_dropped', evidence: { source: found.source, excerpt: found.excerpt }, detail: `The ${found.source} says "${pageHedge}" next to this figure; the new text drops it, so the claim is stronger than the source's.` });
      continue;
    }
    out.push({ claim, status: 'grounded', evidence: { source: found.source, excerpt: found.excerpt }, detail: `The same figure is in the ${found.source}. It can still be out of date: check it is current.` });
  }
  return out;
}

/** True when every figure is backed by a source and no qualifier was dropped. */
export const fullyGrounded = (g: GroundedClaim[]) => g.every((x) => x.status === 'grounded');
