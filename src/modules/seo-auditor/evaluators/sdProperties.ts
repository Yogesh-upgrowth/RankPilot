import type { SdSection, StructuredDataKb } from '../types';
import { hasValue, typesOf } from './context';

/**
 * Checks JSON-LD items against Google's own Required / Recommended property tables (docs/seo/structured-data-types.json,
 * produced by scripts/ingest-structured-data.ts from the 31 structured-data feature pages). Nothing here is hand-typed per type.
 */
export interface SdItem {
  node: Record<string, unknown>;
  types: string[];
  /** reached as the value of another item's property (not a top-level / @graph item) */
  nested: boolean;
  /** types of the items that contain this one, outermost first */
  ancestors: string[];
  /** last element of its array (Google: a breadcrumb's last ListItem may omit "item") */
  last: boolean;
}

export interface SdFinding {
  type: string;
  feature: string;
  featureUrl: string;
  nested: boolean;
  missingRequired: string[];
  missingRecommended: string[];
}

/** All items in the JSON-LD, remembering whether each is nested inside another item. */
export function collectItems(jsonLd: unknown[]): SdItem[] {
  const out: SdItem[] = [];
  const walk = (n: unknown, nested: boolean, depth: number, last = false, ancestors: string[] = []) => {
    if (!n || typeof n !== 'object' || depth > 8) return;
    if (Array.isArray(n)) return n.forEach((x, i) => walk(x, nested, depth + 1, i === n.length - 1, ancestors));
    const o = n as Record<string, unknown>;
    const types = typesOf(o);
    if (types.length) out.push({ node: o, types, nested, last, ancestors });
    const below = types.length ? [...ancestors, ...types] : ancestors;
    for (const [k, v] of Object.entries(o)) {
      if (v && typeof v === 'object') walk(v, k === '@graph' ? nested : true, depth + 1, false, below);
    }
  };
  walk(jsonLd, false, 0);
  return out;
}

/** Value at a dotted path ("offers.price", "reviewRating.ratingValue"); arrays are searched, any element having the value counts. */
export function hasPath(node: unknown, path: string): boolean {
  const go = (n: unknown, parts: string[]): boolean => {
    if (Array.isArray(n)) return n.some((x) => go(x, parts));
    if (!parts.length) return hasValue(n);
    if (!n || typeof n !== 'object') return false;
    const [head, ...rest] = parts;
    return go((n as Record<string, unknown>)[head!], rest);
  };
  return go(node, path.split('.'));
}

interface Indexed {
  section: SdSection;
  feature: { id: string; title: string; url: string; types: Set<string> };
}

export function indexByType(sd: StructuredDataKb): Map<string, Indexed[]> {
  const m = new Map<string, Indexed[]>();
  for (const f of sd.features)
    for (const s of f.sections)
      for (const t of s.types) {
        const list = m.get(t) ?? [];
        list.push({ section: s, feature: { id: f.id, title: f.title, url: f.url, types: new Set([...f.primaryTypes, ...f.sections.flatMap((x) => x.types)]) } });
        m.set(t, list);
      }
  return m;
}

function missingRequired(it: SdItem, s: SdSection): string[] {
  const missing: string[] = [];
  const req = s.required.filter((r) => !(r.conditional && it.nested) && !(r.name === 'item' && it.last && it.types.includes('ListItem')));
  if (s.requiredMode === 'any' && req.length) {
    if (!req.some((r) => r.name === '@type' || hasPath(it.node, r.name))) missing.push(`one of ${req.map((r) => r.name).join(' / ')}`);
  } else {
    for (const r of req) if (r.name !== '@type' && !hasPath(it.node, r.name)) missing.push(r.name);
  }
  for (const group of s.requiredOneOf) if (!group.some((g) => hasPath(it.node, g))) missing.push(`one of ${group.join(' / ')}`);
  return missing;
}

export interface SdReport {
  itemsChecked: number;
  /** items for which no non-limited feature definition was satisfied */
  notEligible: SdFinding[];
  /** items eligible for a feature whose recommended properties are partly absent */
  recommendedGaps: SdFinding[];
  /** item types in the markup that Google's feature pages do not define properties for */
  uncheckedTypes: string[];
}

/** Recommended Organization properties that only apply to merchant (shopping) listings; a non-shop site is not expected to have them. */
const MERCHANT_ONLY = new Set(['hasMerchantReturnPolicy', 'hasMemberProgram', 'hasShippingService', 'returnPolicy']);

/**
 * For each item, finds the Google feature definitions for its type(s). An item is fine when it satisfies at least one non-limited
 * definition (the same type appears on several feature pages with different requirements). When none is satisfied it is reported
 * against the closest one (fewest missing required properties).
 */
export function checkStructuredData(jsonLd: unknown[], sd: StructuredDataKb): SdReport {
  const index = indexByType(sd);
  const report: SdReport = { itemsChecked: 0, notEligible: [], recommendedGaps: [], uncheckedTypes: [] };
  const unchecked = new Set<string>();
  for (const it of collectItems(jsonLd)) {
    // A nested item is judged only against features that also cover the item containing it (a Question inside an FAQPage is not a
    // Quiz question); otherwise a type shared by several features would be held to requirements of a feature the page is not using.
    const defs = it.types.flatMap((t) => (index.get(t) ?? []).filter((d) => !d.section.limited && (!it.nested || !it.ancestors.length || it.ancestors.some((a) => d.feature.types.has(a)))).map((d) => ({ ...d, type: t })));
    if (!defs.length) {
      for (const t of it.types) unchecked.add(t);
      continue;
    }
    report.itemsChecked++;
    const scored = defs.map((d) => ({ d, miss: missingRequired(it, d.section) }));
    const ok = scored.filter((x) => !x.miss.length);
    const mk = (x: { d: (typeof defs)[number]; miss: string[] }): SdFinding => ({
      type: x.d.type,
      feature: x.d.feature.title,
      featureUrl: x.d.feature.url,
      nested: it.nested,
      missingRequired: x.miss,
      missingRecommended: x.d.section.recommended.map((r) => r.name).filter((r) => !MERCHANT_ONLY.has(r) && !hasPath(it.node, r)),
    });
    if (!ok.length) {
      report.notEligible.push(mk(scored.sort((a, b) => a.miss.length - b.miss.length)[0]!));
      continue;
    }
    // the satisfied definition with the fewest absent recommended properties
    const best = ok.map(mk).sort((a, b) => a.missingRecommended.length - b.missingRecommended.length)[0]!;
    if (best.missingRecommended.length) report.recommendedGaps.push(best);
  }
  report.uncheckedTypes = [...unchecked];
  return report;
}
