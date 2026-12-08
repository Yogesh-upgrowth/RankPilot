import { containsTerm, foldText, idf, isGenericTerm, termsOf, tokens } from '../../../shared/text/terms';
import type { PageMetrics } from '../../search-console/engine/opportunities';
import { INFO_NEEDS, conflicts, parseQuery, refinementCount } from '../../site-model/engine/queryParser';
import { clip, norm, oneLine, pageText, type Draft, type PageInput } from './util';

/** A page needs this many impressions before its searches are read at all. */
export const SEARCH_AWARE_MIN_IMPRESSIONS = 20;
const MIN_LEN = 90;
const MAX_LEN = 160;

/**
 * The query-term check (general; it replaces the fixed list of eleven "searcher intent" words). For a page that already
 * appears in search, every word and two-word phrase of its real queries is weighed by
 *   - how much of the page's impressions carry it, and
 *   - how specific it is on this site: a word in almost every page's queries ("gurgaon", "flats", "property") says
 *     nothing; one that only this page's searchers use ("pin code", "kanhai", "floor plan") says a lot (inverse document
 *     frequency over the Search Console snapshot, each page's queries being one document).
 * Words that name the page's own subject (its URL, H1, site name) are left out, and so is every query that asks for a
 * different place, configuration or transaction than the page is about (a Sector 66 query on the Sector 65 page): that
 * demand belongs to another page (src/modules/opportunities), never to this page's title.
 *
 * The result is, per page, the searchers' words the title and H1 do not contain, and whether the page answers them at
 * all. Automatic text is only ever proposed for information needs the page states verbatim (pin code, floor plan,
 * metro...); any other gap is reported for a person, without invented wording.
 */

/** Site-wide query statistics: in how many pages' queries each term occurs. */
export interface SiteTermStats {
  docs: number;
  df: Map<string, number>;
}

export function siteTermStats(pages: Pick<PageMetrics, 'queries'>[]): SiteTermStats {
  const df = new Map<string, number>();
  for (const p of pages) {
    const seen = new Set<string>();
    for (const q of p.queries ?? []) for (const t of termsOf(q.query)) seen.add(t);
    for (const t of seen) df.set(t, (df.get(t) ?? 0) + 1);
  }
  return { docs: pages.length, df };
}

/** Information searchers ask a page for (pin code, floor plan, circle rate...): the only gaps automatic text may fill. */
export const isSearcherIntent = (term: string): boolean => {
  const t = foldText(term.replace(/-/g, ' '));
  return INFO_NEEDS.some((k) => t === k || ` ${t} `.includes(` ${k} `));
};

/** Words that belong to the page's own subject or the site's name: they are not gaps. */
function subjectTokens(p: PageInput): Set<string> {
  const out = new Set<string>();
  const add = (s: string | null | undefined) => tokens(s ?? '').forEach((w) => out.add(w));
  try {
    const u = new URL(p.url);
    add(u.hostname.replace(/^www\./, '').replace(/\.[a-z.]+$/, ''));
    add(decodeURIComponent(u.pathname).replace(/[/_-]+/g, ' '));
  } catch {
    add(p.url);
  }
  add(p.report.extracted.headings.items.find((h) => h.level === 1)?.text);
  return out;
}

/** Regex that finds a term in text, tolerating "pin code" / "pincode" / "pin-code" / "pin codes" and "3-bhk" / "3 BHK". */
export function termRegex(term: string): RegExp {
  const ws = term.replace(/-/g, ' ').split(' ').filter(Boolean).map((w) => {
    const e = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return /y$/.test(w) && w.length > 3 ? `${e.slice(0, -1)}(?:y|ies)` : `${e}(?:s|es)?`;
  });
  return new RegExp(`\\b${ws.join('[\\s-]?')}\\b`, 'i');
}

export interface QueryTerm {
  term: string;
  /** how many of the page's top queries contain it */
  queries: number;
  impressionShare: number;
  /** 0..1: 1 = only this page's searchers use it; 0 = every page's do */
  specificity: number;
  weight: number;
  /** an information need (see isSearcherIntent) */
  info: boolean;
  inTitle: boolean;
  inH1: boolean;
  inDescription: boolean;
  onPage: boolean;
}

