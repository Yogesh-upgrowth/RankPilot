import type { Patch } from './hubs';
import { addImport } from './overrides';

/**
 * The publish path for NEW guide pages. A guide is data, not code: RankPilot writes its text (title, description,
 * sections, questions, links to related pages) to `lib/rankpilot/guides.json`, and the site renders it at
 * /guides/<slug> with one small route. The first pull request installs that route and a validating helper (once);
 * after that, every new guide is a one-file data change. Nothing is merged by RankPilot.
 *
 * The helper refuses anything that is not plain text (no HTML, no braces) and any link that is not a path on the site,
 * so a bad entry is dropped, never rendered.
 */

export const GUIDES_DIR = 'lib/rankpilot';
export const GUIDES_DATA = `${GUIDES_DIR}/guides.json`;
export const GUIDES_HELPER = `${GUIDES_DIR}/guides.ts`;
export const GUIDES_ROUTE = 'app/guides/[slug]/page.tsx';
export const GUIDES_VERSION_MARK = 'RankPilot guides helper v1';

export interface GuideEntry {
  slug: string;
  topic: string;
  title: string;
  description: string;
  h1: string;
  intro: string;
  sections: { heading: string; paragraphs: string[]; bullets?: string[] }[];
  faqs: { q: string; a: string }[];
  /** pages of the site this guide links to, as paths */
  related: { url: string; label: string }[];
  disclosure: string;
  createdAt: string;
  updatedAt: string;
}

export interface GuideData {
  version: 1;
  guides: GuideEntry[];
}

export const emptyGuideData = (): GuideData => ({ version: 1, guides: [] });
export const serializeGuides = (d: GuideData) => `${JSON.stringify({ version: 1, guides: [...d.guides].sort((a, b) => a.slug.localeCompare(b.slug)) }, null, 2)}\n`;

const lines = (...l: string[]) => `${l.join('\n')}\n`;

export const GUIDES_HELPER_SOURCE = lines(
  `// Added by RankPilot (${GUIDES_VERSION_MARK}). Guides people search for, written from what they ask on Google, Reddit and Quora,`,
  '// and merged by a person. They are listed in ./guides.json (data only) and shown at /guides/<slug>.',
  '// An entry that is not plain text, or that links anywhere but a path on this site, is ignored. To remove a guide, delete its entry.',
  'import data from "./guides.json";',
  '',
  'export type GuideSection = { heading: string; paragraphs: string[]; bullets?: string[] };',
  'export type Guide = {',
  '  slug: string;',
  '  topic: string;',
  '  title: string;',
  '  description: string;',
  '  h1: string;',
  '  intro: string;',
  '  sections: GuideSection[];',
  '  faqs: { q: string; a: string }[];',
  '  related: { url: string; label: string }[];',
  '  disclosure: string;',
  '  createdAt: string;',
  '  updatedAt: string;',
  '};',
  '',
  'const SLUG = /^[a-z0-9]+(?:-[a-z0-9]+){1,14}$/;',
  'const PLAIN = /^[^<>{}]+$/;',
  'const PATH = /^\\/[A-Za-z0-9_/-]{1,200}$/;',
  'const ok = (s: unknown, min: number, max: number): s is string => typeof s === "string" && s.length >= min && s.length <= max && PLAIN.test(s);',
  'const many = <T,>(a: unknown, min: number, max: number, f: (x: T) => boolean): a is T[] => Array.isArray(a) && a.length >= min && a.length <= max && a.every((x) => f(x as T));',
  '',
  'function valid(g: unknown): g is Guide {',
  '  const x = g as Guide;',
  '  return Boolean(',
  '    x && typeof x.slug === "string" && SLUG.test(x.slug) && ok(x.topic, 3, 150) && ok(x.title, 20, 70) && ok(x.description, 60, 170) && ok(x.h1, 15, 90) && ok(x.intro, 40, 700) &&',
  '    ok(x.disclosure, 20, 300) && ok(x.createdAt, 10, 40) && ok(x.updatedAt, 10, 40) &&',
  '    many<{ heading: string; paragraphs: string[]; bullets?: string[] }>(x.sections, 2, 10, (s) => ok(s?.heading, 4, 120) && many<string>(s.paragraphs, 1, 4, (p) => ok(p, 20, 900)) && (s.bullets === undefined || many<string>(s.bullets, 1, 8, (b) => ok(b, 4, 300)))) &&',
  '    many<{ q: string; a: string }>(x.faqs, 0, 10, (f) => ok(f?.q, 10, 200) && ok(f?.a, 20, 800)) &&',
  '    many<{ url: string; label: string }>(x.related, 0, 12, (r) => typeof r?.url === "string" && PATH.test(r.url) && ok(r?.label, 2, 120)),',
  '  );',
  '}',
  '',
  'const GUIDES: Guide[] = (((data as unknown as { guides?: unknown[] }).guides ?? []) as unknown[]).filter(valid);',
  '',
  '/** Every valid guide in guides.json. */',
  'export const rankpilotGuides = (): Guide[] => GUIDES;',
  '',
  '/** The guide with this slug, or undefined. Only guides listed in guides.json exist. */',
  'export const rankpilotGuide = (slug: string): Guide | undefined => GUIDES.find((g) => g.slug === slug);',
  '',
  '/** Sitemap entries for the guides (pass the site\'s base URL, without a trailing slash). */',
  'export function rankpilotGuideSitemap(base: string) {',
  '  return GUIDES.map((g) => ({ url: base + "/guides/" + g.slug, lastModified: new Date(g.updatedAt), changeFrequency: "monthly" as const, priority: 0.5 }));',
  '}',
);

