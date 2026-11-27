/**
 * Builds docs/seo/structured-data-types.json from Google's structured-data feature pages.
 *
 * Every feature page ("Article", "Breadcrumb", "Product snippet", "Event", "Recipe", ...) documents, per schema.org type, a table of
 * Required properties and a table of Recommended properties. This script reads those tables directly, so the structured-data rules are
 * Google's own lists and not hand-typed ones, and they can be refreshed whenever Google changes a page:
 *
 *   npm run script:ingest-sd
 *
 * Audits never fetch these pages: they use the stored JSON. Review the diff after a refresh, then bump the knowledge-base version.
 */
import fs from 'node:fs';
import path from 'node:path';
import { load } from 'cheerio';

const OUT = path.resolve(__dirname, '../docs/seo/structured-data-types.json');
const BASE = 'https://developers.google.com';
/** Pages in the structured-data section that are not feature definitions. */
const SKIP = /(intro-structured-data|sd-policies|search-gallery|generate-structured-data-with-javascript|carousels-beta)$/;

interface Section {
  /** schema.org type this section describes (a heading that names a type, else the page's primary types) */
  types: string[];
  heading: string;
  /** a property listed as required; conditional ones ("if the review is not nested") apply only to stand-alone items */
  required: { name: string; conditional?: boolean }[];
  /** groups of which at least ONE property is required ("You must include one of the following properties: a b c") */
  requiredOneOf: string[][];
  /** "Required (choose one)" in the table header: any single listed property satisfies the requirement */
  requiredMode: 'all' | 'any';
  recommended: { name: string }[];
  /** true for beta / limited-access / merchant-only variants that must not be treated as the default requirement */
  limited: boolean;
}
interface Feature {
  id: string;
  url: string;
  title: string;
  googleLastUpdated: string | null;
  primaryTypes: string[];
  sections: Section[];
}

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
const TYPE_NAME = /^[A-Z][A-Za-z0-9]+$/;

/** "Article (Article, NewsArticle, BlogPosting) structured data" -> ["Article", "NewsArticle", "BlogPosting"] */
function primaryTypes(h1: string): string[] {
  const m = /\(([^)]+)\)/.exec(h1);
  if (!m) return [];
  return m[1]!.split(/[,/]| or /).map((x) => clean(x)).filter((x) => TYPE_NAME.test(x));
}

/** The type(s) a heading refers to: an explicit type name ("BreadcrumbList", "ListItem", "Book (Work)"), else the page's primary types. */
function typesOfHeading(heading: string, primary: string[]): string[] {
  const h = clean(heading).replace(/\bobjects?\b/i, '').trim();
  const explicit = h.split(/[\s(,)/]+/).filter((w) => TYPE_NAME.test(w) && !['Structured', 'Required', 'Recommended', 'Supported'].includes(w));
  const direct = /^[A-Z][A-Za-z0-9]+( \(.*\))?$/.test(h) ? [h.split(' ')[0]!] : [];
  return direct.length ? direct : explicit.length && /^[A-Z][A-Za-z0-9]+( |$)/.test(h) ? [explicit[0]!] : primary;
}

