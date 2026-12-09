import type { BenchmarkPage, GapFinding, Market, Strength } from '../../competitor-benchmark/types';
import type { CompetitorEvidence, Guidance, Level, PageCompetition, Priority, RecCategory, Recommendation } from '../types';
import { normUrl } from './searchConsole';
import { clip, norm, oneLine, type Draft, type PageInput } from './util';

/**
 * The finished competitor analysis a plan is built with, reduced to what the planner needs. Only a completed analysis is used:
 * a failed or skipped one adds a note to the plan and nothing else.
 */
export interface CompetitorContext {
  benchmarkId: string;
  market: Market;
  pages: BenchmarkPage[];
}

/** The minimal shape of a stored analysis (GET /competitor-benchmarks/:id); kept structural so this engine stays pure. */
export interface BenchmarkLike {
  id: string;
  status: string;
  market: Market;
  pages: BenchmarkPage[];
}

export function competitorContext(b: BenchmarkLike | null | undefined): CompetitorContext | null {
  if (!b || b.status !== 'completed') return null;
  return { benchmarkId: b.id, market: b.market, pages: b.pages.filter((p) => p.status === 'done') };
}

/** The analysed page that belongs to an audited page: by audit id, else by URL. */
export function benchmarkPageFor(ctx: CompetitorContext | null | undefined, p: Pick<PageInput, 'auditId' | 'url'>): BenchmarkPage | null {
  if (!ctx) return null;
  return ctx.pages.find((b) => b.auditId === p.auditId) ?? ctx.pages.find((b) => normUrl(b.url) === normUrl(p.url)) ?? null;
}

/** Every URL the analysis of this page names (pages compared, their final URLs, every Google result checked). */
export function knownCompetitorUrls(bp: BenchmarkPage): Set<string> {
  const out = new Set<string>();
  for (const c of bp.competitors) {
    out.add(normUrl(c.url));
    if (c.finalUrl) out.add(normUrl(c.finalUrl));
  }
  for (const r of bp.serp?.organic ?? []) out.add(normUrl(r.url));
  return out;
}

/**
 * Keeps only the cited pages the analysis really compared. Returns undefined when nothing survives, so a recommendation can
 * never present an invented competitor as evidence.
 */
export function validateCompetitorEvidence(ev: CompetitorEvidence | undefined, ctx: CompetitorContext | null | undefined, pageUrl: string, scope: 'page' | 'site'): CompetitorEvidence | undefined {
  if (!ev || !ctx || ev.benchmarkId !== ctx.benchmarkId) return undefined;
  const pages = scope === 'site' ? ctx.pages : ctx.pages.filter((b) => normUrl(b.url) === normUrl(pageUrl));
  const known = new Set(pages.flatMap((b) => [...knownCompetitorUrls(b)]));
  const items = ev.items.filter((i) => known.has(normUrl(i.url)) && i.observed.trim().length > 0);
  return items.length ? { ...ev, items } : undefined;
}

const readCount = (bp: BenchmarkPage) => bp.competitors.filter((c) => c.profile && c.fetch.status === 'ok').length;
export const sourceOf = (bp: BenchmarkPage): CompetitorEvidence['source'] => (bp.serp ? bp.serp.provider : 'user_urls');

function evidenceOf(f: GapFinding, bp: BenchmarkPage, ctx: CompetitorContext): CompetitorEvidence | undefined {
  const items = f.citations.slice(0, 6).map((c) => ({ position: c.position, domain: clip(c.domain, 200), url: c.url, source: c.source, observed: clip(oneLine(c.observed), 300) }));
  if (!items.length) return undefined;
  return {
    benchmarkId: ctx.benchmarkId,
    keyword: bp.keyword ? clip(bp.keyword, 160) : null,
    market: { country: ctx.market.country, language: ctx.market.language, location: ctx.market.location },
    source: sourceOf(bp),
    retrievedAt: bp.serp?.retrievedAt ?? null,
    ownPosition: bp.serp?.ownPosition ?? null,
    coverage: { count: f.coverage.count, of: f.coverage.of, includesTop1: f.coverage.includesTop1 },
    items,
  };
}

