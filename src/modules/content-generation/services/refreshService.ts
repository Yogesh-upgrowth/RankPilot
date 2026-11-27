import { config } from '../../../config';
import { NotFoundError, ValidationError } from '../../../shared/errors';
import { CrawledPage, SEOAudit } from '../../scraper/models';
import { ContentOpportunity, KeywordModel } from '../../seo-research/models';
import { normalizeKeyword } from '../../seo-research/utils/keywordNormalizer';
import { ContentRefresh } from '../models';
import { buildRefreshPrompt } from '../prompts/writing';
import { getProvider } from '../providers/factory';
import { REFRESH_SHAPE, refreshProposalSchema } from '../schemas';
import type { InternalLinkSuggestion, PriorityTier, SearchIntent } from '../types';
import { deepSanitize, normalizeUrl, round, sanitizeText } from '../utils/text';
import { loadBrandVoice, mappingsByPage, mustProject, mustResearch, oid, pageInventory, pageToContext } from './context';
import { suggestInternalLinks } from './internalLinking';
import { createJob, dispatchJob, type JobCtx } from './jobs';
import { generate } from './llm';

type Sev = 'high' | 'medium' | 'low';
interface Problem {
  id: string;
  severity: Sev;
  message: string;
  evidence: string[];
  /** true when the finding needs a human to confirm it (e.g. a year in the title). */
  needsVerification?: boolean;
}
const SEV_POINTS: Record<Sev, number> = { high: 3, medium: 2, low: 1 };

export const serRefresh = (r: any) => ({
  refreshId: String(r._id),
  projectId: String(r.projectId),
  researchId: String(r.researchId),
  status: r.status,
  summary: r.summary,
  pages: r.pages,
  limitations: r.limitations,
  generatedBy: { provider: r.provider, model: r.model, synthetic: !!r.synthetic },
  usage: r.usage,
  error: r.error,
  createdAt: r.createdAt,
  generatedAt: r.generatedAt,
});

export async function createRefresh(body: { projectId: string; researchId: string; pageIds?: string[]; maxPages?: number; includeProposals?: boolean; brandVoiceId?: string | null }, actor = 'api') {
  await mustProject(body.projectId);
  await mustResearch(body.projectId, body.researchId);
  await loadBrandVoice(body.projectId, body.brandVoiceId);
  if (body.pageIds?.length) {
    const found = await CrawledPage.countDocuments({ _id: { $in: body.pageIds.map(oid) }, projectId: oid(body.projectId) });
    if (found !== new Set(body.pageIds).size) throw new NotFoundError('One or more pages');
  }
  const maxPages = Math.min(body.maxPages ?? 10, config.content.maxRefreshPages);
  const params = { pageIds: body.pageIds ?? [], maxPages, includeProposals: body.includeProposals ?? true };
  const provider = getProvider();
  const doc = await ContentRefresh.create({ projectId: oid(body.projectId), researchId: oid(body.researchId), params, brandVoiceId: body.brandVoiceId ? oid(body.brandVoiceId) : null, status: 'generating' });
  const { job, deduplicated } = await createJob({ projectId: body.projectId, researchId: body.researchId, type: 'refresh', refs: { refreshId: String(doc._id) }, actor, keyParts: [body.researchId, JSON.stringify(params), body.brandVoiceId ?? null], provider: { name: provider.name, model: provider.model, synthetic: provider.synthetic } }).catch(async (err) => {
    await ContentRefresh.deleteOne({ _id: doc._id });
    throw err;
  });
  if (deduplicated) {
    await ContentRefresh.deleteOne({ _id: doc._id });
    return { refresh: serRefresh((await ContentRefresh.findById(job.refs.refreshId).lean()) as any), job, deduplicated: true };
  }
  await dispatchJob(String(job._id));
  return { refresh: serRefresh(doc.toObject()), job, deduplicated: false };
}

export async function getRefresh(refreshId: string, projectId?: string) {
  const r: any = await ContentRefresh.findOne({ _id: refreshId, ...(projectId ? { projectId: oid(projectId) } : {}) }).lean();
  if (!r) throw new NotFoundError('Refresh analysis');
  return serRefresh(r);
}