export interface QueryTermReport {
  terms: QueryTerm[];
  /** the general check: searchers' words that neither the title nor the H1 contains, most important first */
  missingFromTitleAndH1: QueryTerm[];
  /** queries asking for another place, configuration or transaction than the page is about */
  mismatched: { query: string; impressions: number; conflicts: string[] }[];
  /** queries narrower than the page (a place, configuration, budget or status the page is not about): new-page demand */
  narrower: { query: string; impressions: number }[];
}

const MAX_QUERIES = 25;
const MIN_SPECIFICITY = 0.35;

export function queryTermReport(p: PageInput, m: PageMetrics, site?: SiteTermStats): QueryTermReport {
  const top = [...(m.queries ?? [])].sort((a, b) => b.impressions - a.impressions).slice(0, MAX_QUERIES);
  const total = top.reduce((s, q) => s + q.impressions, 0);
  const empty: QueryTermReport = { terms: [], missingFromTitleAndH1: [], mismatched: [], narrower: [] };
  if (!top.length || total <= 0) return empty;
  const title = p.report.extracted.seo.title ?? '';
  const h1 = p.report.extracted.headings.items.find((h) => h.level === 1)?.text ?? '';
  const pageFacets = parseQuery(`${h1} ${title} ${(() => { try { return decodeURIComponent(new URL(p.url).pathname).replace(/[/_-]+/g, ' '); } catch { return ''; } })()}`).facets;
  const subject = subjectTokens(p);
  const mismatched: QueryTermReport['mismatched'] = [];
  const narrower: QueryTermReport['narrower'] = [];
  const stats = new Map<string, { qs: number; imp: number }>();
  // a word that names a facet (a sector, a BHK count, a budget, a status, a property type) is never this page's gap:
  // either the page is about it (then it is a subject word) or the searcher wants a narrower page
  const facetful = new Map<string, boolean>();
  const isFacet = (t: string) => {
    let v = facetful.get(t);
    if (v === undefined) {
      const f = parseQuery(t.replace(/-/g, ' ')).facets;
      v = refinementCount(f) > 0 || Boolean(f.transaction);
      facetful.set(t, v);
    }
    return v;
  };
  for (const q of top) {
    const qf = parseQuery(q.query).facets;
    const c = conflicts(pageFacets, qf);
    if (c.length) {
      mismatched.push({ query: q.query, impressions: q.impressions, conflicts: c });
      continue;
    }
    if (refinementCount(qf) > refinementCount(pageFacets) && termsOf(q.query).some((t) => isFacet(t) && !t.split(' ').some((w) => subject.has(w)))) narrower.push({ query: q.query, impressions: q.impressions });
    for (const t of termsOf(q.query)) {
      if (t.split(' ').some((w) => subject.has(w)) || isGenericTerm(t) || t.length < 2 || /^\d/.test(t) || isFacet(t)) continue;
      const s = stats.get(t) ?? { qs: 0, imp: 0 };
      s.qs += 1;
      s.imp += q.impressions;
      stats.set(t, s);
    }
  }
  const norm0 = site && site.docs > 1 ? idf(0, site.docs) : 1;
  const specificityOf = (t: string) => (site && site.docs > 1 ? idf(site.df.get(t) ?? 0, site.docs) / norm0 : 1);
  const titleT = tokens(title);
  const h1T = tokens(h1);
  const descT = tokens(p.report.extracted.seo.metaDescription ?? '');
  const bodyT = tokens(`${pageText(p.report)} ${p.report.extracted.headings.items.map((x) => x.text).join(' ')}`);
  const kept = [...stats.entries()]
    .filter(([, s]) => s.qs >= 2 || s.imp / total >= 0.4)
    .map(([term, s]): QueryTerm => {
      const specificity = Math.min(1, specificityOf(term));
      const share = s.imp / total;
      return { term, queries: s.qs, impressionShare: share, specificity, weight: share * specificity, info: isSearcherIntent(term), inTitle: containsTerm(titleT, term), inH1: containsTerm(h1T, term), inDescription: containsTerm(descT, term), onPage: containsTerm(bodyT, term) };
    })
    .filter((t) => t.specificity >= MIN_SPECIFICITY);
  // a phrase replaces its own words ("pin code" hides "pin" and "code")
  const hidden = new Set(kept.filter((t) => t.term.includes(' ')).flatMap((t) => t.term.split(' ')));
  const terms = kept.filter((t) => t.term.includes(' ') || !hidden.has(t.term)).sort((a, b) => b.weight - a.weight || b.queries - a.queries);
  return { terms, missingFromTitleAndH1: terms.filter((t) => !t.inTitle && !t.inH1), mismatched, narrower };
}

