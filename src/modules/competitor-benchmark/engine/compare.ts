import type { Citation, CompetitorEntry, GapFinding, PageProfile, SerpSummary, Strength } from '../types';
import type { PageTypeInfo } from './pageType';
import { containsTerm, headingTerms, tokens } from './topics';

export interface CompareOptions {
  /** share of the competitor pages read that must have something for it to count as "most of them" */
  majorityShare: number;
  /** fewest pages that must have something before it is reported at all */
  minCoverage: number;
  /** with fewer pages read than this, confidence is lowered and a limitation is stated */
  minAnalyzed: number;
  /** our word count below this share of the competitors' median counts as thin (category pages use at most 0.4) */
  depthRatio: number;
  /** ...and only when the difference is at least this many words */
  depthMinGapWords: number;
  maxSubtopicGaps: number;
  /** share of a People Also Ask question's words our page must contain to count as answering it */
  paaAnsweredShare: number;
}

export const DEFAULT_COMPARE: CompareOptions = {
  majorityShare: 0.6,
  minCoverage: 2,
  minAnalyzed: 3,
  depthRatio: 0.5,
  depthMinGapWords: 300,
  maxSubtopicGaps: 6,
  paaAnsweredShare: 0.7,
};

export interface CompareInput {
  keyword: string | null;
  own: PageProfile;
  ownText: string;
  ownTextTruncated: boolean;
  competitors: CompetitorEntry[];
  serp: SerpSummary | null;
  pageType: PageTypeInfo;
}

interface Read {
  c: CompetitorEntry;
  p: PageProfile;
  i: number;
}

const ARTICLE_FAMILY = new Set(['Article', 'BlogPosting', 'NewsArticle']);
const familyOf = (t: string) => (ARTICLE_FAMILY.has(t) ? 'Article' : t);

/** Types worth suggesting for each kind of page; anything else is not proposed even when competitors use it. */
const SCHEMA_FOR: Record<PageTypeInfo['type'], string[]> = {
  category: ['BreadcrumbList', 'ItemList', 'CollectionPage', 'FAQPage', 'RealEstateListing'],
  article: ['BreadcrumbList', 'Article', 'FAQPage', 'HowTo', 'VideoObject'],
  product: ['BreadcrumbList', 'Product', 'AggregateRating', 'Review', 'FAQPage', 'VideoObject', 'Residence', 'ApartmentComplex'],
  home: ['Organization', 'LocalBusiness', 'RealEstateAgent', 'WebSite'],
  other: ['BreadcrumbList', 'FAQPage', 'Organization', 'LocalBusiness'],
};

/** What Google does with each type, so a suggestion never promises a rich result it will not show. */
export const SCHEMA_NOTES: Record<string, string> = {
  FAQPage: 'Since 2023 Google shows FAQ rich results only for well-known government and health sites; the markup still describes the questions, but expect no change in how the result looks.',
  BreadcrumbList: 'Google can show the breadcrumb trail in place of the URL in results.',
  ItemList: 'Google uses ItemList for carousels only for some content types (recipes, courses, films...); for listings it describes the list but may not change the result.',
  CollectionPage: 'Describes the page as a collection of items; Google has no rich result for it.',
  Product: 'Product markup must describe one product offered on this page, with visible price and availability.',
  Article: 'Helps Google read the headline, author and dates; it does not create a rich result on its own.',
  RealEstateListing: 'A schema.org type with no Google rich result; it only describes the page.',
  Organization: 'Helps Google show the right name, logo and contact details for the business.',
  LocalBusiness: 'Describes the office (address, hours, phone); Google may use it in local results.',
  RealEstateAgent: 'A LocalBusiness subtype for agencies; describes the office.',
  VideoObject: 'Lets Google show the video in results when the video is on the page.',
  HowTo: 'Google no longer shows HowTo rich results; it only describes the steps.',
  AggregateRating: 'Review stars need real reviews shown on the page; self-serving reviews of your own business are not eligible.',
  Review: 'Must be a genuine review shown on the page.',
  WebSite: 'Gives Google the site name.',
  Residence: 'A schema.org type with no Google rich result.',
  ApartmentComplex: 'A schema.org type with no Google rich result.',
};

