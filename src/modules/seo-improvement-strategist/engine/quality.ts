import { PRIORITIES, recommendationSchema, type Priority, type Recommendation, type RoadmapGroup } from '../types';
import { validateCompetitorEvidence, type CompetitorContext } from './competitors';
import { applySearchConsole, gscIndex, type GscContext } from './searchConsole';
import { norm, prioritize, type Draft, type PageInput } from './util';

/** Advice that is true of every page and tells the owner nothing: never emitted, whoever proposes it. */
const GENERIC = /^(add more keywords|write (a )?longer|make (the )?(article|content|page) longer|add more (images|content|text)|improve (the )?(content|seo|quality|ranking)|optimi[sz]e (the )?(page|content|seo)|increase (the )?word count|use more keywords)\b/i;

export interface Rejected {
  title: string;
  reason: string;
}

/** Everything on a page that a quote or a named detail may legitimately come from. */
export function corpusOf(p: PageInput): string {
  const r = p.report;
  return norm(
    [
      r.extracted.mainContent.text,
      r.extracted.seo.title ?? '',
      r.extracted.seo.metaDescription ?? '',
      ...r.extracted.headings.items.map((h) => h.text),
      ...r.extracted.links.items.map((l) => `${l.anchorText} ${l.href}`),
      ...r.extracted.images.items.map((i) => `${i.alt ?? ''} ${i.src}`),
    ].join('\n'),
  );
}

const ORDER = Object.fromEntries(PRIORITIES.map((p, i) => [p, i])) as Record<Priority, number>;
const LEVEL = { high: 0, medium: 1, low: 2 } as const;

/**
 * Stage E: the quality gate that every recommendation passes, whether the deterministic engine or the model proposed it. A
 * recommendation is dropped (and the reason kept) when it is generic, rests on no evidence, quotes text the page does not contain,
 * cites an audit rule that does not exist, or names a URL that was not audited. Competitor evidence is kept only for pages the
 * competitor analysis really compared. Priorities come from our own rule (see prioritize, or the competitor comparison's own
 * rule for items that rest on it), never from the proposer. Survivors are validated against the schema, ordered,
 * de-duplicated and numbered.
 */