/** Deterministic findings for one page, each with the evidence it rests on. */
export function analysePage(p: { page: any; mapping: any | null; audit: any | null; opps: any[]; currentYear: number }): Problem[] {
  const { page, mapping, audit, opps, currentYear } = p;
  const out: Problem[] = [];
  const title: string = page.seo?.title ?? '';
  const items: { level: number; text: string }[] = page.headings?.items ?? [];
  const h1s = items.filter((h) => h.level === 1);
  const words: number = page.mainContent?.wordCount ?? 0;

  if (!title) out.push({ id: 'title-missing', severity: 'high', message: 'The page has no title tag', evidence: ['Module 1 extracted no <title>'] });
  else if (title.length < 25 || title.length > 70) out.push({ id: 'title-length', severity: 'low', message: `Title is ${title.length} characters (about 30-65 usually displays fully)`, evidence: [`Title: "${title}"`] });
  if (mapping?.primaryKeyword && mapping.titleRelevance !== undefined && mapping.titleRelevance < 0.5) out.push({ id: 'title-keyword', severity: 'medium', message: `The title covers little of the target keyword "${mapping.primaryKeyword}"`, evidence: [`Module 2 title relevance ${round(mapping.titleRelevance, 2)}`] });
  if (!page.seo?.metaDescription) out.push({ id: 'meta-missing', severity: 'medium', message: 'The page has no meta description', evidence: ['Module 1 extracted no meta description'] });
  if (h1s.length === 0) out.push({ id: 'h1-missing', severity: 'high', message: 'The page has no H1', evidence: ['Module 1 found no H1 heading'] });
  if (h1s.length > 1) out.push({ id: 'h1-multiple', severity: 'low', message: `The page has ${h1s.length} H1 headings`, evidence: h1s.map((h) => `H1: "${h.text}"`) });
  const h2s = items.filter((h) => h.level === 2).length;
  if (words >= 600 && h2s < 2) out.push({ id: 'weak-structure', severity: 'medium', message: `${words} words but only ${h2s} H2 heading(s): the content is hard to scan`, evidence: [`Headings found: ${items.length}`] });
  if (mapping && mapping.headingRelevance !== undefined && mapping.headingRelevance < 0.4 && mapping.primaryKeyword) out.push({ id: 'headings-keyword', severity: 'low', message: `Headings cover little of "${mapping.primaryKeyword}"`, evidence: [`Module 2 heading relevance ${round(mapping.headingRelevance, 2)}`] });
  if (page.extractionStatus === 'thin' || (words > 0 && words < 300)) out.push({ id: 'thin-content', severity: 'medium', message: `The page has only ${words} words of extracted main content`, evidence: [`extractionStatus: ${page.extractionStatus}`, `words: ${words}`] });
  if (mapping?.missingSubtopics?.length) out.push({ id: 'missing-subtopics', severity: 'medium', message: `Comparable results cover topics this page does not: ${mapping.missingSubtopics.slice(0, 5).join(', ')}`, evidence: mapping.missingSubtopics.slice(0, 5).map((t: string) => `Missing subtopic: ${t}`) });
  const questions = opps.filter((o) => o.type === 'missing_question').flatMap((o) => (o.evidence ?? []).filter((e: any) => e.kind === 'people_also_ask').map((e: any) => String(e.detail)));
  if (questions.length) out.push({ id: 'missing-questions', severity: 'medium', message: `${questions.length} related question(s) are not answered on the page`, evidence: questions.slice(0, 5) });
  const cannibal = opps.find((o) => o.type === 'cannibalization');
  if (cannibal) out.push({ id: 'cannibalization', severity: 'medium', message: 'Another page competes for the same keyword (possible topic/intent overlap)', evidence: [String(cannibal.reason)] });
  if (mapping && mapping.matchScore < 0.35) out.push({ id: 'weak-keyword-match', severity: 'medium', message: 'The page is only a weak match for its closest researched keyword (possible search-intent mismatch)', evidence: [`Module 2 match score ${round(mapping.matchScore, 2)}`] });
  // Age alone proves nothing. A year in the headline is only a prompt for a human to check that the information is current.
  const years = [...`${title} ${h1s.map((h) => h.text).join(' ')}`.matchAll(/\b(19\d{2}|20\d{2})\b/g)].map((m) => Number(m[1])).filter((y) => y < currentYear);
  if (years.length) out.push({ id: 'dated-title', severity: 'low', message: `The title/H1 mentions ${[...new Set(years)].join(', ')}; check whether the content is still current (this is not evidence it is outdated)`, evidence: [`Year in headline: ${[...new Set(years)].join(', ')}`], needsVerification: true });
  for (const i of (audit?.issues ?? []).filter((x: any) => ['critical', 'high'].includes(x.severity)).slice(0, 4)) out.push({ id: `audit-${i.checkId}`, severity: 'medium', message: `On-page audit: ${i.message}`, evidence: [String(i.evidence ?? `audit check ${i.checkId}`)] });
  return out;
}