const LOWER: Record<Exclude<Priority, 'critical'>, Exclude<Priority, 'critical'>> = { high: 'medium', medium: 'low', low: 'optional', optional: 'optional' };

/**
 * Priority from the strength of the comparison: most pages read, #1 among them = high; most of them, or #1 and one other =
 * medium; fewer = low. One level lower when this page already ranks in the top 3 (the gap matters less) or when fewer than
 * three competitor pages could be read (thin evidence). The reason is given in words.
 */
export function competitorPriority(f: Pick<GapFinding, 'strength' | 'coverage' | 'kind'>, bp: BenchmarkPage): { priority: Exclude<Priority, 'critical'>; reason: string } {
  const base: Record<Strength, Exclude<Priority, 'critical'>> = { strong: 'high', moderate: 'medium', weak: 'low' };
  let priority = base[f.strength];
  const what =
    f.kind === 'format'
      ? `${f.coverage.count} of the top ${f.coverage.of} Google results are of another kind of page`
      : f.kind === 'questions'
        ? `Google shows these questions for the search${f.coverage.count ? `, and ${f.coverage.count} of ${f.coverage.of} competitor pages read answer them` : ''}`
        : `${f.coverage.count} of ${f.coverage.of} competitor pages read${f.coverage.includesTop1 ? ', including the top result,' : ''} have it`;
  const parts = [`Based on the competitor comparison: ${what} (${f.strength} evidence).`];
  const pos = bp.serp?.ownPosition ?? null;
  const read = readCount(bp);
  if (pos !== null && pos <= 3) {
    priority = LOWER[priority];
    parts.push(`Lowered one level: this page already ranks #${pos}.`);
  } else if (read < 3 && f.kind !== 'format') {
    priority = LOWER[priority];
    parts.push(`Lowered one level: only ${read} competitor page${read === 1 ? ' was' : 's were'} read.`);
  }
  parts.push('Competitor presence is a signal, not proof of why a page ranks.');
  return { priority, reason: parts.join(' ') };
}

interface KindSpec {
  category: RecCategory;
  impact: Level;
  effort: Level;
  section: string;
  developer?: boolean;
}

const KIND: Record<GapFinding['kind'], KindSpec> = {
  subtopic: { category: 'content_addition', impact: 'medium', effort: 'medium', section: 'Main content: a new section' },
  faq: { category: 'content_addition', impact: 'medium', effort: 'medium', section: 'Main content: a questions-and-answers section' },
  questions: { category: 'content_addition', impact: 'medium', effort: 'medium', section: 'Main content' },
  schema: { category: 'structured_data', impact: 'low', effort: 'low', section: 'JSON-LD structured data', developer: true },
  depth: { category: 'content_update', impact: 'medium', effort: 'high', section: 'Main content' },
  table: { category: 'table_addition', impact: 'low', effort: 'medium', section: 'Main content' },
  images: { category: 'image_addition', impact: 'low', effort: 'medium', section: 'Main content images' },
  title_keyword: { category: 'metadata_improvement', impact: 'high', effort: 'low', section: '<title>' },
  h1_keyword: { category: 'heading_improvement', impact: 'medium', effort: 'low', section: '<h1>' },
  items: { category: 'content_update', impact: 'medium', effort: 'medium', section: 'The listings on the page' },
  format: { category: 'content_rewrite', impact: 'high', effort: 'high', section: 'Whole page' },
};

const UNKNOWABLE = 'Whether it changes this page’s ranking cannot be known in advance.';
const OWN_WORDS = 'Write it from your own knowledge and data; the competitor examples only show what searchers are offered elsewhere, and must not be copied.';
const schemaTypeOf = (f: GapFinding) => f.id.startsWith('schema:') ? f.id.slice('schema:'.length) : f.label.replace(/ markup$/, '');

