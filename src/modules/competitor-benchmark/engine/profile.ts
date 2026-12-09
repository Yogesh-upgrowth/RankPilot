import type { ExtractedPage } from '../../scraper/types';
import type { ExtractedSnapshot } from '../../seo-auditor/types';
import type { PageProfile } from '../types';
import { filterOutline } from './topics';

/**
 * The facts a profile is built from, whatever the source: a page fetched now (ExtractedPage) or the audit's stored
 * snapshot of our own page. A value the source does not have is null, never 0.
 */
export interface PageFacts {
  title: string | null;
  metaDescription: string | null;
  siteName: string | null;
  headings: { level: number; text: string }[];
  text: string;
  textTruncated: boolean;
  wordCount: number | null;
  images: { src: string; width: number | null; height: number | null }[] | null;
  tables: { rows: number; columns: number }[] | null;
  lists: { items: string[] }[] | null;
  jsonLd: unknown[];
  /** types found anywhere in the markup (used only when the JSON-LD itself is not available) */
  allTypes: string[];
}

export function factsFromExtracted(p: ExtractedPage): PageFacts {
  return {
    title: p.seo.title,
    metaDescription: p.seo.metaDescription,
    siteName: p.structuredData.openGraph['og:site_name'] ?? null,
    headings: p.headings.items,
    text: p.content.article.text ?? '',
    textTruncated: false,
    wordCount: p.content.article.method === 'none' ? null : p.content.article.wordCount,
    images: p.images.map((i) => ({ src: i.src || i.dataSrc || '', width: i.width, height: i.height })),
    tables: p.content.page.tables,
    lists: p.content.article.lists,
    jsonLd: p.structuredData.jsonLd,
    allTypes: p.structuredData.schemaTypes,
  };
}

/** Our page from the stored audit, when it cannot be fetched again. Tables and lists were not stored, so they are null. */
export function factsFromSnapshot(s: ExtractedSnapshot): PageFacts {
  return {
    title: s.seo.title,
    metaDescription: s.seo.metaDescription,
    siteName: s.structuredData.openGraph['og:site_name'] ?? null,
    headings: s.headings.items,
    text: s.mainContent.text ?? '',
    textTruncated: s.mainContent.textTruncated,
    wordCount: s.mainContent.method === 'none' ? null : s.mainContent.wordCount,
    images: s.images.itemsTruncated ? null : s.images.items.map((i) => ({ src: i.src, width: i.width, height: i.height })),
    tables: null,
    lists: null,
    jsonLd: s.structuredData.jsonLdTruncated ? [] : s.structuredData.jsonLd,
    allTypes: [...s.structuredData.schemaTypes, ...s.structuredData.microdataTypes, ...s.structuredData.rdfaTypes],
  };
}

/** Page-level types worth comparing. Nested-only types (Offer, ListItem, Question, PostalAddress...) are ignored. */
export const SCHEMA_WHITELIST = [
  'FAQPage', 'BreadcrumbList', 'ItemList', 'CollectionPage', 'Product', 'Article', 'BlogPosting', 'NewsArticle', 'Organization',
  'LocalBusiness', 'RealEstateAgent', 'RealEstateListing', 'Residence', 'ApartmentComplex', 'VideoObject', 'HowTo', 'Review', 'AggregateRating', 'WebSite',
] as const;
const WHITELIST = new Set<string>(SCHEMA_WHITELIST);

