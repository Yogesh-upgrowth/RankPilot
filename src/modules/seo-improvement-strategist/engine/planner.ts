import type { LLMProvider } from '../../content-generation/providers/interfaces';
import type { SiteSummary } from '../../seo-auditor/types/site';
import { runCompetitorGapsAi } from '../ai/competitorGapsAi';
import { runGapsAi } from '../ai/gapsAi';
import { attachResearch, type ResearchProvider } from '../research/provider';
import { COMPETITOR_SOURCE_LABEL, ENGINE_VERSION, PLAN_SCHEMA_VERSION, PRIORITIES, type AiRunSummary, type ImprovementPlanReport, type PagePlan, type UserContext } from '../types';
import { interpretAudit } from './auditInterpreter';
import { contentRecommendations } from './content';
import { diagnose } from './diagnosis';
import { freshnessRecommendations } from './freshness';
import { internalLinkRecommendations } from './internalLinks';
import { metadataRecommendations } from './metadata';
import { benchmarkPageFor, competitionSummary, competitorRecommendations, type CompetitorContext } from './competitors';
import { buildRoadmap, countBy, finalize, priorityCounts } from './quality';
import { gscIndex, normUrl, type GscContext } from './searchConsole';
import { qualityRecommendations } from '../../content-intel/engine/recommendations';
import { queryGapRecommendations, searchAwareRecommendations, siteTermStats } from './searchAware';
import { siteWideRecommendations } from './siteWide';
import type { Draft, PageInput } from './util';
import { altProblemImages, imageKey, visualRecommendations } from './visuals';

export interface PlanArgs {
  mode: 'page' | 'site';
  pages: PageInput[];
  siteSummary: SiteSummary | null;
  source: ImprovementPlanReport['source'];
  userContext: UserContext;
  options: { useAi: boolean; research: boolean };
  aiProvider?: LLMProvider;
  researchProvider?: ResearchProvider;
  now?: number;
  /** Search Console page metrics (from a stored snapshot); omitted = nothing changes */
  searchConsole?: GscContext;
  /** a finished competitor analysis of the same audit; omitted = nothing changes */
  competitors?: CompetitorContext | null;
  /** why a requested competitor analysis was not used (failed, skipped), for the notes */
  competitorNote?: string | null;
}

/** At most this many pages are sent to the AI stage in a site plan (the lowest-scoring), to bound cost. */
export const AI_MAX_PAGES = 3;

const pathOf = (u: string) => {
  try {
    const x = new URL(u);
    return x.pathname + x.search || '/';
  } catch {
    return u;
  }
};

const mean = (xs: (number | null)[]) => {
  const v = xs.filter((x): x is number => x !== null);
  return v.length ? Math.round((v.reduce((a, b) => a + b, 0) / v.length) * 10) / 10 : null;
};

/**
 * Builds the improvement plan from stored audit reports. Nothing is scraped or re-audited, and nothing outside the plan is
 * changed. Order: audit interpretation and the deterministic specialists first (they are the evidence-backed core), then the
 * optional AI content-gap stage, then one quality gate for everything, then optional research.
 */