function texts(f: GapFinding, bp: BenchmarkPage): { title: string; why: string; action: string; guidance: Partial<Guidance>; verify: string } {
  const kw = bp.keyword ?? 'this search';
  const q = `"${clip(kw, 80)}"`;
  const seen = f.points.slice(0, 4).map((pt) => `Seen on ${pt}`);
  switch (f.kind) {
    case 'subtopic':
      return {
        title: f.own.status === 'missing' ? `Add a section on "${clip(f.label, 80)}"` : `Give "${clip(f.label, 80)}" a heading and section of its own`,
        why: `Pages that rank for ${q} give this subject a section, so searchers for it are likely to expect it. ${UNKNOWABLE}`,
        action: `${f.own.status === 'missing' ? `Add a section headed something like "${clip(f.label, 80)}"` : `Turn the passing mention into a section with its own heading`} that covers it for this page’s subject. ${OWN_WORDS}`,
        guidance: { suggestedHeading: clip(f.suggestedHeading ?? f.label, 200), requiredPoints: [`What a reader looking for "${clip(f.label, 80)}" needs to know about this page’s subject, from your own information.`, ...seen] },
        verify: `Re-run the audit and the competitor analysis: the page should have a heading on "${clip(f.label, 80)}", and the finding should no longer appear.`,
      };
    case 'faq':
      return {
        title: 'Add a questions-and-answers section',
        why: `Most pages that rank for ${q} answer common questions in a section of their own; this page has none. ${UNKNOWABLE}`,
        action: `Add a short questions-and-answers section with the questions your own customers ask about this subject, each answered in two or three sentences. ${OWN_WORDS}`,
        guidance: { suggestedHeading: 'Frequently asked questions', requiredPoints: ['Questions your customers actually ask, answered plainly.', 'Answers you can stand behind; no prices or figures you cannot substantiate.', ...seen] },
        verify: 'Re-run the audit and the competitor analysis: the page should have a questions-and-answers section.',
      };
    case 'questions':
      return {
        title: 'Answer the questions Google shows for this search',
        why: `Google lists these questions under "People also ask" for ${q}, so searchers ask them; the page does not answer them yet. ${UNKNOWABLE}`,
        action: `Answer each question where it fits on the page (or in a questions-and-answers section), only where you can answer accurately. ${OWN_WORDS}`,
        guidance: { requiredPoints: f.points.slice(0, 8).map((x) => clip(x, 300)) },
        verify: 'Re-run the competitor analysis: these questions should no longer be listed as unanswered.',
      };
    case 'schema': {
      const type = schemaTypeOf(f);
      return {
        title: `Add ${type} markup that describes this page`,
        why: `${f.summary} Markup only describes what is already visible on the page. ${UNKNOWABLE}`,
        action: `Add JSON-LD of type ${type} that matches the visible content of this page exactly. Do not mark up anything the page does not show.`,
        guidance: { requiredPoints: [...f.points.slice(0, 2).map((x) => clip(x, 300)), 'Validate it with Google’s Rich Results Test or the Schema Markup Validator.'] },
        verify: `Re-run the audit: the page’s structured data should list ${type} with no errors.`,
      };
    }
    case 'depth':
      return {
        title: bp.pageType.type === 'category' ? 'Add descriptive text around the listings' : 'Cover the subject in the depth the top-ranking pages do',
        why: `${f.summary} ${UNKNOWABLE}`,
        action: bp.pageType.type === 'category'
          ? `Add a short introduction and guidance around the listings that helps a searcher choose. ${OWN_WORDS}`
          : `Cover the parts of the subject a searcher still needs answered (see the other competitor items for this page) rather than adding words for length. ${OWN_WORDS}`,
        guidance: { requiredPoints: f.points.length ? f.points.slice(0, 6).map((x) => clip(x, 300)) : ['What a searcher needs answered that the page does not yet cover.'] },
        verify: 'Re-run the audit and the competitor analysis: the depth finding should no longer appear.',
      };
    case 'table':
      return {
        title: 'Summarise the key facts in a table',
        why: `${f.summary} A table lets a reader compare options at a glance. ${UNKNOWABLE}`,
        action: `Add a table of the facts a reader compares (for example sizes, prices or features you can substantiate). ${OWN_WORDS}`,
        guidance: { requiredPoints: ['Only facts shown elsewhere on the page or that you can substantiate.', 'Use a real HTML table with a header row.'] },
        verify: 'Re-run the competitor analysis: the page should have a data table of at least 3 rows and 2 columns.',
      };
    case 'images':
      return {
        title: 'Show images of what the page describes',
        why: `${f.summary} ${UNKNOWABLE}`,
        action: 'Add your own photos or diagrams of what the page describes, each with descriptive alt text. Do not use competitors’ images.',
        guidance: { requiredPoints: ['Original images (photos, plans, diagrams) of what the page covers.', 'Descriptive alt text for each.'] },
        verify: 'Re-run the audit: the page should show more content images, each with alt text.',
      };
    case 'title_keyword':
      return {
        title: `Put the search words ${q} in the title`,
        why: `${f.summary} The title is the main text Google and searchers use to judge whether a page matches the search. ${UNKNOWABLE}`,
        action: `Rewrite the title so it contains the words of ${q} naturally, with the page subject first, in under about 60 characters.`,
        guidance: { currentValue: bp.own?.profile?.title ? clip(bp.own.profile.title, 400) : null, requiredPoints: [`Contain the words of ${q}.`, 'Lead with the page subject.', 'Do not repeat words to add keywords.'] },
        verify: `Re-run the audit: the title should contain the words of ${q}.`,
      };
    case 'h1_keyword':
      return {
        title: `Put the search words ${q} in the main heading`,
        why: `${f.summary} ${UNKNOWABLE}`,
        action: `Rewrite the main heading (H1) so it names the page subject with the words of ${q}.`,
        guidance: { currentValue: bp.own?.profile?.h1 ? clip(bp.own.profile.h1, 400) : null, requiredPoints: [`Contain the words of ${q}.`, 'Keep one H1 on the page.'] },
        verify: `Re-run the audit: the H1 should contain the words of ${q}.`,
      };
    case 'items':
      return {
        title: 'Check whether the page lists enough options for this search',
        why: `${f.summary} ${UNKNOWABLE}`,
        action: 'If you have more matching listings, show them on this page (or link to the full list). Do not pad the page with listings that do not match the search.',
        guidance: { requiredPoints: ['Only listings that match the page’s search.'] },
        verify: 'Re-run the competitor analysis: the item count finding should no longer appear.',
      };
    case 'format':
      return {
        title: clip(`${f.label}: consider whether this page matches what searchers want`, 200),
        why: `${f.summary} When Google mostly shows one kind of page, searchers usually want that kind. ${UNKNOWABLE}`,
        action: f.label.includes('listing')
          ? 'Consider targeting this search with a listing page (or adding the listings to this one), and giving this page a search it fits better.'
          : 'Consider targeting this search with a guide or article (or adding guidance to this page), and giving this page a search it fits better.',
        guidance: { requiredPoints: [] },
        verify: 'Re-run the competitor analysis after the change.',
      };
  }
}