const tierOf = (points: number): PriorityTier => (points >= 7 ? 'high' : points >= 3 ? 'medium' : 'low');

export async function runRefreshJob(ctx: JobCtx) {
  const { job, tracker } = ctx;
  const refreshId = String(job.refs.refreshId);
  const refresh: any = await ContentRefresh.findById(refreshId).lean();
  if (!refresh) throw new NotFoundError('Refresh analysis');
  const projectId = String(refresh.projectId);
  const research = await mustResearch(projectId, String(refresh.researchId));
  const params = refresh.params as { pageIds: string[]; maxPages: number; includeProposals: boolean };
  const limitations: string[] = ['Recommendations are suggestions for human review; nothing is applied to any live page.', 'Pages are never labelled outdated from age alone; only explicit evidence (such as a year in the headline) raises a verification prompt.'];
  const voice = await loadBrandVoice(projectId, refresh.brandVoiceId ? String(refresh.brandVoiceId) : null);

  await ctx.step('load_pages', 'running');
  const mappings = await mappingsByPage(research._id);
  const filter: Record<string, unknown> = { projectId: oid(projectId), httpStatus: { $lt: 400 }, extractionStatus: { $ne: 'failed' } };
  if (params.pageIds.length) filter._id = { $in: params.pageIds.map(oid) };
  let pages: any[] = await CrawledPage.find(filter).limit(500).lean();
  if (!params.pageIds.length) {
    // Without an explicit selection, start with the pages Module 2 found weakest.
    pages.sort((a, b) => (mappings.get(String(a._id))?.matchScore ?? 0.5) - (mappings.get(String(b._id))?.matchScore ?? 0.5));
  }
  pages = pages.slice(0, params.maxPages);
  if (pages.length === 0) throw new ValidationError('There are no crawled pages to analyse in this project');
  const [audits, opps, inventory]: [any[], any[], any[]] = await Promise.all([SEOAudit.find({ pageId: { $in: pages.map((p) => p._id) } }).lean(), ContentOpportunity.find({ researchId: research._id, existingPageIds: { $in: pages.map((p) => p._id) } }).lean(), pageInventory(projectId)]);
  await ctx.step('load_pages', 'completed', `${pages.length} page(s)`);
  if (audits.length < pages.length) limitations.push(`${pages.length - audits.length} page(s) have no Module 1 audit; on-page audit findings are missing for them.`);
  await ctx.progress(20);
  await ctx.checkCancel();

  await ctx.step('analyse', 'running');
  const year = new Date().getFullYear();
  const plan = await Promise.all(
    pages.map(async (page) => {
      const id = String(page._id);
      const mapping = mappings.get(id) ?? null;
      const audit = audits.find((a) => String(a.pageId) === id) ?? null;
      const pageOpps = opps.filter((o) => (o.existingPageIds ?? []).some((x: any) => String(x) === id));
      const problems = analysePage({ page, mapping, audit, opps: pageOpps, currentYear: year });
      const kwDoc: any = mapping?.primaryKeyword ? await KeywordModel.findOne({ researchId: research._id, normalizedKeyword: normalizeKeyword(mapping.primaryKeyword) }).select('opportunity searchIntent').lean() : null;
      const oppScore: number | null = kwDoc?.opportunity?.score ?? null;
      const points = problems.reduce((a, p) => a + SEV_POINTS[p.severity], 0) + (oppScore !== null && oppScore >= 65 ? 2 : 0);
      const already = new Set<string>((page.links?.items ?? []).filter((l: any) => l.isInternal).map((l: any) => normalizeUrl(String(l.href))));
      already.add(normalizeUrl(page.finalUrl));
      const links: InternalLinkSuggestion[] = suggestInternalLinks({ inventory, keywords: [mapping?.primaryKeyword ?? page.seo?.title ?? '', ...(mapping?.secondaryKeywords ?? []).slice(0, 2)], source: { id, url: page.finalUrl }, excludeUrls: already, mappings, limit: 3 });
      return {
        pageId: id,
        url: page.finalUrl,
        currentSummary: { title: page.seo?.title ?? null, metaDescription: page.seo?.metaDescription ?? null, wordCount: page.mainContent?.wordCount ?? 0, h1: (page.headings?.items ?? []).find((h: any) => h.level === 1)?.text ?? null, headingCount: (page.headings?.items ?? []).length, auditScore: audit?.totalScore ?? null, crawledAt: page.crawledAt },
        keywords: { primary: mapping?.primaryKeyword ?? null, secondary: mapping?.secondaryKeywords ?? [], intent: (mapping?.searchIntent ?? kwDoc?.searchIntent ?? 'uncertain') as SearchIntent, matchScore: mapping?.matchScore ?? null, opportunityScore: oppScore },
        problems,
        priority: { tier: tierOf(points), points, reason: `${problems.length} finding(s) weighted by severity${oppScore !== null ? `, Module 2 opportunity score ${oppScore}` : ''}` },
        suggested: { title: null as string | null, metaDescription: null as string | null, headingChanges: [] as unknown[], newSections: [] as unknown[], faqs: [] as unknown[], internalLinks: links, notes: [] as string[] },
        _questions: problems.find((x) => x.id === 'missing-questions')?.evidence ?? [],
        _subtopics: mapping?.missingSubtopics ?? [],
        _ctx: pageToContext(page, audit),
      };
    }),
  );
  await ctx.step('analyse', 'completed', `${plan.reduce((a, p) => a + p.problems.length, 0)} finding(s)`);
  await ctx.progress(50);
  await ctx.checkCancel();

  if (params.includeProposals) {
    await ctx.step('proposals', 'running');
    let failed = 0;
    const needy = plan.filter((p) => p.problems.length > 0);
    for (let i = 0; i < needy.length; i += 5) {
      const batch = needy.slice(i, i + 5);
      try {
        const built = buildRefreshPrompt({ site: { domain: research.targetDomain, businessDescription: research.businessDescription ?? null }, pages: batch.map((p) => ({ page: p._ctx, primaryKeyword: p.keywords.primary, intent: p.keywords.intent, problems: p.problems.map((x) => x.message), missingSubtopics: p._subtopics, missingQuestions: p._questions })), voice });
        const res = await generate(tracker, { task: 'refresh', system: built.system, prompt: built.prompt, schema: refreshProposalSchema, shape: REFRESH_SHAPE, context: built.context, cacheable: true });
        for (const pr of deepSanitize(res.data).pages) {
          const target = batch.find((b) => b.pageId === pr.pageId);
          if (!target) continue; // ignore ids the model made up
          target.suggested = { ...target.suggested, title: pr.suggestedTitle ?? null, metaDescription: pr.suggestedMetaDescription ?? null, headingChanges: pr.suggestedHeadingChanges ?? [], newSections: pr.suggestedNewSections ?? [], faqs: pr.faqs ?? [], notes: pr.notes ?? [] };
        }
      } catch (err) {
        failed += batch.length;
        limitations.push(`AI proposals failed for ${batch.length} page(s): ${(err as Error).message}`);
      }
      await ctx.checkCancel();
    }
    await ctx.step('proposals', failed ? 'failed' : 'completed', failed ? `${failed} page(s) without AI proposals` : `${needy.length} page(s)`, failed ? 'some proposal batches failed' : null);
    if (failed) await ctx.markPartial();
  } else {
    await ctx.step('proposals', 'skipped', 'includeProposals=false');
  }

  const rank = { high: 3, medium: 2, low: 1 } as const;
  const final = plan.map(({ _questions, _subtopics, _ctx, ...rest }) => rest).sort((a, b) => rank[b.priority.tier] - rank[a.priority.tier] || b.priority.points - a.priority.points || a.url.localeCompare(b.url));
  if (getProvider().synthetic) limitations.push('AI suggestions were produced by the mock provider (synthetic).');
  const counts = { high: 0, medium: 0, low: 0 };
  for (const p of final) counts[p.priority.tier] += 1;
  await ContentRefresh.updateOne(
    { _id: refreshId },
    { $set: { status: 'completed', pages: final, summary: { pagesAnalysed: final.length, pagesWithFindings: final.filter((p) => p.problems.length > 0).length, byPriority: counts, totalFindings: final.reduce((a, p) => a + p.problems.length, 0) }, limitations, provider: tracker.provider, model: tracker.model, synthetic: tracker.synthetic || getProvider().synthetic, usage: tracker.usage, generatedAt: new Date(), updatedAt: new Date(), error: null } },
  );
  await ctx.progress(100);
}

export const failRefresh = (id: string, message: string, usage?: unknown) => ContentRefresh.updateOne({ _id: id }, { $set: { status: 'failed', error: sanitizeText(message), updatedAt: new Date(), ...(usage ? { usage } : {}) } });