type Node = Record<string, unknown>;
const isNode = (v: unknown): v is Node => !!v && typeof v === 'object' && !Array.isArray(v);
const typesOf = (n: Node): string[] => {
  const t = n['@type'];
  const list = Array.isArray(t) ? t : [t];
  return list.filter((x): x is string => typeof x === 'string').map((x) => x.replace(/^https?:\/\/schema\.org\//, ''));
};

/** Top-level nodes of the JSON-LD blocks: each block, each item of a top-level array, each item of an @graph. */
function topNodes(jsonLd: unknown[]): Node[] {
  const out: Node[] = [];
  const add = (v: unknown) => {
    if (Array.isArray(v)) v.forEach(add);
    else if (isNode(v)) {
      if (Array.isArray(v['@graph'])) (v['@graph'] as unknown[]).forEach(add);
      else out.push(v);
    }
  };
  jsonLd.forEach(add);
  return out;
}

/** Every node, depth-limited, for finding an ItemList or FAQ inside mainEntity. */
function allNodes(jsonLd: unknown[], maxDepth = 5): Node[] {
  const out: Node[] = [];
  const walk = (v: unknown, d: number) => {
    if (d > maxDepth) return;
    if (Array.isArray(v)) v.forEach((x) => walk(x, d + 1));
    else if (isNode(v)) {
      out.push(v);
      for (const x of Object.values(v)) if (typeof x === 'object') walk(x, d + 1);
    }
  };
  jsonLd.forEach((b) => walk(b, 0));
  return out;
}

export function schemaTypesOf(f: Pick<PageFacts, 'jsonLd' | 'allTypes'>): string[] {
  const types = new Set<string>();
  for (const n of topNodes(f.jsonLd)) for (const t of typesOf(n)) if (WHITELIST.has(t)) types.add(t);
  // a page's mainEntity is part of what the page is ("CollectionPage" whose mainEntity is an ItemList)
  for (const n of topNodes(f.jsonLd)) {
    const me = n.mainEntity;
    for (const m of Array.isArray(me) ? me : [me]) if (isNode(m)) for (const t of typesOf(m)) if (WHITELIST.has(t)) types.add(t);
  }
  if (!f.jsonLd.length) for (const t of f.allTypes) if (WHITELIST.has(t) && t !== 'AggregateRating' && t !== 'Review') types.add(t);
  return [...types].sort();
}

function itemCountOf(jsonLd: unknown[]): number | null {
  let best: number | null = null;
  for (const n of allNodes(jsonLd)) {
    if (!typesOf(n).includes('ItemList')) continue;
    const declared = typeof n.numberOfItems === 'number' && n.numberOfItems >= 0 ? n.numberOfItems : null;
    const listed = Array.isArray(n.itemListElement) ? n.itemListElement.length : null;
    const v = declared ?? listed;
    if (v !== null) best = Math.max(best ?? 0, v);
  }
  return best;
}

function faqQuestionsFromSchema(jsonLd: unknown[]): string[] {
  const out: string[] = [];
  for (const n of allNodes(jsonLd)) {
    if (!typesOf(n).includes('FAQPage')) continue;
    const me = n.mainEntity;
    for (const q of Array.isArray(me) ? me : [me]) if (isNode(q) && typeof q.name === 'string') out.push(q.name.trim());
  }
  return out;
}

const FAQ_HEADING = /\bfaqs?\b|frequently asked|common questions|questions (and|&) answers/i;
const SMALL = 100;
const NOT_CONTENT_IMAGE = /^data:|\.svg(\?|#|$)|logo|icon|sprite|avatar|placeholder|spacer|blank\.|pixel|badge|flag|loader|loading/i;

function contentImages(images: PageFacts['images']): number | null {
  if (!images) return null;
  const seen = new Set<string>();
  for (const i of images) {
    if (!i.src || NOT_CONTENT_IMAGE.test(i.src)) continue;
    if ((i.width !== null && i.width < SMALL) || (i.height !== null && i.height < SMALL)) continue;
    seen.add(i.src.split('?')[0]!);
  }
  return seen.size;
}

/** The comparable profile of one page. The same function runs on our page and on every competitor. */
export function profileOf(f: PageFacts): PageProfile {
  const filtered = filterOutline(f.headings);
  const h1 = f.headings.find((h) => h.level === 1)?.text.replace(/\s+/g, ' ').trim() || null;
  const schemaTypes = schemaTypesOf(f);
  const schemaQuestions = faqQuestionsFromSchema(f.jsonLd);
  const questionHeadings = f.headings.filter((h) => h.level >= 2 && h.level <= 4 && /\?\s*$/.test(h.text)).map((h) => h.text.replace(/\s+/g, ' ').trim());
  const via: PageProfile['faq']['via'] = [];
  if (schemaTypes.includes('FAQPage') || schemaQuestions.length) via.push('FAQPage');
  if (f.headings.some((h) => FAQ_HEADING.test(h.text))) via.push('heading');
  if (questionHeadings.length >= 3) via.push('questions');
  return {
    title: f.title?.trim() || null,
    metaDescription: f.metaDescription?.trim() || null,
    h1,
    outline: filtered.outline,
    wordCount: f.wordCount,
    images: contentImages(f.images),
    tables: f.tables ? f.tables.filter((t) => t.rows >= 3 && t.columns >= 2).length : null,
    lists: f.lists ? f.lists.filter((l) => l.items.length >= 3).length : null,
    faq: { present: via.length > 0, via, questions: [...new Set([...schemaQuestions, ...questionHeadings])].slice(0, 20) },
    schemaTypes,
    itemCount: itemCountOf(f.jsonLd),
    repeatedHeadings: filtered.repeated,
  };
}
