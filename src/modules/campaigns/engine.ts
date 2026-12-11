/**
 * Pure helpers for campaigns: names for URL groups and pages, a page's Google status in plain words, the search a page
 * is meant to win, and the comparison of our page with the pages Google ranks above it. No network, no database.
 */
import type { ExtractedPage } from '../scraper/types';

export type PageStatus = 'in' | 'out' | 'unchecked';

const WORDS: Record<string, string> = { bhk: 'BHK', rera: 'RERA', nri: 'NRI', ncr: 'NCR', emi: 'EMI', faq: 'FAQ', faqs: 'FAQs' };
const human = (seg: string) =>
  decodeURIComponent(seg)
    .replace(/[-_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .split(' ')
    .map((w) => WORDS[w.toLowerCase()] ?? (/^\d/.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)))
    .join(' ');

/** "/buy-property/gurgaon/*" -> "Buy Property · Gurgaon". */
export function templateLabel(template: string): string {
  const segs = template.split('/').filter((s) => s && s !== '*' && !s.startsWith(':'));
  if (!segs.length) return 'Home and top-level pages';
  return segs.map(human).join(' · ');
}

/** The last part of the address, in words: "/buy-property/gurgaon/sector-57" -> "Sector 57". */
export function pageName(url: string): string {
  try {
    const segs = new URL(url).pathname.split('/').filter(Boolean);
    return segs.length ? human(segs[segs.length - 1]!) : 'Home page';
  } catch {
    return url;
  }
}

export function pathOf(url: string): string {
  try {
    const u = new URL(url);
    return `${u.pathname}${u.search}`;
  } catch {
    return url;
  }
}

/** Inventory bucket -> what to show. A and B are indexed; C and D are not; unknown has not been inspected yet. */
export function statusOf(bucket: string | null | undefined): PageStatus {
  if (bucket === 'A' || bucket === 'B') return 'in';
  if (bucket === 'C' || bucket === 'D') return 'out';
  return 'unchecked';
}

/**
 * The search a page should win. Search Console's top query when there is one; otherwise words taken from the address,
 * marked as a guess so nobody mistakes it for measured demand.
 */
export function mainQuery(url: string, queries: { query: string; impressions: number }[] | null | undefined): { query: string; from: 'search_console' | 'address' } {
  const best = [...(queries ?? [])].sort((a, b) => b.impressions - a.impressions)[0];
  if (best?.query) return { query: best.query, from: 'search_console' };
  let segs: string[] = [];
  try {
    segs = new URL(url).pathname.split('/').filter(Boolean).map((s) => decodeURIComponent(s).replace(/[-_]+/g, ' ').toLowerCase());
  } catch {
    /* not a URL */
  }
  const first = segs[0] ?? '';
  const kind = /\brent/.test(first) ? 'property for rent in' : /\b(buy|sale)/.test(first) ? 'property for sale in' : '';
  const place = segs.slice(1).reverse().join(' ').trim() || first;
  return { query: `${kind ? `${kind} ` : ''}${place}`.replace(/\s+/g, ' ').trim(), from: 'address' };
}

// ------------------------------------------------------------------ comparison with the top results

export interface PageFeatures {
  url: string;
  words: number;
  faq: boolean;
  questions: number;
  tables: number;
  images: number;
  h2: number;
  internalLinks: number;
  breadcrumb: boolean;
  reviews: boolean;
  title: string;
  description: string;
}

const QUESTION = /\?\s*$|^(what|how|why|which|where|when|is|are|can|does|do|should)\b/i;

export function featuresOf(url: string, p: ExtractedPage): PageFeatures {
  const types = (p.structuredData?.schemaTypes ?? []).map((t) => t.toLowerCase());
  const headings = p.headings?.items ?? [];
  const questions = headings.filter((h) => h.level >= 2 && QUESTION.test(h.text.trim())).length;
  return {
    url,
    words: p.content?.article?.wordCount ?? 0,
    faq: types.includes('faqpage') || questions >= 3,
    questions,
    tables: Math.max(p.content?.article?.tables?.length ?? 0, p.content?.page?.tables?.length ?? 0),
    images: (p.images ?? []).length,
    h2: p.headings?.counts?.h2 ?? 0,
    internalLinks: p.links?.internalCount ?? 0,
    breadcrumb: types.includes('breadcrumblist'),
    reviews: types.includes('aggregaterating') || types.includes('review'),
    title: p.seo?.title ?? '',
    description: p.seo?.metaDescription ?? '',
  };
}

export type Has = 'yes' | 'partly' | 'no';

export interface Idea {
  id: string;
  /** what the top pages have */
  signal: string;
  /** how we would add it, in our own way */
  ours: string;
  /** the change type it becomes in step 3 */
  changeType: string;
  /** per competitor URL */
  have: { url: string; domain: string; has: Has; detail: string }[];
  us: Has;
  usDetail: string;
  /** on by default when two or more of the top pages have it and we do not */
  on: boolean;
}

const tokens = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').split(/\s+/).filter((w) => w.length > 1 && !STOP.has(w));
const STOP = new Set('in for of the a an and to at on with near by from is are best top'.split(' '));
/** Share of the search's words that appear in a text (0 to 1). */
export function coverage(query: string, text: string): number {
  const q = [...new Set(tokens(query))];
  if (!q.length) return 1;
  const t = new Set(tokens(text));
  return q.filter((w) => t.has(w)).length / q.length;
}

const domainOf = (u: string) => {
  try {
    return new URL(u).hostname.replace(/^www\./, '');
  } catch {
    return u;
  }
};

/**
 * What the pages above us have that we do not. Each idea names, for every page compared, whether it has it and the
 * figure behind that, so a person can see why. We add our own version; nothing is copied.
 */
export function compare(query: string, us: PageFeatures | null, them: PageFeatures[]): Idea[] {
  if (!them.length) return [];
  const u = us ?? { url: '', words: 0, faq: false, questions: 0, tables: 0, images: 0, h2: 0, internalLinks: 0, breadcrumb: false, reviews: false, title: '', description: '' };
  type Rule = { id: string; signal: string; ours: string; changeType: string; judge: (f: PageFeatures) => [Has, string]; usJudge?: (f: PageFeatures) => [Has, string] };
  const rel = (n: number, base: number, need: number, yes: number, partly: number): Has => (n >= need && n >= base * yes ? 'yes' : n >= need && n >= base * partly ? 'partly' : 'no');
  const rules: Rule[] = [
    {
      id: 'depth',
      signal: 'More detail on the page',
      ours: 'Add sections built from your own listings, prices and local facts',
      changeType: 'insert_section',
      judge: (f) => [rel(f.words, Math.max(u.words, 1), 400, 1.5, 1.15), `${f.words.toLocaleString('en-IN')} words`],
      usJudge: (f) => [f.words >= 800 ? 'yes' : f.words >= 400 ? 'partly' : 'no', `${f.words.toLocaleString('en-IN')} words`],
    },
    {
      id: 'faq',
      signal: 'Questions and answers',
      ours: 'Answer the questions people search, using only figures from your data',
      changeType: 'insert_section',
      judge: (f) => [f.faq ? 'yes' : f.questions >= 1 ? 'partly' : 'no', f.faq ? `${f.questions || 'FAQ'} questions` : f.questions ? `${f.questions} question` : 'none'],
    },
    {
      id: 'table',
      signal: 'A price or data table',
      ours: 'A table of prices, sizes and listings, filled from your feed',
      changeType: 'add_table',
      judge: (f) => [f.tables >= 1 ? 'yes' : 'no', f.tables ? `${f.tables} table${f.tables === 1 ? '' : 's'}` : 'none'],
    },
    {
      id: 'images',
      signal: 'More photos',
      ours: 'Your own or licensed photos with clear alt text (never photos from other portals)',
      changeType: 'add_visual_spec',
      judge: (f) => [rel(f.images, Math.max(u.images, 1), 8, 2, 1.3), `${f.images} images`],
      usJudge: (f) => [f.images >= 8 ? 'yes' : f.images >= 3 ? 'partly' : 'no', `${f.images} images`],
    },
    {
      id: 'links',
      signal: 'More links to related pages',
      ours: 'Link to nearby sectors, projects and guides on your site',
      changeType: 'insert_link',
      judge: (f) => [rel(f.internalLinks, Math.max(u.internalLinks, 1), 20, 1.5, 1.15), `${f.internalLinks} internal links`],
      usJudge: (f) => [f.internalLinks >= 40 ? 'yes' : f.internalLinks >= 20 ? 'partly' : 'no', `${f.internalLinks} internal links`],
    },
    {
      id: 'headings',
      signal: 'Clear sections with headings',
      ours: 'Headings that match what people search for this page',
      changeType: 'rename_heading',
      judge: (f) => [f.h2 >= u.h2 + 3 && f.h2 >= 4 ? 'yes' : f.h2 >= u.h2 + 1 && f.h2 >= 3 ? 'partly' : 'no', `${f.h2} sections`],
      usJudge: (f) => [f.h2 >= 6 ? 'yes' : f.h2 >= 3 ? 'partly' : 'no', `${f.h2} sections`],
    },
    {
      id: 'title',
      signal: `Search title with the words of "${query}"`,
      ours: 'A title with the search words, the place and a real figure from your data',
      changeType: 'replace_title',
      judge: (f) => {
        const c = coverage(query, f.title);
        return [c >= 0.75 ? 'yes' : c >= 0.5 ? 'partly' : 'no', f.title ? `"${f.title.slice(0, 70)}"` : 'no title'];
      },
    },
    {
      id: 'description',
      signal: 'A description that answers the search',
      ours: 'A description with the search words and what the page offers',
      changeType: 'replace_meta_description',
      judge: (f) => {
        const c = f.description ? coverage(query, f.description) : 0;
        return [c >= 0.75 ? 'yes' : c >= 0.4 ? 'partly' : 'no', f.description ? `${f.description.length} characters` : 'none'];
      },
    },
    {
      id: 'breadcrumb',
      signal: 'A breadcrumb trail Google can read',
      ours: 'Breadcrumb markup on the page template (one change for every page)',
      changeType: 'developer_task',
      judge: (f) => [f.breadcrumb ? 'yes' : 'no', f.breadcrumb ? 'BreadcrumbList' : 'none'],
    },
  ];
  const ideas: Idea[] = [];
  for (const r of rules) {
    const have = them.map((f) => {
      const [has, detail] = r.judge(f);
      return { url: f.url, domain: domainOf(f.url), has, detail };
    });
    const [usHas, usDetail] = us ? (r.usJudge ?? r.judge)(u) : (['no', 'not read'] as [Has, string]);
    const yes = have.filter((h) => h.has === 'yes').length;
    const anyHas = have.some((h) => h.has !== 'no');
    if (!anyHas || usHas === 'yes') continue;
    ideas.push({ id: r.id, signal: r.signal, ours: r.ours, changeType: r.changeType, have, us: usHas, usDetail, on: yes >= 2 || (yes >= 1 && them.length === 1) });
  }
  return ideas;
}

/** Which sites hold the top 3 and the top 10 across the searches checked. */
export function topShare(searches: { results: { position: number; domain: string }[] }[], ours: string): { domain: string; top3: number; top10: number; ours: boolean }[] {
  const m = new Map<string, { top3: number; top10: number }>();
  for (const s of searches) {
    const seen = new Set<string>();
    for (const r of s.results) {
      const d = r.domain.replace(/^www\./, '');
      if (seen.has(d) || r.position > 10) continue;
      seen.add(d);
      const e = m.get(d) ?? { top3: 0, top10: 0 };
      e.top10++;
      if (r.position <= 3) e.top3++;
      m.set(d, e);
    }
  }
  const o = ours.replace(/^www\./, '');
  return [...m.entries()].map(([domain, v]) => ({ domain, ...v, ours: domain === o || domain.endsWith(`.${o}`) })).sort((a, b) => b.top3 - a.top3 || b.top10 - a.top10).slice(0, 8);
}

/** How many pages one autopilot run takes: AI drafting is capped per run, so batches are small when AI writes. */
export function batchSize(useAi: boolean, aiMaxPages: number): number {
  return useAi ? aiMaxPages : 20;
}

// ------------------------------------------------------------------ wording guidance for the drafts

export interface BriefInput {
  query: string;
  ourPosition: number | null;
  /** titles of the top results, ours already left out */
  titles: string[];
  ideas: { signal: string; on: boolean }[];
  profile?: { pages: number; medianWords: number; shareWithFaq: number; shareWithTables: number } | null;
}

const BRIEF_MAX = 3800;
const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim().slice(0, 160);

/**
 * What Google shows for a page's main search, as guidance on WORDING and COVERAGE for the drafts: the search, where we rank,
 * the titles of the top results and what the winning pages usually include. It carries no figures to reuse. The drafting
 * step treats it as untrusted and never takes a fact from it.
 */
export function buildBrief(i: BriefInput): string {
  const lines = [`Search people use: "${oneLine(i.query)}"`, `Where this site ranks for it: ${i.ourPosition == null ? 'not in the results we read' : `about ${Math.round(i.ourPosition)}`}`];
  const titles = i.titles.map(oneLine).filter(Boolean).slice(0, 10);
  if (titles.length) lines.push('Titles of the pages above it (to see how searchers are addressed; do not copy):', ...titles.map((t, n) => `${n + 1}. ${t}`));
  const on = i.ideas.filter((x) => x.on).map((x) => oneLine(x.signal));
  if (on.length) lines.push(`What most of those pages include that this one lacks: ${on.join('; ')}`);
  if (i.profile && i.profile.pages) lines.push(`Across ${i.profile.pages} of them: typical length ${i.profile.medianWords} words, ${i.profile.shareWithFaq}% have a question-and-answer part, ${i.profile.shareWithTables}% have a table.`);
  return lines.join('\n').slice(0, BRIEF_MAX);
}