/** Our own sentences never claim an outcome; tests check every summary against this. */
export const WORDING_GUARD = /will (rank|improve|boost|increase)|boost (your )?rankings?|guarantee/i;
const fmtN = (n: number) => n.toLocaleString('en-US');
const median = (xs: number[]) => {
  if (!xs.length) return null;
  const s = [...xs].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : Math.round((s[m - 1]! + s[m]!) / 2);
};
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const who = (c: CompetitorEntry) => (c.position !== null ? `#${c.position} ${c.domain}` : `${c.domain} (added by you)`);
const cite = (c: CompetitorEntry, observed: string): Citation => ({ url: c.url, domain: c.domain, position: c.position, source: c.source, observed });

/**
 * Compares our page with the competitor pages that were read and returns what most of them have that ours does not.
 * Deterministic. Only pages actually read count towards "most"; each finding states its denominator, names the pages
 * and quotes what was seen on them. Pages that could not be read are left out of every structural count.
 */
export function compareWithCompetitors(input: CompareInput, opts: Partial<CompareOptions> = {}): { gaps: GapFinding[]; limitations: string[] } {
  const o = { ...DEFAULT_COMPARE, ...opts };
  const { own, competitors, serp, pageType } = input;
  const gaps: GapFinding[] = [];
  const limitations: string[] = [];
  const read: Read[] = competitors.map((c, i) => ({ c, p: c.profile as PageProfile, i })).filter((r) => r.p !== null && r.c.fetch.status === 'ok');
  const analyzed = read.length;
  const unread = competitors.filter((c) => !c.profile || c.fetch.status !== 'ok');

  // "#1": the best-ranked Google result we compare with, if it was read
  const serpTargets = competitors.filter((c) => c.source === 'serp' && c.position !== null).sort((a, b) => a.position! - b.position!);
  const top = serpTargets[0] ?? null;
  const topRead = top ? read.find((r) => r.c === top) ?? null : null;
  if (top && !topRead) limitations.push(`The best-ranked competitor (${who(top)}) could not be read (${top.fetch.status.replace(/_/g, ' ')}); it is compared on its Google title and snippet only.`);
  if (unread.length) limitations.push(`${unread.length} of ${competitors.length} competitor pages could not be read and are left out of the counts: ${unread.map((c) => `${c.domain} (${c.fetch.status.replace(/_/g, ' ')})`).join(', ')}.`);
  if (analyzed === 0 && competitors.length) limitations.push('No competitor page could be read, so headings, length, FAQ, tables and markup could not be compared.');
  else if (analyzed > 0 && analyzed < o.minAnalyzed) limitations.push(`Only ${analyzed} competitor page${analyzed === 1 ? ' was' : 's were'} read; findings are weaker evidence than a full top ${o.minAnalyzed}+ comparison.`);

  const thin = analyzed > 0 && analyzed < o.minCoverage;
  const need = thin ? analyzed : Math.max(o.minCoverage, Math.ceil(o.majorityShare * analyzed));
  const strengthOf = (count: number, includesTop1: boolean): Strength | null => {
    if (count < 1) return null;
    if (thin) return count >= need ? 'weak' : null;
    if (count >= need && includesTop1) return 'strong';
    if (count >= need || (includesTop1 && count >= 2)) return 'moderate';
    if (count >= o.minCoverage) return 'weak';
    return null;
  };
  const confidenceOf = (s: Strength, base?: number) => {
    let c = base ?? (s === 'strong' ? 0.8 : s === 'moderate' ? 0.65 : 0.5);
    if (analyzed < o.minAnalyzed) c -= 0.15;
    return Math.round(Math.min(0.9, Math.max(0.3, c)) * 100) / 100;
  };
  const coverage = (rs: Read[]) => ({ count: rs.length, of: analyzed, includesTop1: !!topRead && rs.some((r) => r === topRead), onlyUserUrls: rs.length > 0 && rs.every((r) => r.c.source === 'user') });
  const byRank = (a: Read, b: Read) => (a.c.position ?? 99) - (b.c.position ?? 99);

  const kwTokens = new Set(tokens(input.keyword ?? ''));
  const ownHeadingTokens = [own.title, own.h1, ...own.outline.map((h) => h.text), ...own.faq.questions].filter((x): x is string => !!x).map((t) => tokens(t));
  const ownTextTokens = tokens(input.ownText);
  const inOwnHeadings = (term: string) => ownHeadingTokens.some((t) => containsTerm(t, term));
  const inOwnText = (term: string) => containsTerm(ownTextTokens, term);
  const textNote = input.ownTextTruncated ? ' (only the stored part of its text was checked)' : '';

  // ------------------------------------------------------------ subtopics
  const termMap = new Map<string, Map<number, string>>();
  for (const r of read) {
    for (const h of r.p.outline) {
      for (const t of headingTerms(h.text, kwTokens)) {
        let m = termMap.get(t);
        if (!m) termMap.set(t, (m = new Map()));
        if (!m.has(r.i)) m.set(r.i, h.text);
      }
    }
  }
  const counts = new Map([...termMap.entries()].map(([t, m]) => [t, m.size]));
  const candidates: { term: string; status: 'missing' | 'partial'; rs: Read[]; headings: Map<number, string>; strength: Strength }[] = [];
  for (const [term, m] of termMap) {
    const n = m.size;
    if (n < (thin ? need : o.minCoverage)) continue;
    const isPhrase = term.includes(' ');
    // a single word that only ever appears inside one phrase is that phrase ("price" inside "price trend")
    if (!isPhrase && [...counts.entries()].some(([t, c]) => t.includes(' ') && t.split(' ').includes(term) && c >= n)) continue;
    if (inOwnHeadings(term)) continue;
    const inText = inOwnText(term);
    if (inText && !isPhrase) continue; // a word our text already uses is not a missing subject
    const rs = read.filter((r) => m.has(r.i)).sort(byRank);
    const cov = coverage(rs);
    const strength = strengthOf(n, cov.includesTop1);
    if (!strength) continue;
    if (inText && strength !== 'strong') continue; // mentioned in passing: reported only when most pages, #1 included, give it a section
    candidates.push({ term, status: inText ? 'partial' : 'missing', rs, headings: m, strength });
  }
  const rank = { strong: 0, moderate: 1, weak: 2 } as const;
  candidates.sort((a, b) => rank[a.strength] - rank[b.strength] || b.rs.length - a.rs.length || Number(b.term.includes(' ')) - Number(a.term.includes(' ')) || a.term.localeCompare(b.term));
  const chosen: typeof candidates = [];
  for (const cand of candidates) {
    if (chosen.length >= o.maxSubtopicGaps) break;
    // the same competitor headings already explain an earlier finding ("price trend" and "trend")
    if (chosen.some((ch) => [...cand.headings].every(([i, h]) => ch.headings.get(i) === h))) continue;
    chosen.push(cand);
  }
  const ownMedianContext = (() => {
    const m = median(read.map((r) => r.p.wordCount).filter((x): x is number => x !== null));
    return m !== null && own.wordCount !== null && own.wordCount < m * o.depthRatio ? { median: m, own: own.wordCount } : null;
  })();
  for (const cand of chosen) {
    const cov = coverage(cand.rs);
    const label = cap(cand.term.replace(/-/g, ' '));
    const lead = cov.includesTop1 && topRead ? `, including ${who(topRead.c)}` : '';
    const ownObs = cand.status === 'missing' ? `Not in this page's headings or text${textNote}.` : 'Mentioned in the text but has no heading or section of its own.';
    const depth = ownMedianContext ? ` Their median length is ${fmtN(ownMedianContext.median)} words; this page has ${fmtN(ownMedianContext.own)}.` : '';
    gaps.push({
      id: `subtopic:${cand.term.replace(/\s+/g, '-')}`,
      kind: 'subtopic',
      label,
      summary: `${cov.count} of ${analyzed} competitor pages read${lead} have a section on "${label.toLowerCase()}"; this page ${cand.status === 'missing' ? 'does not cover it' : 'only mentions it in passing'}.${depth}`,
      coverage: cov,
      own: { status: cand.status, observed: ownObs },
      citations: cand.rs.map((r) => cite(r.c, cand.headings.get(r.i)!)),
      suggestedHeading: label,
      points: cand.rs.slice(0, 4).map((r) => `${who(r.c)}: "${cand.headings.get(r.i)}"`),
      strength: cand.strength,
      confidence: confidenceOf(cand.strength, cand.status === 'partial' ? 0.6 : undefined),
    });
  }

  // ------------------------------------------------------------ FAQ section
  const withFaq = read.filter((r) => r.p.faq.present).sort(byRank);
  if (!own.faq.present && withFaq.length) {
    const cov = coverage(withFaq);
    const s = strengthOf(withFaq.length, cov.includesTop1);
    if (s && s !== 'weak') {
      const how = (p: PageProfile) =>
        p.faq.via.includes('FAQPage') ? `FAQPage markup${p.faq.questions.length ? ` with ${p.faq.questions.length} questions` : ''}` : p.faq.via.includes('heading') ? 'an FAQ section' : `${p.faq.questions.length} question headings`;
      gaps.push({
        id: 'faq:section',
        kind: 'faq',
        label: 'Questions and answers section',
        summary: `${cov.count} of ${analyzed} competitor pages read answer common questions in a section of their own; this page has none.`,
        coverage: cov,
        own: { status: 'missing', observed: 'No FAQ section, question headings or FAQPage markup.' },
        citations: withFaq.map((r) => cite(r.c, how(r.p))),
        suggestedHeading: 'Frequently asked questions',
        points: withFaq.flatMap((r) => r.p.faq.questions.slice(0, 2).map((q) => `${who(r.c)} answers: "${q}"`)).slice(0, 4),
        strength: s,
        confidence: confidenceOf(s),
      });
    }
  }

  // ------------------------------------------------------------ People Also Ask
  if (serp?.peopleAlsoAsk.length) {
    const ownAll = new Set([...ownTextTokens, ...ownHeadingTokens.flat()]);
    const unanswered: { q: string; by: { r: Read; h: string }[] }[] = [];
    for (const q of serp.peopleAlsoAsk) {
      const qt = [...new Set(tokens(q))];
      if (qt.length < 2) continue;
      const share = qt.filter((t) => ownAll.has(t)).length / qt.length;
      if (share >= o.paaAnsweredShare) continue;
      const by: { r: Read; h: string }[] = [];
      for (const r of read) {
        const h = [...r.p.outline.map((x) => x.text), ...r.p.faq.questions].find((t) => {
          const ht = new Set(tokens(t));
          return qt.filter((x) => ht.has(x)).length / qt.length >= o.paaAnsweredShare;
        });
        if (h) by.push({ r, h });
      }
      unanswered.push({ q, by });
    }
    if (unanswered.length) {
      const rs = [...new Set(unanswered.flatMap((u) => u.by.map((b) => b.r)))].sort(byRank);
      const s: Strength = unanswered.length >= 2 || rs.length ? 'moderate' : 'weak';
      gaps.push({
        id: 'questions:people-also-ask',
        kind: 'questions',
        label: 'Questions Google shows for this search',
        summary: `Google's "People also ask" box for this search shows ${unanswered.length} question${unanswered.length === 1 ? '' : 's'} this page does not answer${textNote}.`,
        coverage: { count: rs.length, of: analyzed, includesTop1: !!topRead && rs.includes(topRead), onlyUserUrls: false },
        own: { status: 'missing', observed: `Not answered on the page: ${unanswered.map((u) => `"${u.q}"`).join(', ')}.` },
        citations: unanswered.flatMap((u) => u.by.map((b) => cite(b.r.c, b.h))).slice(0, 6),
        suggestedHeading: null,
        points: unanswered.slice(0, 5).map((u) => u.q),
        strength: s,
        confidence: confidenceOf(s, 0.6),
      });
    }
  }

  // ------------------------------------------------------------ structured data
  const ownTypes = new Set(own.schemaTypes.map(familyOf));
  const typeCounts = new Map<string, Read[]>();
  for (const r of read) for (const t of new Set(r.p.schemaTypes.map(familyOf))) typeCounts.set(t, [...(typeCounts.get(t) ?? []), r]);
  for (const [type, rs] of [...typeCounts.entries()].sort((a, b) => b[1].length - a[1].length)) {
    if (ownTypes.has(type) || !SCHEMA_FOR[pageType.type].includes(type)) continue;
    const cov = coverage(rs.sort(byRank));
    const s = strengthOf(rs.length, cov.includesTop1);
    if (!s || s === 'weak') continue;
    gaps.push({
      id: `schema:${type}`,
      kind: 'schema',
      label: `${type} markup`,
      summary: `${cov.count} of ${analyzed} competitor pages read describe themselves with ${type} markup; this page does not. ${SCHEMA_NOTES[type] ?? ''}`.trim(),
      coverage: cov,
      own: { status: 'missing', observed: own.schemaTypes.length ? `This page declares: ${own.schemaTypes.join(', ')}.` : 'No page-level structured data found.' },
      citations: rs.map((r) => cite(r.c, `${type} in JSON-LD`)),
      suggestedHeading: null,
      points: [SCHEMA_NOTES[type] ?? 'Describe only what is visible on the page.'],
      strength: type === 'FAQPage' || type === 'HowTo' ? 'weak' : s,
      confidence: confidenceOf(s, type === 'FAQPage' || type === 'HowTo' ? 0.4 : undefined),
    });
  }

  // ------------------------------------------------------------ depth
  const counted = read.filter((r) => r.p.wordCount !== null);
  const med = median(counted.map((r) => r.p.wordCount!));
  const isCategory = pageType.type === 'category';
  const ratio = isCategory ? Math.min(o.depthRatio, 0.4) : o.depthRatio;
  if (med !== null && own.wordCount !== null && counted.length >= Math.min(need, o.minCoverage) && own.wordCount < med * ratio && med - own.wordCount >= o.depthMinGapWords && (!isCategory || med >= 400) && !chosen.length) {
    const longer = counted.filter((r) => r.p.wordCount! > own.wordCount!).sort(byRank);
    const cov = coverage(longer);
    // length is context, never a strong reason on its own: moderate only when most pages, #1 included, are longer
    const s: Strength = !isCategory && strengthOf(longer.length, cov.includesTop1) === 'strong' ? 'moderate' : 'weak';
    gaps.push({
      id: 'depth:main-content',
      kind: 'depth',
      label: isCategory ? 'Descriptive text around the listings' : 'Depth of the main content',
      summary: `The competitor pages read have a median of ${fmtN(med)} words of main content; this page has ${fmtN(own.wordCount)}. Length itself is not a ranking factor: what matters is whether the extra text answers what searchers need.`,
      coverage: cov,
      own: { status: 'partial', observed: `${fmtN(own.wordCount)} words of main content.` },
      citations: longer.map((r) => cite(r.c, `${fmtN(r.p.wordCount!)} words`)),
      suggestedHeading: null,
      points: isCategory ? ['A short introduction to the area and what the listings have in common', 'How to choose between the options listed'] : [],
      strength: s,
      confidence: confidenceOf(s, 0.5),
    });
  }

  // ------------------------------------------------------------ tables
  if (own.tables === 0) {
    const rs = read.filter((r) => (r.p.tables ?? 0) > 0).sort(byRank);
    const cov = coverage(rs);
    const s = strengthOf(rs.length, cov.includesTop1);
    if (s && s !== 'weak') {
      gaps.push({
        id: 'table:comparison',
        kind: 'table',
        label: 'A table summarising the key facts',
        summary: `${cov.count} of ${analyzed} competitor pages read present information in a table; this page has none.`,
        coverage: cov,
        own: { status: 'missing', observed: 'No data table (at least 3 rows and 2 columns).' },
        citations: rs.map((r) => cite(r.c, `${r.p.tables} table${r.p.tables === 1 ? '' : 's'}`)),
        suggestedHeading: null,
        points: [],
        strength: s,
        confidence: confidenceOf(s, 0.55),
      });
    }
  } else if (own.tables === null && read.some((r) => (r.p.tables ?? 0) > 0)) {
    limitations.push("Tables on this page were not assessed (the stored audit does not record them), so tables were not compared.");
  }

  // ------------------------------------------------------------ images
  const imgMed = median(read.map((r) => r.p.images).filter((x): x is number => x !== null));
  if (own.images !== null && own.images <= 1 && imgMed !== null && imgMed >= 5) {
    const rs = read.filter((r) => (r.p.images ?? 0) >= 5).sort(byRank);
    const cov = coverage(rs);
    const s = strengthOf(rs.length, cov.includesTop1);
    if (s && s !== 'weak') {
      gaps.push({
        id: 'images:content',
        kind: 'images',
        label: 'Images of what the page describes',
        summary: `The competitor pages read show a median of ${imgMed} content images; this page shows ${own.images}.`,
        coverage: cov,
        own: { status: 'missing', observed: `${own.images} content image${own.images === 1 ? '' : 's'} (logos, icons and tiny images not counted).` },
        citations: rs.map((r) => cite(r.c, `${r.p.images} content images`)),
        suggestedHeading: null,
        points: [],
        strength: 'weak',
        confidence: confidenceOf('weak', 0.45),
      });
    }
  }

  // ------------------------------------------------------------ keyword in title / H1
  const kw = [...kwTokens];
  if (kw.length) {
    const hasAll = (text: string | null) => {
      if (!text) return false;
      const t = new Set(tokens(text));
      return kw.every((k) => t.has(k));
    };
    const missingIn = (text: string | null) => {
      const t = new Set(tokens(text ?? ''));
      return kw.filter((k) => !t.has(k));
    };
    const titled = serpTargets.map((c) => ({ c, title: c.serpTitle ?? c.profile?.title ?? null })).filter((x) => x.title);
    const withKw = titled.filter((x) => hasAll(x.title));
    const needTitles = Math.max(2, Math.ceil(o.majorityShare * titled.length));
    if (!hasAll(own.title) && titled.length >= 2 && withKw.length >= needTitles) {
      const top1 = !!top && withKw.some((x) => x.c === top);
      gaps.push({
        id: 'title_keyword:title',
        kind: 'title_keyword',
        label: 'The search words in the title',
        summary: `${withKw.length} of the top ${titled.length} competitor titles on Google contain every word of "${input.keyword}"; this page's title is missing: ${missingIn(own.title).join(', ')}.`,
        coverage: { count: withKw.length, of: titled.length, includesTop1: top1, onlyUserUrls: false },
        own: { status: own.title ? 'partial' : 'missing', observed: own.title ? `Title: "${own.title}"` : 'The page has no title.' },
        citations: withKw.map((x) => cite(x.c, `Title: "${x.title}"`)),
        suggestedHeading: null,
        points: [],
        strength: top1 ? 'strong' : 'moderate',
        confidence: top1 ? 0.75 : 0.65,
      });
    }
    const h1s = read.filter((r) => r.p.h1);
    const h1With = h1s.filter((r) => hasAll(r.p.h1)).sort(byRank);
    if (!hasAll(own.h1) && h1s.length >= 2 && h1With.length >= Math.max(2, Math.ceil(o.majorityShare * h1s.length))) {
      const cov = coverage(h1With);
      gaps.push({
        id: 'h1_keyword:h1',
        kind: 'h1_keyword',
        label: 'The search words in the main heading',
        summary: `${h1With.length} of ${h1s.length} competitor pages read have every word of "${input.keyword}" in their main heading (H1); this page's is missing: ${missingIn(own.h1).join(', ')}.`,
        coverage: { ...cov, of: h1s.length },
        own: { status: own.h1 ? 'partial' : 'missing', observed: own.h1 ? `H1: "${own.h1}"` : 'The page has no H1.' },
        citations: h1With.map((r) => cite(r.c, `H1: "${r.p.h1}"`)),
        suggestedHeading: null,
        points: [],
        strength: cov.includesTop1 ? 'moderate' : 'weak',
        confidence: confidenceOf(cov.includesTop1 ? 'moderate' : 'weak'),
      });
    }
  }

  // ------------------------------------------------------------ listing size (category pages)
  if (isCategory) {
    const declared = read.filter((r) => r.p.itemCount !== null);
    const medItems = median(declared.map((r) => r.p.itemCount!));
    if (own.itemCount !== null && medItems !== null && declared.length >= 2 && own.itemCount < medItems / 2) {
      const rs = declared.filter((r) => r.p.itemCount! > own.itemCount!).sort(byRank);
      gaps.push({
        id: 'items:listing-count',
        kind: 'items',
        label: 'Number of listings on the page',
        summary: `The competitor pages that declare their list size show a median of ${medItems} items; this page declares ${own.itemCount}.`,
        coverage: coverage(rs),
        own: { status: 'partial', observed: `ItemList with ${own.itemCount} items.` },
        citations: rs.map((r) => cite(r.c, `ItemList with ${r.p.itemCount} items`)),
        suggestedHeading: null,
        points: [],
        strength: 'weak',
        confidence: confidenceOf('weak', 0.45),
      });
    } else if (own.itemCount === null && declared.length >= 2) {
      limitations.push('This page does not declare how many listings it shows (no ItemList), so listing counts were not compared.');
    }
  }

  // ------------------------------------------------------------ format
  if (serp?.dominantFormat) {
    const f = serp.dominantFormat;
    const listingSerp = f === 'product_category';
    const articleSerp = f === 'guide' || f === 'listicle_review';
    const mismatch = (listingSerp && pageType.type === 'article') || (articleSerp && pageType.type === 'category');
    if (mismatch) {
      const n = serp.formats[f] ?? 0;
      const sample = serp.organic.filter((r) => r.format === f).slice(0, 4);
      gaps.push({
        id: `format:${f}`,
        kind: 'format',
        label: listingSerp ? 'Google mostly shows listing pages for this search' : 'Google mostly shows articles for this search',
        summary: `${n} of the top ${Math.min(10, serp.organic.length)} results look like ${listingSerp ? 'listing or category pages' : 'guides or articles'} (judged from their titles and URLs); this page is ${pageType.inferred ? 'probably ' : ''}${pageType.type === 'article' ? 'an article' : 'a listing page'}.`,
        coverage: { count: n, of: Math.min(10, serp.organic.length), includesTop1: false, onlyUserUrls: false },
        own: { status: 'partial', observed: pageType.basis },
        citations: sample.map((r) => ({ url: r.url, domain: r.domain, position: r.position, source: 'serp' as const, observed: `Title: "${r.title}"` })),
        suggestedHeading: null,
        points: [],
        strength: 'weak',
        confidence: 0.45,
      });
    }
  }

  return { gaps, limitations };
}