export async function buildImprovementPlan(a: PlanArgs): Promise<ImprovementPlanReport> {
  const { pages } = a;
  const site = a.mode === 'site' ? siteWideRecommendations(pages, a.siteSummary) : { drafts: [] as Draft[], coveredRules: new Set<string>(), sharedImageKeys: new Set<string>() };
  const covered = site.coveredRules;

  const drafts: Draft[] = [...site.drafts];
  // how specific each query word is on this site (every page's queries are one document): the general query-term check
  const siteTerms = a.searchConsole ? siteTermStats(a.searchConsole.pages) : null;
  let competitorAttached = 0;
  for (const p of pages) {
    const gscPage = a.searchConsole ? (gscIndex(a.searchConsole).get(normUrl(p.url)) ?? null) : null;
    const per = [...interpretAudit(p, covered), ...metadataRecommendations(p), ...contentRecommendations(p), ...visualRecommendations(p), ...freshnessRecommendations(p, a.now), ...internalLinkRecommendations(p, pages), ...qualityRecommendations(p, pages, gscPage, siteTerms ?? undefined)];
    // a rule that repeats across the site is reported once, site-wide, so its per-page copies are dropped
    // search-aware items only with a Search Console snapshot, and never next to an existing meta description recommendation
    if (a.searchConsole) {
      const m = gscIndex(a.searchConsole).get(normUrl(p.url));
      if (m) {
        per.push(...searchAwareRecommendations(p, m, [...per], siteTerms ?? undefined));
        per.push(...queryGapRecommendations(p, m, [...per], siteTerms ?? undefined));
      }
    }
    // competitor-backed items, only with a finished competitor analysis; evidence for something already proposed is attached to it
    const bench = benchmarkPageFor(a.competitors, p);
    if (bench && a.competitors) {
      const c = competitorRecommendations(p, bench, per, a.competitors);
      per.push(...c.drafts);
      competitorAttached += c.attached;
    }
    const kept = per.filter((d) => !(d.evidence.sourceRuleIds.length > 0 && d.evidence.sourceRuleIds.every((id) => covered.has(id))));
    // in a site plan, say which page a page-level item belongs to (the titles of different pages would otherwise be identical)
    if (a.mode === 'site' && pages.length > 1) for (const d of kept) d.title = `${d.title} (${pathOf(p.url)})`.slice(0, 200);
    // an alt-text item that only concerns images already reported once site-wide is dropped
    const problems = site.sharedImageKeys.size ? altProblemImages(p.report) : [];
    const onlyShared = problems.length > 0 && problems.every((i) => site.sharedImageKeys.has(imageKey(i.src, p.url)));
    drafts.push(...kept.filter((d) => !(onlyShared && d.category === 'image_alt_text')));
  }

  // ---- optional AI content-gap stage
  const ai: AiRunSummary = { requested: a.options.useAi, ran: false, provider: null, model: null, synthetic: false, promptVersion: null, inputTokens: 0, outputTokens: 0, estimatedCostUsd: null, proposed: 0, accepted: 0, rejected: [], note: a.options.useAi ? null : 'The AI content-gap stage was not requested; every recommendation comes from the audit evidence.' };
  if (a.options.useAi) {
    const targets = [...pages].sort((x, y) => (x.report.overview.overallSeoScore ?? 101) - (y.report.overview.overallSeoScore ?? 101)).slice(0, a.mode === 'page' ? 1 : AI_MAX_PAGES);
    const costs: (number | null)[] = [];
    const add = (run: { drafts: Draft[]; usage: AiRunSummary }) => {
      drafts.push(...run.drafts);
      if (!run.usage.requested) {
        ai.note = [ai.note, run.usage.note].filter(Boolean).join(' ') || null;
        return;
      }
      ai.ran ||= run.usage.ran;
      ai.provider = run.usage.provider;
      ai.model = run.usage.model;
      ai.synthetic = run.usage.synthetic;
      ai.promptVersion = run.usage.promptVersion;
      ai.inputTokens += run.usage.inputTokens;
      ai.outputTokens += run.usage.outputTokens;
      costs.push(run.usage.estimatedCostUsd);
      ai.proposed += run.usage.proposed;
      ai.rejected.push(...run.usage.rejected);
      ai.note = [ai.note, run.usage.note].filter(Boolean).join(' ') || null;
    };
    for (const p of targets) {
      const existing = () => drafts.filter((d) => d.pageUrl === p.url).map((d) => d.title);
      add(await runGapsAi(p, existing(), a.userContext, a.aiProvider));
      // with a competitor analysis, a second pass compares the page with the competitor pages that were read
      const bench = benchmarkPageFor(a.competitors, p);
      if (bench && a.competitors) add(await runCompetitorGapsAi(p, bench, existing(), a.userContext, a.competitors, a.aiProvider));
    }
    ai.estimatedCostUsd = costs.length && costs.every((c): c is number => c !== null) ? Math.round(costs.reduce((x, y) => x + y, 0) * 1e6) / 1e6 : null;
    if (a.mode === 'site' && pages.length > AI_MAX_PAGES) ai.note = `${ai.note ?? ''} Only the ${AI_MAX_PAGES} lowest-scoring pages were sent to the AI stage (cost limit).`.trim();
  }

  // ---- one quality gate for all of it
  const { recommendations, rejected } = finalize(drafts, pages, 'deterministic', 0, a.searchConsole, a.competitors);
  ai.accepted = recommendations.filter((r) => r.origin === 'ai').length;
  ai.rejected.push(...rejected.filter((r) => drafts.some((d) => d.origin === 'ai' && d.title.slice(0, 120) === r.title)));

  const research = await attachResearch(recommendations, a.options.research, a.researchProvider);

  // ---- per-page diagnosis and overview
  const pagePlans: PagePlan[] = pages.map((p) => {
    const mine = recommendations.filter((r) => r.pageUrl === p.url || r.affectedUrls.includes(p.url));
    const issues = p.report.ruleResults.filter((r) => !r.synthetic && (r.status === 'failed' || r.status === 'warning') && r.severity !== 'informational').length;
    const bench = benchmarkPageFor(a.competitors, p);
    const keyword = a.userContext.targetKeyword ?? p.report.overview.inputs.targetKeyword ?? bench?.keyword ?? undefined;
    return {
      url: p.url,
      auditId: p.auditId,
      diagnosis: diagnose(p, mine.length, keyword, bench, a.competitors?.market),
      overview: { url: p.url, auditId: p.auditId, pageTitle: p.report.overview.pageTitle, seoScore: p.report.overview.overallSeoScore, aioScore: p.report.overview.aioReadinessScore, issuesDiagnosed: issues, recommendations: mine.length, byPriority: priorityCounts(mine.map((r) => r.priority)) },
      ...(bench ? { competition: competitionSummary(bench, bench.gaps.length) } : {}),
    };
  });

  const byPriority = priorityCounts(recommendations.map((r) => r.priority));
  const siteWide = recommendations.filter((r) => r.scope === 'site').length;
  const headline = recommendations.length
    ? `${recommendations.length} evidence-backed recommendation${recommendations.length === 1 ? '' : 's'}${siteWide ? ` (${siteWide} site-wide)` : ''}: ${PRIORITIES.filter((p) => byPriority[p]).map((p) => `${byPriority[p]} ${p}`).join(', ')}.`
    : 'No evidence-backed improvement was found. The audit evidence does not support inventing any.';

  const notes: string[] = [
    'Recommendations are proposals only. Nothing on any website was changed, and the original audit and scraped data were not modified.',
    'Each recommendation is tied to audit evidence, quoted page text or a named section. Priority is our own ordering, separate from Google’s severity, and the reason is given for each.',
    'Drafts of titles and descriptions are built only from text already on the page and are labelled as drafts. Confidence values are the engine’s own assessment, not statistical probabilities.',
    'Whether any change improves rankings or AI citations cannot be known in advance; none is promised.',
  ];
  if (a.mode === 'site' && covered.size) notes.push(`${covered.size} rule${covered.size === 1 ? '' : 's'} repeated across many pages and were reported once as site-wide recommendations instead of once per page.`);
  if (a.searchConsole) notes.push('Search Console numbers (impressions, clicks, position) were added to recommendations for pages listed in the snapshot. They order items inside a priority tier and move an item up at most one tier.');
  if (pages.length === 1) notes.push('Only one page was audited, so internal-link suggestions that name other pages are not possible and site-wide patterns cannot be assessed.');
  const backed = recommendations.filter((r) => r.evidence.competitors).length;
  if (a.competitors) {
    const benched = pages.filter((p) => benchmarkPageFor(a.competitors, p)).length;
    const live = a.competitors.pages.find((b) => b.serp)?.serp?.provider;
    const m = a.competitors.market;
    notes.push(
      `Competitor comparison: ${benched} of ${pages.length} page${pages.length === 1 ? '' : 's'} were compared with the pages ${live ? `ranking on Google (${m.location ?? m.country}, ${m.language}; live results via ${COMPETITOR_SOURCE_LABEL[live]})` : 'you named (automatic discovery of Google results was off)'}. ${backed} recommendation${backed === 1 ? '' : 's'} rest on it${competitorAttached ? `, and ${competitorAttached} finding${competitorAttached === 1 ? ' was' : 's were'} added as evidence to existing items` : ''}. Competitor presence is a signal, not proof of why a page ranks; competitor text was used only to name what they cover, never copied.`,
    );
  } else if (a.competitorNote) notes.push(a.competitorNote);

  return {
    schemaVersion: PLAN_SCHEMA_VERSION,
    engineVersion: ENGINE_VERSION,
    mode: a.mode,
    source: a.source,
    domain: (() => { try { return new URL(pages[0]!.url).hostname; } catch { return ''; } })(),
    userContext: a.userContext,
    overview: { pages: pages.length, averageSeoScore: mean(pages.map((p) => p.report.overview.overallSeoScore)), averageAioScore: mean(pages.map((p) => p.report.overview.aioReadinessScore)), recommendations: recommendations.length, siteWideRecommendations: siteWide, byPriority, byCategory: countBy(recommendations.map((r) => r.category)), headline },
    pages: pagePlans,
    recommendations,
    roadmap: buildRoadmap(recommendations),
    ai,
    research,
    notes,
  };
}