const isTitleDraft = (d: Draft) => d.category === 'metadata_improvement' && (d.evidence.affectedSection === '<title>' || d.affectedComponent === '<title>');
const isH1Draft = (d: Draft) => d.evidence.affectedSection === '<h1>' || d.affectedComponent === '<h1>' || d.evidence.sourceRuleIds.includes('ONP-007');

/** An existing recommendation for the same page that already asks for what the finding shows, if any. */
function matchingDraft(f: GapFinding, existing: Draft[], pageUrl: string): Draft | null {
  const mine = existing.filter((d) => d.pageUrl === pageUrl && (d.scope ?? 'page') === 'page');
  switch (f.kind) {
    case 'title_keyword':
      return mine.find(isTitleDraft) ?? null;
    case 'h1_keyword':
      return mine.find(isH1Draft) ?? null;
    case 'schema': {
      const type = norm(schemaTypeOf(f));
      return mine.find((d) => d.category === 'structured_data' && new RegExp(`\\b${type.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`).test(norm(`${d.title} ${d.issue} ${d.evidence.observed}`))) ?? null;
    }
    case 'subtopic': {
      const label = norm(f.label);
      return mine.find((d) => !!d.guidance?.suggestedHeading && (norm(d.guidance.suggestedHeading).includes(label) || label.includes(norm(d.guidance.suggestedHeading)))) ?? null;
    }
    case 'faq':
      return mine.find((d) => d.category === 'content_addition' && /\b(faq|questions)\b/i.test(d.guidance?.suggestedHeading ?? '')) ?? null;
    default:
      return null;
  }
}