async function ingest(urlPath: string): Promise<Feature | null> {
  const res = await fetch(`${BASE}${urlPath}?hl=en`, { headers: { 'accept-language': 'en' } });
  if (res.status !== 200) return null;
  const html = await res.text();
  const $ = load(html);
  const h1 = clean($('h1').first().text());
  const primary = primaryTypes(h1);
  const sections: Section[] = [];
  let ctx = '';
  $('article')
    .first()
    .find('h2,h3,h4,table')
    .each((_, el) => {
      if (el.tagName !== 'table') {
        ctx = clean($(el).text());
        return;
      }
      const rows = $(el).find('tr').toArray();
      if (rows.length < 2) return;
      const head = clean($(rows[0]).text());
      const isReq = /^required/i.test(head);
      const isRec = /^recommended/i.test(head);
      if (!isReq && !isRec) return;
      const props: { name: string; conditional: boolean }[] = [];
      const oneOf: string[][] = [];
      for (const r of rows.slice(1)) {
        const cells = $(r).find('td,th').toArray().map((c) => clean($(c).text()));
        const first = cells[0] ?? '';
        const rest = cells.slice(1).join(' ');
        // prose rows: "You must include one of the following properties: review aggregateRating offers"
        const group = /(?:one of the following properties|at least one of the following properties)\s*:?\s*((?:[a-z][A-Za-z0-9.]*\s+)+?)(?:You |Add |If |The |For |\.|$)/.exec(rest);
        if (group) {
          const names = group[1]!.trim().split(/\s+/).filter((n) => /^[a-z][A-Za-z0-9.]*$/.test(n));
          if (names.length >= 2) oneOf.push(names);
          continue;
        }
        const token = first.split(' ')[0]!;
        // schema.org properties start lower-case; "Two statements about..." and type names are not properties
        if (!/^[a-z@][A-Za-z0-9_.@]*$/.test(token)) continue;
        props.push({ name: token, conditional: first.length > token.length && /(?:^|[ (])(if|unless|or parent)(?:[ )]|$)/i.test(first) });
      }
      if (!props.length && !oneOf.length) return;
      const types = typesOfHeading(ctx, primary);
      // a section that cannot be attributed to a schema.org type (no type in its heading or in the page title) is not stored
      if (!types.length) return;
      let s = sections.find((x) => x.heading === ctx && x.types.join() === types.join());
      if (!s) {
        s = { types, heading: ctx, required: [], requiredOneOf: [], requiredMode: 'all', recommended: [], limited: /merchant/.test(urlPath) || /beta/i.test(h1) || /beta|limited access|merchant|carousel \(/i.test(`${ctx} ${head}`) };
        sections.push(s);
      }
      if (isReq) {
        s.required.push(...props.map((p) => (p.conditional ? { name: p.name, conditional: true } : { name: p.name })));
        s.requiredOneOf.push(...oneOf);
        if (/choose|one of|at least/i.test(head)) s.requiredMode = 'any';
      } else s.recommended.push(...props.map((p) => ({ name: p.name })));
      if (/beta/i.test(head)) s.limited = true;
    });
  if (!sections.length) return null;
  return {
    id: urlPath.split('/').pop()!,
    url: `${BASE}${urlPath}`,
    title: h1,
    googleLastUpdated: /Last updated (\d{4}-\d{2}-\d{2})/.exec(html)?.[1] ?? null,
    primaryTypes: primary,
    sections,
  };
}

async function main() {
  const idx = await fetch(`${BASE}/search/docs/appearance/structured-data/search-gallery?hl=en`, { headers: { 'accept-language': 'en' } });
  const $ = load(await idx.text());
  const paths = new Set<string>();
  $('a[href]').each((_, a) => {
    const h = ($(a).attr('href') ?? '').split('#')[0]!.split('?')[0]!;
    if (/^\/search\/docs\/appearance\/structured-data\/[a-z0-9-]+$/.test(h) && !SKIP.test(h)) paths.add(h);
  });
  const features: Feature[] = [];
  const skipped: string[] = [];
  for (const p of [...paths].sort()) {
    const f = await ingest(p).catch(() => null);
    if (f) features.push(f);
    else skipped.push(p);
  }
  const out = { generatedAt: new Date().toISOString().slice(0, 10), source: `${BASE}/search/docs/appearance/structured-data/search-gallery`, featureCount: features.length, skippedPages: skipped, features };
  fs.writeFileSync(OUT, `${JSON.stringify(out, null, 1)}\n`);
  const tables = features.reduce((n, f) => n + f.sections.length, 0);
  console.log(`${features.length} feature pages, ${tables} type sections, ${skipped.length} pages without property tables (${skipped.map((s) => s.split('/').pop()).join(', ')})`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