export function finalize(drafts: Draft[], pages: PageInput[], origin: 'deterministic' | 'ai' = 'deterministic', startAt = 0, gsc?: GscContext, competitors?: CompetitorContext | null): { recommendations: Recommendation[]; rejected: Rejected[] } {
  const known = new Set(pages.flatMap((p) => [p.url, p.report.overview.finalUrl]));
  const ruleIds = new Set(pages.flatMap((p) => p.report.ruleResults.map((r) => r.ruleId)));
  const corpora = new Map(pages.map((p) => [p.url, corpusOf(p)]));
  const allText = [...corpora.values()].join('\n');
  const rejected: Rejected[] = [];
  const seen = new Set<string>();
  const kept: Omit<Recommendation, 'id'>[] = [];
  const gscMap = gsc ? gscIndex(gsc) : null;

  for (const d of drafts) {
    const why = (reason: string) => rejected.push({ title: d.title.slice(0, 120), reason });
    if (GENERIC.test(d.title.trim())) {
      why('Generic advice that is not tied to this page.');
      continue;
    }
    const corpus = d.scope === 'site' ? allText : (corpora.get(d.pageUrl) ?? allText);
    const quotes = (d.evidence.quotes ?? []).filter((q) => corpus.includes(norm(q)));
    const droppedQuotes = (d.evidence.quotes ?? []).length - quotes.length;
    const rules = (d.evidence.sourceRuleIds ?? []).filter((id) => ruleIds.has(id));
    const rivals = validateCompetitorEvidence(d.evidence.competitors, competitors, d.pageUrl, d.scope ?? 'page');
    const hasEvidence = rules.length > 0 || quotes.length > 0 || !!rivals || !!d.evidence.affectedSection || (d.affectedUrls?.length ?? 0) > 0;
    if (!hasEvidence || ((d.origin ?? origin) === 'ai' && quotes.length === 0 && rules.length === 0 && !rivals)) {
      why(droppedQuotes ? 'Its supporting quote does not appear on the page.' : d.evidence.competitors && !rivals ? 'It cites competitor pages the competitor analysis did not compare.' : 'It cites no audit rule, quoted text or affected section.');
      continue;
    }
    // an item that rests only on competitors must name ones that were really compared
    if (d.priorityOverride && d.evidence.competitors && !rivals && rules.length === 0 && quotes.length === 0) {
      why('It cites competitor pages the competitor analysis did not compare.');
      continue;
    }
    // internal links may only name audited pages
    const g = d.guidance ?? {};
    let links = g.links ?? [];
    if (links.length) {
      const before = links.length;
      links = links.filter((l) => known.has(l.sourceUrl) && known.has(l.destinationUrl));
      if (links.length < before && !links.length && d.category === 'internal_linking' && rules.length === 0) {
        why('It named URLs that were not audited.');
        continue;
      }
    }
    if (d.category === 'internal_linking' && !links.length && rules.length === 0) {
      why('An internal-link suggestion needs an audited destination page.');
      continue;
    }
    const pr = d.priorityOverride ?? prioritize({ severity: d.severity, ruleStatus: d.ruleStatus, impact: d.impact, pages: d.pages ?? d.affectedUrls?.length, blocksIndexing: d.blocksIndexing });
    const key = `${d.category}|${d.scope ?? 'page'}|${norm(d.pageUrl)}|${norm(d.title)}`;
    if (seen.has(key)) {
      why('Duplicate of another recommendation.');
      continue;
    }
    seen.add(key);
    kept.push({
      scope: d.scope ?? 'page',
      pageUrl: d.pageUrl,
      affectedUrls: d.affectedUrls ?? [],
      title: d.title,
      category: d.category,
      issue: d.issue,
      evidence: { sourceRuleIds: rules, observed: d.evidence.observed, affectedSection: d.evidence.affectedSection ?? null, quotes, ...(rivals ? { competitors: rivals } : {}) },
      whyItMatters: d.whyItMatters,
      recommendedAction: d.recommendedAction,
      guidance: { suggestedHeading: null, suggestedPosition: null, requiredPoints: [], existingContext: null, currentValue: null, proposedValue: null, proposalBasis: null, visual: null, outdated: null, ...g, links },
      priority: pr.priority,
      priorityReason: pr.reason,
      impact: d.impact,
      effort: d.effort,
      confidence: Math.max(0, Math.min(1, d.confidence)),
      origin: d.origin ?? origin,
      developerAction: d.developerAction,
      affectedComponent: d.affectedComponent ?? null,
      requiresResearch: d.requiresResearch ?? false,
      researchNeeded: d.researchNeeded ?? null,
      research: [],
      verification: { reauditRules: [], expectedTextPresent: [], ...d.verification, howToVerify: d.verification?.howToVerify ?? 'Re-run the audit and confirm the issue no longer appears.' },
      status: 'pending',
    });
  }

  if (gscMap) for (const k of kept) applySearchConsole(k, gscMap, gsc!);
  const imp = (r: Omit<Recommendation, 'id'>) => r.evidence.searchConsole?.impressions ?? 0;
  kept.sort((a, b) => ORDER[a.priority] - ORDER[b.priority] || imp(b) - imp(a) || LEVEL[a.impact] - LEVEL[b.impact] || LEVEL[b.effort] - LEVEL[a.effort] || b.confidence - a.confidence);
  const recommendations: Recommendation[] = [];
  kept.forEach((k, i) => {
    const parsed = recommendationSchema.safeParse({ ...k, id: `REC-${String(startAt + i + 1).padStart(3, '0')}` });
    if (parsed.success) recommendations.push(parsed.data);
    else rejected.push({ title: k.title.slice(0, 120), reason: `Failed schema validation: ${parsed.error.issues[0]?.path.join('.')} ${parsed.error.issues[0]?.message}` });
  });
  return { recommendations, rejected };
}

/** Quick wins (cheap and worth doing), high-impact work, medium-term work, and everything that can wait. Each recommendation is in exactly one group. */
export function buildRoadmap(recs: Recommendation[]): RoadmapGroup[] {
  const groups: RoadmapGroup[] = [
    { key: 'quick_wins', label: 'Quick wins: low effort, worthwhile', recommendationIds: [] },
    { key: 'high_impact', label: 'High-impact improvements', recommendationIds: [] },
    { key: 'medium_term', label: 'Medium-term improvements', recommendationIds: [] },
    { key: 'longer_term', label: 'Longer-term or optional', recommendationIds: [] },
  ];
  for (const r of recs) {
    const worthIt = r.priority === 'critical' || r.priority === 'high' || r.priority === 'medium';
    const g = r.effort === 'low' && worthIt ? 0 : r.priority === 'critical' || r.priority === 'high' ? 1 : r.priority === 'medium' ? 2 : 3;
    groups[g]!.recommendationIds.push(r.id);
  }
  return groups;
}

export const countBy = <T extends string>(xs: T[]): Record<T, number> => xs.reduce((m, x) => ({ ...m, [x]: (m[x as keyof typeof m] ?? 0) + 1 }), {} as Record<T, number>);

/** Counts per priority, with every level present. */
export const priorityCounts = (xs: Priority[]): Record<Priority, number> => {
  const out: Record<Priority, number> = { critical: 0, high: 0, medium: 0, low: 0, optional: 0 };
  for (const x of xs) out[x] += 1;
  return out;
};
