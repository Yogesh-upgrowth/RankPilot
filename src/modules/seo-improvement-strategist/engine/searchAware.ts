import type { PageMetrics } from '../../search-console/engine/opportunities';
import { clip, norm, oneLine, pageText, type Draft, type PageInput } from './util';

/** A page needs this many impressions before its searches are read at all. */
export const SEARCH_AWARE_MIN_IMPRESSIONS = 20;
const MAX_QUERIES = 8;
const MIN_LEN = 90;
const MAX_LEN = 160;

const STOP = new Set(
  'a an and are as at be by for from how in is it of on or the to what when where which who why with near me my best top vs do does can i you your we our this that these those about into than then there here has have'.split(' '),
);

const words = (s: string): string[] => s.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean);

/**
 * Only terms that name a specific piece of information a searcher wants are acted on. Generic words that nearly every page of a
 * site contains ("price", "real estate", "properties", a city or locality name) say nothing about what the page should state, and
 * appending them to a title only stuffs it. The list is deliberately short; extend it as new kinds of answers are confirmed useful.
 */
const SEARCHER_INTENT = ['pin code', 'pincode', 'nearest metro', 'metro station', 'metro', 'circle rate', 'floor plan', 'possession', 'rera', 'address', 'distance'];
export const isSearcherIntent = (term: string): boolean => {
  const t = term.toLowerCase().replace(/-/g, ' ').trim();
  return SEARCHER_INTENT.some((k) => t === k || t.split(' ').join(' ').includes(k));
};

/** Words that belong to the page's own subject or the site's name: they are not "intent". */
function subjectWords(p: PageInput): Set<string> {
  const out = new Set<string>();
  const add = (s: string | null | undefined) => words(s ?? '').forEach((w) => out.add(w));
  try {
    const u = new URL(p.url);
    add(u.hostname.replace(/^www\./, '').replace(/\.[a-z.]+$/, ''));
    add(decodeURIComponent(u.pathname));
  } catch {
    add(p.url);
  }
  add(p.report.extracted.headings.items.find((h) => h.level === 1)?.text);
  return out;
}

/** Regex that finds a term in text, tolerating "pin code" / "pincode" / "pin-code" / "pin codes". */
export function termRegex(term: string): RegExp {
  const ws = term.split(' ').map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
  return new RegExp(`\\b${ws.join('[\\s-]?')}(?:s|es)?\\b`, 'i');
}

interface Term {
  term: string;
  queries: number;
  impressionShare: number;
}

/** Words and two-word phrases shared by several of the page's top queries. */
export function intentTerms(p: PageInput, m: PageMetrics): Term[] {
  const top = [...m.queries].sort((a, b) => b.impressions - a.impressions).slice(0, MAX_QUERIES);
  const total = top.reduce((s, q) => s + q.impressions, 0);
  if (!top.length || total <= 0) return [];
  const subject = subjectWords(p);
  const usable = (w: string) => !STOP.has(w) && !subject.has(w) && !/^\d+$/.test(w) && w.length > 1;
  const stats = new Map<string, { qs: number; imp: number }>();
  for (const q of top) {
    const ws = words(q.query);
    const cands = new Set<string>();
    ws.forEach((w, i) => {
      if (usable(w)) cands.add(w);
      if (i + 1 < ws.length && usable(w) && usable(ws[i + 1]!)) cands.add(`${w} ${ws[i + 1]}`);
    });
    for (const c of cands) {
      const s = stats.get(c) ?? { qs: 0, imp: 0 };
      s.qs += 1;
      s.imp += q.impressions;
      stats.set(c, s);
    }
  }
  const ok = [...stats.entries()]
    .filter(([, s]) => s.qs >= 2 || s.imp / total >= 0.4)
    .map(([term, s]): Term => ({ term, queries: s.qs, impressionShare: s.imp / total }));
  // a phrase replaces its own words ("pin code" hides "pin" and "code")
  const hidden = new Set(ok.filter((t) => t.term.includes(' ')).flatMap((t) => t.term.split(' ')));
  return ok.filter((t) => (t.term.includes(' ') || !hidden.has(t.term)) && isSearcherIntent(t.term)).sort((a, b) => b.impressionShare - a.impressionShare || b.queries - a.queries);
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
export function searchAwareRecommendations(p: PageInput, m: PageMetrics, existing: Pick<Draft, 'affectedComponent'>[] = []): Draft[] {
  if (m.impressions < SEARCH_AWARE_MIN_IMPRESSIONS) return [];
  if (!(m.ctr < 0.03 || m.position <= 20)) return [];
  const desc = p.report.extracted.seo.metaDescription ?? null;
  const title = p.report.extracted.seo.title?.trim() || null;
  const h1 = p.report.extracted.headings.items.find((h) => h.level === 1)?.text?.trim() || null;
  const text = pageText(p.report);
  if (!text) return [];
  const terms = intentTerms(p, m);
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