interface Term {
  term: string;
  queries: number;
  impressionShare: number;
}

/** The information needs among the page's query terms, most important first (what automatic text may answer). */
export function intentTerms(p: PageInput, m: PageMetrics, site?: SiteTermStats): Term[] {
  return queryTermReport(p, m, site).terms.filter((t) => t.info).map((t) => ({ term: t.term.replace(/-/g, ' '), queries: t.queries, impressionShare: t.impressionShare }));
}

/** A short verbatim fact from the page text: the term plus the number or capitalised words that follow it. */
function extractFact(text: string, re: RegExp): string | null {
  const t = oneLine(text);
  // every occurrence is tried: the first may be a heading ("pin codes and public registers") with no fact after it
  // (no leading word boundary: stored page text often runs a heading into the next line, e.g. "registersPin code 122016")
  for (const m of t.matchAll(new RegExp(re.source.replace(/^\\b/, ''), 'gi'))) {
    const rest = t.slice(m.index! + m[0].length, m.index! + m[0].length + 60);
    const tail = /^\s*:?\s*(\d[\d.,-]*\d|\d|[A-Z][\w'-]*(?:\s+[A-Z][\w'-]*){0,2})/.exec(rest);
    if (!tail) continue;
    const fact = `${m[0]}${rest.slice(0, tail[0].length)}`.replace(/[\s.,;:-]+$/, '');
    if (fact.length >= 6 && fact.length <= 40) return fact;
  }
  return null;
}

/** Existing description plus the fact, at most MAX_LEN characters; drops trailing sentences of the description when needed. */
function composeDescription(desc: string, fact: string): string | null {
  const parts = oneLine(desc).split(/(?<=[.!?])\s+/).filter(Boolean);
  const end = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);
  const factSentence = end(fact.charAt(0).toUpperCase() + fact.slice(1));
  while (parts.length) {
    const candidate = `${parts.map(end).join(' ')} ${factSentence}`;
    if (candidate.length <= MAX_LEN) return candidate.length >= MIN_LEN ? candidate : null;
    parts.pop();
  }
  return null;
}

/** The page sentence that contains the term (short, verbatim). */
function sourceSentenceOf(text: string, re: RegExp): string | null {
  const t = oneLine(text);
  const m = re.exec(t);
  if (!m) return null;
  const start = t.lastIndexOf('. ', m.index) + 1;
  const endIdx = t.indexOf('. ', m.index);
  return clip(t.slice(start, endIdx === -1 ? undefined : endIdx + 1).trim(), 200);
}

const MAX_PER_PAGE = 3;
const MAX_TITLE = 65;
const MAX_ANSWER = 120;
const titleCase = (t: string) => t.split(' ').map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');

/** The text right around the fact (stored page text runs lines together, so a whole "sentence" can be a long blob). */
function quoteAround(text: string, re: RegExp, fact: string | null): string | null {
  if (!fact) return sourceSentenceOf(text, re);
  const t = oneLine(text);
  const i = t.indexOf(fact);
  return i < 0 ? sourceSentenceOf(text, re) : clip(t.slice(Math.max(0, i - 50), i + fact.length + 50).trim(), 200);
}

/** One short line for the top of the page: "<H1> <term>: <fact value>." built only from the H1 and a verbatim page fact. */
function composeAnswer(h1: string, term: string, fact: string, re: RegExp): string | null {
  const m = new RegExp(re.source.replace(/^\\b/, ''), 'i').exec(fact);
  if (!m || m.index !== 0) return null;
  const value = fact.slice(m[0].length).replace(/^[\s:]+/, '').trim();
  if (!value) return null;
  let subject = h1.replace(/\s+/g, ' ').trim().replace(/[,;:\s]+$/, '');
  if (subject.length > 50) {
    const c = subject.lastIndexOf(',');
    subject = c > 0 ? subject.slice(0, c).trim() : subject;
    if (subject.length > 50) return null;
  }
  if (!subject) return null;
  const line = `${subject} ${term}: ${value}.`;
  return line.length <= MAX_ANSWER ? line : null;
}