/** Adds the competitor evidence to an existing recommendation instead of repeating it as a second one. */
function attach(d: Draft, f: GapFinding, ev: CompetitorEvidence | undefined): void {
  if (ev && !d.evidence.competitors) d.evidence = { ...d.evidence, competitors: ev };
  d.evidence = { ...d.evidence, observed: clip(oneLine(`${d.evidence.observed} Competitor comparison: ${f.summary}`), 900) };
  const pts = d.guidance?.requiredPoints ?? [];
  const extra = f.kind === 'title_keyword' || f.kind === 'h1_keyword' ? [f.summary] : f.points.slice(0, 2);
  d.guidance = { ...(d.guidance ?? {}), requiredPoints: [...pts, ...extra.map((x) => clip(x, 300))].slice(0, 12) };
}

export interface CompetitorDrafts {
  drafts: Draft[];
  /** findings added as evidence to an existing recommendation instead of a new one */
  attached: number;
  /** findings not turned into a recommendation (too weak), with why */
  skipped: { id: string; reason: string }[];
}

/**
 * Turns the comparison for one page into recommendations. Each one names the competitor pages it rests on (validated again in
 * finalize), states the strength of the evidence and never claims an outcome. A finding that an existing recommendation already
 * covers (the audit's own title rewrite, for example) is attached to it as evidence instead of being repeated.
 */
export function competitorRecommendations(p: PageInput, bp: BenchmarkPage, existing: Draft[], ctx: CompetitorContext): CompetitorDrafts {
  const drafts: Draft[] = [];
  const skipped: CompetitorDrafts['skipped'] = [];
  let attached = 0;
  for (const f of bp.gaps) {
    // a weak subject gap from Google's results is noise; one from pages the user chose to compare with is kept (it was asked for)
    if (f.kind === 'subtopic' && f.strength === 'weak' && !f.coverage.onlyUserUrls) {
      skipped.push({ id: f.id, reason: 'Too few of the pages read have it.' });
      continue;
    }
    const ev = evidenceOf(f, bp, ctx);
    const match = matchingDraft(f, [...existing, ...drafts], p.url);
    if (match) {
      attach(match, f, ev);
      attached += 1;
      continue;
    }
    const spec = KIND[f.kind];
    const t = texts(f, bp);
    const pr = competitorPriority(f, bp);
    const evidence: Recommendation['evidence'] = {
      sourceRuleIds: [],
      observed: clip(oneLine(`${f.summary} ${f.own.observed}`), 900),
      affectedSection: spec.section,
      quotes: [],
      ...(ev ? { competitors: ev } : {}),
    };
    drafts.push({
      pageUrl: p.url,
      title: clip(t.title, 200),
      category: spec.category,
      issue: clip(oneLine(f.summary), 700),
      evidence,
      whyItMatters: clip(oneLine(t.why), 700),
      recommendedAction: clip(oneLine(t.action), 900),
      guidance: t.guidance,
      impact: f.kind === 'subtopic' && f.strength === 'strong' ? 'high' : spec.impact,
      effort: spec.effort,
      confidence: f.confidence,
      developerAction: !!spec.developer,
      affectedComponent: spec.developer ? 'JSON-LD in the page template' : null,
      severity: 'medium',
      ruleStatus: 'opportunity',
      priorityOverride: pr,
      verification: { howToVerify: t.verify },
    });
  }
  return { drafts, attached, skipped };
}

/** The per-page summary shown with the diagnosis. */
export function competitionSummary(bp: BenchmarkPage, findings: number): PageCompetition {
  return {
    keyword: bp.keyword,
    keywordSource: bp.keywordSource,
    ownPosition: bp.serp?.ownPosition ?? null,
    ownNote: bp.serp?.ownNote ?? null,
    source: sourceOf(bp),
    pagesCompared: bp.competitors.length,
    pagesRead: readCount(bp),
    pagesNotRead: bp.competitors.filter((c) => !c.profile || c.fetch.status !== 'ok').map((c) => ({ domain: c.domain, status: c.fetch.status })),
    findings,
  };
}