/** The site a guide route is made for: its address without a trailing slash, and the name it signs its articles with. */
export interface GuideSite {
  origin: string;
  name: string;
}

const literal = (s: string) => JSON.stringify(s).replace(/</g, '\\u003c');

export const guidesRouteSource = (site: GuideSite): string => lines(
  `// Added by RankPilot (${GUIDES_VERSION_MARK}). Shows a guide listed in lib/rankpilot/guides.json at /guides/<slug>.`,
  'import type { Metadata } from "next";',
  'import Link from "next/link";',
  'import { notFound } from "next/navigation";',
  'import { rankpilotGuide, rankpilotGuides } from "../../../lib/rankpilot/guides";',
  '',
  'type PageParams = { params: Promise<{ slug: string }> };',
  '',
  `const SITE = ${literal(site.origin)};`,
  `const PUBLISHER = { "@type": "Organization", name: ${literal(site.name)}, url: SITE };`,
  '',
  'export const dynamicParams = false;',
  '',
  'export function generateStaticParams() {',
  '  return rankpilotGuides().map((g) => ({ slug: g.slug }));',
  '}',
  '',
  'export async function generateMetadata({ params }: PageParams): Promise<Metadata> {',
  '  const { slug } = await params;',
  '  const g = rankpilotGuide(slug);',
  '  if (!g) return {};',
  '  const url = SITE + "/guides/" + g.slug;',
  '  return {',
  '    title: g.title,',
  '    description: g.description,',
  '    alternates: { canonical: url },',
  '    openGraph: { title: g.title, description: g.description, url, type: "article", modifiedTime: g.updatedAt, publishedTime: g.createdAt },',
  '  };',
  '}',
  '',
  'const safeJson = (v: unknown) => JSON.stringify(v).replace(/</g, "\\\\u003c").replace(/>/g, "\\\\u003e").replace(/&/g, "\\\\u0026");',
  '',
  'export default async function GuidePage({ params }: PageParams) {',
  '  const { slug } = await params;',
  '  const g = rankpilotGuide(slug);',
  '  if (!g) notFound();',
  '  const url = SITE + "/guides/" + g.slug;',
  '  const graph: Record<string, unknown>[] = [',
  '    { "@type": "Article", headline: g.h1, description: g.description, datePublished: g.createdAt, dateModified: g.updatedAt, mainEntityOfPage: url, author: PUBLISHER, publisher: PUBLISHER },',
  '    { "@type": "BreadcrumbList", itemListElement: [{ "@type": "ListItem", position: 1, name: "Home", item: SITE }, { "@type": "ListItem", position: 2, name: g.h1, item: url }] },',
  '  ];',
  '  if (g.faqs.length) graph.push({ "@type": "FAQPage", mainEntity: g.faqs.map((f) => ({ "@type": "Question", name: f.q, acceptedAnswer: { "@type": "Answer", text: f.a } })) });',
  '  return (',
  '    <main className="mx-auto max-w-3xl px-4 py-8" data-rankpilot="guide">',
  '      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: safeJson({ "@context": "https://schema.org", "@graph": graph }) }} />',
  '      <nav aria-label="Breadcrumb" className="text-sm text-gray-600">',
  '        <Link href="/" className="underline">Home</Link> <span aria-hidden="true">/</span> <span>{g.h1}</span>',
  '      </nav>',
  '      <h1 className="mt-4 text-3xl font-semibold">{g.h1}</h1>',
  '      <p className="mt-4 text-lg">{g.intro}</p>',
  '      {g.sections.map((s) => (',
  '        <section key={s.heading} className="mt-8">',
  '          <h2 className="text-2xl font-semibold">{s.heading}</h2>',
  '          {s.paragraphs.map((p, i) => <p key={i} className="mt-3">{p}</p>)}',
  '          {s.bullets && s.bullets.length > 0 && <ul className="mt-3 list-disc pl-6">{s.bullets.map((b, i) => <li key={i}>{b}</li>)}</ul>}',
  '        </section>',
  '      ))}',
  '      {g.faqs.length > 0 && (',
  '        <section className="mt-8">',
  '          <h2 className="text-2xl font-semibold">Questions people ask</h2>',
  '          {g.faqs.map((f) => (',
  '            <div key={f.q} className="mt-4">',
  '              <h3 className="text-lg font-semibold">{f.q}</h3>',
  '              <p className="mt-1">{f.a}</p>',
  '            </div>',
  '          ))}',
  '        </section>',
  '      )}',
  '      {g.related.length > 0 && (',
  '        <nav aria-label="Related pages" className="mt-8">',
  '          <h2 className="text-2xl font-semibold">Related pages</h2>',
  '          <ul className="mt-3 list-disc pl-6">',
  '            {g.related.map((r) => <li key={r.url}><Link href={r.url} className="underline">{r.label}</Link></li>)}',
  '          </ul>',
  '        </nav>',
  '      )}',
  '      <p className="mt-10 text-sm text-gray-600">{g.disclosure}</p>',
  '    </main>',
  '  );',
  '}',
);