/**
 * Recommendations for a page that already appears in search: when searchers' repeated words (e.g. "pin code") are answered on the
 * page but absent from the meta description or the title, say so, and offer the answer as one line at the top of the page.
 * Deterministic; emits nothing when unsure. `existing` are the page's other recommendations: a title or description one already
 * there is not duplicated.
 */
export function searchAwareRecommendations(p: PageInput, m: PageMetrics, existing: Pick<Draft, 'affectedComponent'>[] = [], site?: SiteTermStats): Draft[] {
  if (m.impressions < SEARCH_AWARE_MIN_IMPRESSIONS) return [];
  if (!(m.ctr < 0.03 || m.position <= 20)) return [];
  const desc = p.report.extracted.seo.metaDescription ?? null;
  const title = p.report.extracted.seo.title?.trim() || null;
  const h1 = p.report.extracted.headings.items.find((h) => h.level === 1)?.text?.trim() || null;
  const text = pageText(p.report);
  if (!text) return [];
  const terms = intentTerms(p, m, site);
  const out: Draft[] = [];
  const top = [...m.queries].sort((a, b) => b.impressions - a.impressions).slice(0, 3);
  const quotedQueries = top.map((q) => `"${q.query}" (${q.impressions} impressions)`).join(', ');
  const observedGsc = `Search Console: ${m.impressions} impressions, ${m.clicks} clicks, average position ${Math.round(m.position * 10) / 10}.`;
  const has = (c: string) => existing.some((d) => d.affectedComponent === c);

  // ---- meta description
  const hit = desc && !has('<meta name="description">') ? terms.find((t) => termRegex(t.term).test(text) && !termRegex(t.term).test(desc)) : undefined;
  if (hit && desc) {
    const re = termRegex(hit.term);
    const fact = extractFact(text, re);
    const sourceSentence = quoteAround(text, re, fact);
    const proposed = fact && norm(text).includes(norm(fact)) ? composeDescription(desc, fact) : null;
    const noun = hit.term;
    out.push({
      pageUrl: p.url,
      title: `Mention "${noun}" in the meta description: searchers look for it and the page answers it`,
      category: 'metadata_improvement',
      issue: `Searchers reach this page with queries such as ${quotedQueries}, and ${hit.queries} of the page's top queries contain "${noun}". The page text answers it, but the current meta description does not mention it.`,
      evidence: {
        sourceRuleIds: [],
        observed: `${observedGsc} Current description: "${clip(desc, 200)}".`,
        affectedSection: '<meta name="description">',
        quotes: sourceSentence ? [sourceSentence] : [],
      },
      whyItMatters: 'A searcher scanning the results looks for their own words in the snippet. Google may still write its own snippet, and no ranking change is promised.',
      recommendedAction: proposed
        ? `Add the fact the page already states about "${noun}" to the meta description. A draft is given; check it against the page.`
        : `Work "${noun}" and the fact the page already gives about it into the meta description. No draft is offered because no clean fact could be extracted from the page.`,
      guidance: {
        currentValue: desc,
        proposedValue: proposed,
        proposalBasis: proposed ? `The existing description plus "${fact}", copied word for word from the page text${sourceSentence ? ` (sentence: "${sourceSentence}")` : ''}.` : null,
        requiredPoints: [`Mention "${noun}" using the page's own wording.`, 'Keep the facts already in the description.', 'Stay within about 160 characters.'],
      },
      impact: 'medium',
      effort: 'low',
      confidence: 0.6,
      developerAction: false,
      origin: 'deterministic',
      scope: 'page',
      affectedComponent: '<meta name="description">',
      // an opportunity (nothing failed): severity chosen so the engine's own prioritisation gives "medium"
      severity: 'high',
      ruleStatus: 'opportunity',
      verification: {
        howToVerify: 'Re-check the snippet in the results, then watch clicks and CTR for this page in Search Console for 28 days. The audit score will not change.',
        expectedTextPresent: proposed ? [proposed] : [],
      },
    });
  }

  // ---- title and answer block use the top term the page answers
  const answered = terms.find((t) => termRegex(t.term).test(text));
  if (answered) {
    const re = termRegex(answered.term);
    const noun = answered.term;
    const fact = extractFact(text, re);
    const grounded = fact && norm(text).includes(norm(fact)) ? fact : null;
    const quote = quoteAround(text, re, grounded);

    if (title && !has('<title>') && !re.test(title)) {
      const proposed = `${title} | ${titleCase(noun)}`;
      if (proposed.length <= MAX_TITLE) {
        out.push({
          pageUrl: p.url,
          title: `Add "${noun}" to the page title: searchers look for it and the page answers it`,
          category: 'metadata_improvement',
          issue: `Searchers reach this page with queries such as ${quotedQueries}, and ${answered.queries} of the page's top queries contain "${noun}". The page text answers it, but the current title does not mention it.`,
          evidence: { sourceRuleIds: [], observed: `${observedGsc} Current title: "${clip(title, 140)}" (${title.length} characters).`, affectedSection: '<title>', quotes: quote ? [quote] : [] },
          whyItMatters: 'The title is the most visible text in the results and a searcher looks for their own words in it. Google may still rewrite titles, and no ranking change is promised.',
          recommendedAction: `Add "${titleCase(noun)}" after the current title. A draft is given; check it against the page.`,
          guidance: {
            currentValue: title,
            proposedValue: proposed,
            proposalBasis: `The existing title plus "${titleCase(noun)}", the words searchers use, which the page text itself uses${quote ? ` (page text: "${quote}")` : ''}.`,
            requiredPoints: [`Mention "${noun}" using the page's own wording.`, 'Keep the existing title wording.', `Stay within ${MAX_TITLE} characters.`],
          },
          impact: 'medium',
          effort: 'low',
          confidence: 0.6,
          developerAction: false,
          origin: 'deterministic',
          scope: 'page',
          affectedComponent: '<title>',
          severity: 'high',
          ruleStatus: 'opportunity',
          verification: { howToVerify: 'Re-check the title in the results, then watch clicks and CTR for this page in Search Console for 28 days. The audit score will not change.', expectedTextPresent: [proposed] },
        });
      }
    }

    const line = h1 && grounded ? composeAnswer(h1, noun, grounded, re) : null;
    if (line) {
      out.push({
        pageUrl: p.url,
        title: `Answer "${noun}" at the top of the page`,
        category: 'content_addition',
        issue: `Searchers reach this page with queries such as ${quotedQueries}, and ${answered.queries} of the page's top queries contain "${noun}". The page answers it, but only further down.`,
        evidence: { sourceRuleIds: [], observed: `${observedGsc} The fact "${grounded}" appears in the page text.`, affectedSection: 'top of page', quotes: quote ? [quote] : [] },
        whyItMatters: 'A visitor who came for one fact should see it at once, and a short direct answer near the top is easy for search and AI answers to quote. No ranking change is promised.',
        recommendedAction: 'Add the short line given directly under the main heading. It only repeats a fact the page already states; check it against the page.',
        guidance: {
          currentValue: null,
          proposedValue: line,
          proposalBasis: `Built from the main heading and "${grounded}", copied word for word from the page text${quote ? ` (page text: "${quote}")` : ''}.`,
          requiredPoints: [`State the ${noun} in one short line.`, 'Use only facts already on the page.'],
        },
        impact: 'medium',
        effort: 'low',
        confidence: 0.6,
        developerAction: false,
        origin: 'deterministic',
        scope: 'page',
        severity: 'high',
        ruleStatus: 'opportunity',
        verification: { howToVerify: 'Check the line is visible under the main heading, then watch clicks and CTR for this page in Search Console for 28 days.', expectedTextPresent: [line] },
      });
    }
  }
  return out.slice(0, MAX_PER_PAGE);
}