const once = (src: string, anchor: string) => src.split(anchor).length === 2;

export const GUIDES_SITEMAP = 'app/guides/sitemap.ts';
/** A sitemap of the guides alone (/guides/sitemap.xml), for a site whose own sitemap RankPilot cannot edit safely. */
export const guidesSitemapSource = (site: GuideSite): string =>
  lines(
    `// Added by RankPilot (${GUIDES_VERSION_MARK}). Lists the guides at /guides/sitemap.xml.`,
    'import { rankpilotGuideSitemap } from "../../lib/rankpilot/guides";',
    '',
    `export default function sitemap() {`,
    `  return rankpilotGuideSitemap(${literal(site.origin)});`,
    '}',
  );

/** The edits that list guides in a sitemap RankPilot knows. Returns null when the anchor is not exactly once in the file. */
export const GUIDE_PATCHES: Patch[] = [
  {
    path: 'app/sitemap.ts',
    what: 'The sitemap lists the guides in lib/rankpilot/guides.json, with the other content pages.',
    apply(src) {
      const anchor = "    { url: `${BASE_URL}/blog`, changeFrequency: 'monthly', priority: 0.5 },";
      if (src.includes('rankpilotGuideSitemap(')) return src;
      if (!once(src, anchor)) return null;
      return addImport(src.replace(anchor, `    // RankPilot guides (lib/rankpilot/guides.json).\n    ...rankpilotGuideSitemap(BASE_URL),\n${anchor}`), "import { rankpilotGuideSitemap } from '@/lib/rankpilot/guides'");
    },
  },
];