const pct = (n: number) => `${Math.round(n * 100)}%`;

/**
 * The general query-term check as recommendations a person acts on (no text is invented):
 *   - searchers' words the page answers but neither its title nor its H1 contains, and
 *   - what searchers ask that the page never mentions (a content gap: the answer has to come from a reliable source).
 * Queries about another place or configuration are not this page's gap; the opportunity backlog handles them.
 */
export function queryGapRecommendations(p: PageInput, m: PageMetrics, existing: Pick<Draft, 'affectedComponent' | 'category' | 'title'>[] = [], site?: SiteTermStats): Draft[] {
  if (m.impressions < SEARCH_AWARE_MIN_IMPRESSIONS) return [];
  const r = queryTermReport(p, m, site);
  if (!r.terms.length) return [];
  const out: Draft[] = [];
  const observed = `Search Console: ${m.impressions} impressions, ${m.clicks} clicks, average position ${Math.round(m.position * 10) / 10}.`;
  const already = (t: string) => existing.some((d) => d.title.toLowerCase().includes(`"${t.replace(/-/g, ' ')}"`));
  const label = (t: QueryTerm) => `"${t.term.replace(/-/g, ' ')}" (${t.queries} quer${t.queries === 1 ? 'y' : 'ies'}, ${pct(t.impressionShare)} of impressions)`;

  const missing = r.missingFromTitleAndH1.filter((t) => t.onPage && t.weight >= 0.15 && !already(t.term)).slice(0, 3);
  if (missing.length) {
    out.push({
      pageUrl: p.url,
      title: `Searchers' words missing from the title and H1: ${missing.map((t) => `"${t.term.replace(/-/g, ' ')}"`).join(', ')}`,
      category: 'metadata_improvement',
      issue: `The page's real queries repeatedly use ${missing.map(label).join(', ')}. The page text uses ${missing.length === 1 ? 'it' : 'them'}, but neither the title nor the main heading does.`,
      evidence: { sourceRuleIds: [], observed: `${observed} Title: "${clip(p.report.extracted.seo.title ?? '', 140)}". H1: "${clip(p.report.extracted.headings.items.find((h) => h.level === 1)?.text ?? '', 140)}".`, affectedSection: '<title> and <h1>', quotes: [] },
      whyItMatters: 'Searchers scan results and headings for their own words. These words are specific to this page on this site (rare in other pages\' queries), so they describe what this page is for. No ranking change is promised.',
      recommendedAction: 'Work the most important of these words into the title or the H1 in natural wording, using the page\'s own facts. Do not list them as keywords.',
      guidance: { currentValue: p.report.extracted.seo.title ?? null, proposedValue: null, proposalBasis: null, requiredPoints: missing.map((t) => `Use "${t.term.replace(/-/g, ' ')}" as the page itself does.`) },
      impact: missing[0]!.weight >= 0.3 ? 'medium' : 'low',
      effort: 'low',
      confidence: 0.55,
      developerAction: false,
      origin: 'deterministic',
      scope: 'page',
      affectedComponent: '<h1>',
      severity: 'medium',
      ruleStatus: 'opportunity',
      verification: { howToVerify: 'Check the title and H1 contain the words, then watch clicks and CTR in Search Console for 28 days.', expectedTextPresent: [] },
    });
  }

  const gaps = r.terms.filter((t) => !t.onPage && (t.info || t.weight >= 0.2) && !already(t.term)).slice(0, 2);
  for (const g of gaps) {
    const noun = g.term.replace(/-/g, ' ');
    out.push({
      pageUrl: p.url,
      title: `Answer what searchers ask: "${noun}"`,
      category: 'content_addition',
      issue: `Searchers reach this page with ${label(g)}, and the page never mentions "${noun}". Visitors who came for it leave without an answer.`,
      evidence: { sourceRuleIds: [], observed, affectedSection: 'main content', quotes: [] },
      whyItMatters: 'A page that answers the question its visitors arrive with keeps them and earns the click; a page that does not is the first a searcher abandons. Google rewards pages that satisfy the query, not pages that repeat it.',
      recommendedAction: `Add a short, specific answer about "${noun}" for this page, from a reliable source (the site's own data or an official record). If the site cannot answer it reliably, say where the answer can be found.`,
      guidance: { currentValue: null, proposedValue: null, proposalBasis: null, requiredPoints: [`Answer "${noun}" for this page specifically.`, 'State a figure only with its source and date.', 'Keep it short and near the top if it is the main question.'] },
      impact: g.impressionShare >= 0.3 ? 'medium' : 'low',
      effort: 'medium',
      confidence: 0.5,
      developerAction: false,
      origin: 'deterministic',
      scope: 'page',
      severity: 'medium',
      ruleStatus: 'opportunity',
      verification: { howToVerify: `Check the page answers "${noun}", then watch the queries that contain it in Search Console for 28 days.`, expectedTextPresent: [] },
    });
  }
  return out;
}
