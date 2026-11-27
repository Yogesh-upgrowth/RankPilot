import mongoose from 'mongoose';
import { AppError, NotFoundError } from '../../../shared/errors';
import { CrawlProject, CrawledPage, SEOAudit } from '../../scraper/models';
import { CompetitorModel, ContentOpportunity, KeywordCluster, KeywordModel, PageMappingModel, SeoResearch } from '../../seo-research/models';
import { normalizeKeyword } from '../../seo-research/utils/keywordNormalizer';
import { BrandVoice } from '../models';
import type { KeywordFacts, PageContext, ResearchContext } from '../prompts/shared';
import type { BrandVoiceProfile, SearchIntent } from '../types';
import { normalizeUrl, sanitizeText, termCoverage, uniq } from '../utils/text';

export const oid = (s: string) => new mongoose.Types.ObjectId(s);
const QUESTION_RE = /^(who|what|why|how|when|where|which|can|could|does|do|is|are|should|will)\b/i;

export class ResearchNotReadyError extends AppError {
  constructor(status: string) {
    super(409, 'RESEARCH_NOT_READY', `Research is "${status}"; content generation needs a completed (or partial) Module 2 research run`);
  }
}

export async function mustProject(projectId: string) {
  const p: any = await CrawlProject.findById(projectId).lean();
  if (!p) throw new NotFoundError('Project');
  return p;
}

/** Research must exist AND belong to the project; a mismatch is reported as "not found" so ids cannot be probed across projects. */
export async function mustResearch(projectId: string, researchId: string, requireReady = true) {
  const r: any = await SeoResearch.findOne({ _id: researchId, projectId: oid(projectId) }).lean();
  if (!r) throw new NotFoundError('Research');
  if (requireReady && !['completed', 'partial'].includes(r.status)) throw new ResearchNotReadyError(r.status);
  return r;
}

export const toVoiceProfile = (d: any): BrandVoiceProfile => ({
  id: String(d._id),
  projectId: String(d.projectId),
  name: d.name,
  brandName: d.brandName,
  businessDescription: d.businessDescription ?? null,
  targetAudience: d.targetAudience ?? null,
  industry: d.industry ?? null,
  tone: d.tone,
  writingStyle: d.writingStyle ?? null,
  preferredVocabulary: d.preferredVocabulary ?? [],
  wordsToAvoid: d.wordsToAvoid ?? [],
  formattingPreferences: d.formattingPreferences ?? null,
  readingLevel: d.readingLevel ?? null,
  pointOfView: d.pointOfView ?? null,
  ctaStyle: d.ctaStyle ?? null,
  guidelines: d.guidelines ?? null,
  sampleContent: d.sampleContent ?? null,
});

export async function loadBrandVoice(projectId: string, id: string | null | undefined): Promise<BrandVoiceProfile | null> {
  if (!id) return null;
  const d = await BrandVoice.findOne({ _id: id, projectId: oid(projectId) }).lean();
  if (!d) throw new NotFoundError('Brand voice');
  return toVoiceProfile(d);
}

// ---------------------------------------------------------------- Module 1 pages
export interface PageRef {
  id: string;
  url: string;
  title: string | null;
  h1: string | null;
  headings: string[];
  wordCount: number;
  intentHint?: SearchIntent;
}

const usablePageFilter = (projectId: string) => ({ projectId: oid(projectId), httpStatus: { $lt: 400 }, extractionStatus: { $ne: 'failed' } });

/** Crawled, successfully extracted pages of the project: the only URLs Module 3 is allowed to link to. */
export async function pageInventory(projectId: string): Promise<PageRef[]> {
  const pages: any[] = await CrawledPage.find(usablePageFilter(projectId)).select('finalUrl seo headings mainContent').limit(5000).lean();
  return pages.map((p) => ({
    id: String(p._id),
    url: p.finalUrl,
    title: p.seo?.title ?? null,
    h1: (p.headings?.items ?? []).find((h: any) => h.level === 1)?.text ?? null,
    headings: (p.headings?.items ?? []).filter((h: any) => h.level >= 1 && h.level <= 3).map((h: any) => h.text as string),
    wordCount: p.mainContent?.wordCount ?? 0,
  }));
}

export const knownUrlSet = (inv: PageRef[]) => new Set(inv.map((p) => normalizeUrl(p.url)));

export async function loadPageContext(projectId: string, pageId: string): Promise<PageContext> {
  const p: any = await CrawledPage.findOne({ _id: pageId, projectId: oid(projectId) }).lean();
  if (!p) throw new NotFoundError('Page');
  const audit: any = await SEOAudit.findOne({ pageId: p._id }).lean();
  return pageToContext(p, audit);
}

export function pageToContext(p: any, audit: any | null): PageContext {
  return {
    pageId: String(p._id),
    url: p.finalUrl,
    title: p.seo?.title ?? null,
    metaDescription: p.seo?.metaDescription ?? null,
    headings: (p.headings?.items ?? []).filter((h: any) => h.level <= 3).slice(0, 40).map((h: any) => ({ level: h.level, text: String(h.text).slice(0, 200) })),
    textExcerpt: sanitizeText(String(p.mainContent?.text ?? p.pageContent?.text ?? '')).slice(0, 3000),
    wordCount: p.mainContent?.wordCount ?? 0,
    auditScore: audit?.totalScore ?? null,
    auditIssues: (audit?.issues ?? []).slice(0, 12).map((i: any) => `${i.severity}: ${i.message}`),
  };
}

// ---------------------------------------------------------------- Module 2 research
const toFacts = (k: any | null, keyword: string): KeywordFacts => ({
  keyword,
  intent: (k?.searchIntent ?? 'uncertain') as SearchIntent,
  inResearch: !!k,
  metrics: k ? { searchVolume: k.metrics?.searchVolume ?? null, keywordDifficulty: k.metrics?.keywordDifficulty ?? null, cpc: k.metrics?.cpc ?? null, source: k.metrics?.source ?? null } : null,
});

export interface BuiltResearchContext {
  context: ResearchContext;
  primaryDoc: any | null;
  clusterId: string | null;
  secondaryKeywords: string[];
}

/**
 * Gathers what Module 2 actually has for a keyword. Anything missing stays missing (null metrics, empty lists) and is
 * called out in `dataNotes` instead of being filled in.
 */
export async function buildResearchContext(opts: {
  research: any;
  primaryKeyword: string;
  secondaryKeywords?: string[];
  searchIntent?: SearchIntent | null;
  competitorUrls?: string[];
  maxSecondary?: number;
}): Promise<BuiltResearchContext> {
  const { research } = opts;
  const rid = research._id;
  const primaryDoc: any = await KeywordModel.findOne({ researchId: rid, normalizedKeyword: normalizeKeyword(opts.primaryKeyword) }).lean();
  const dataNotes: string[] = [];
  if (!primaryDoc) dataNotes.push(`"${opts.primaryKeyword}" is not in the research keyword set, so its metrics, intent confidence and cluster are unavailable.`);
  else if (primaryDoc.metrics?.searchVolume == null) dataNotes.push('No search volume or difficulty is available for the primary keyword (metrics provider returned nothing).');
  if (research.status === 'partial') dataNotes.push(`Research finished partially (failed steps: ${(research.failedSteps ?? []).map((s: any) => s.step).join(', ') || 'unknown'}); some data may be missing.`);
  if (research.providers && Object.values(research.providers).some((v) => v === 'mock')) dataNotes.push('Part of the research data came from the mock provider and is synthetic.');

  const clusterId = primaryDoc?.clusterId ? String(primaryDoc.clusterId) : null;
  let cluster: ResearchContext['cluster'] = null;
  let clusterKeywords: any[] = [];
  if (primaryDoc?.clusterId) {
    const [c, ks]: [any, any[]] = await Promise.all([KeywordCluster.findById(primaryDoc.clusterId).lean(), KeywordModel.find({ researchId: rid, clusterId: primaryDoc.clusterId }).sort({ rank: -1 }).limit(25).lean()]);
    clusterKeywords = ks;
    if (c) cluster = { name: c.name, keywords: ks.map((k) => k.keyword) };
  }

  const isQuestion = (k: any) => QUESTION_RE.test(k.keyword);
  let secondary = opts.secondaryKeywords?.length ? opts.secondaryKeywords : clusterKeywords.filter((k) => k.normalizedKeyword !== normalizeKeyword(opts.primaryKeyword) && !isQuestion(k)).slice(0, opts.maxSecondary ?? 5).map((k) => k.keyword as string);
  secondary = uniq(secondary.map((s) => s.trim()).filter(Boolean)).slice(0, 15);
  const secondaryDocs: any[] = secondary.length ? await KeywordModel.find({ researchId: rid, normalizedKeyword: { $in: secondary.map(normalizeKeyword) } }).lean() : [];
  const secFacts = secondary.map((s) => toFacts(secondaryDocs.find((d) => d.normalizedKeyword === normalizeKeyword(s)) ?? null, s));

  // Questions: question-style keywords from the same cluster / topic, plus people-also-ask evidence recorded on opportunities.
  const questionDocs: any[] = await KeywordModel.find({ researchId: rid, keyword: { $regex: QUESTION_RE } }).sort({ rank: -1 }).limit(300).lean();
  const related = questionDocs.filter((k) => (primaryDoc?.clusterId && String(k.clusterId) === String(primaryDoc.clusterId)) || termCoverage(k.keyword, opts.primaryKeyword) >= 0.6).map((k) => k.keyword as string);
  const opps: any[] = primaryDoc ? await ContentOpportunity.find({ researchId: rid, keywordId: primaryDoc._id }).sort({ rank: -1 }).limit(8).lean() : [];
  const paa = opps.flatMap((o) => (o.evidence ?? []).filter((e: any) => e.kind === 'people_also_ask').map((e: any) => String(e.detail)));
  const relatedQuestions = uniq([...paa, ...related]).slice(0, 10);

  const gaps = opps.map((o) => ({ type: o.type as string, reason: String(o.reason), evidence: (o.evidence ?? []).slice(0, 3).map((e: any) => String(e.detail)) })).slice(0, 5);

  // Competitors: only what Module 2 stored. User-supplied competitor URLs that are not in the research are reported, not fetched.
  const compDocs: any[] = await CompetitorModel.find({ researchId: rid }).lean();
  const wanted = (opts.competitorUrls ?? []).map((u) => u.toLowerCase());
  const host = (u: string) => {
    try {
      return new URL(u).hostname.replace(/^www\./, '');
    } catch {
      return u.replace(/^www\./, '');
    }
  };
  const matchesWanted = (url: string) => wanted.length === 0 || wanted.some((w) => url.toLowerCase().includes(w) || host(w) === host(url));
  const normPrimary = normalizeKeyword(opts.primaryKeyword);
  const competitors = compDocs
    .map((c) => {
      const pages = (c.rankingPages ?? [])
        .filter((p: any) => matchesWanted(p.url ?? ''))
        .filter((p: any) => normalizeKeyword(p.keyword ?? '') === normPrimary || termCoverage(String(p.keyword ?? ''), opts.primaryKeyword) >= 0.6)
        .slice(0, 5)
        .map((p: any) => ({ url: String(p.url), title: p.title ? String(p.title) : null, headings: (p.headings ?? []).slice(0, 12).map(String) }));
      return { domain: String(c.domain), pages, topics: (c.contentTopics ?? []).slice(0, 15).map((t: any) => String(t.term)), formats: (c.contentFormats ?? {}) as Record<string, number> };
    })
    .filter((c) => c.pages.length > 0 || (wanted.length === 0 && c.topics.length > 0));
  if (wanted.length) {
    const found = new Set(compDocs.flatMap((c) => (c.rankingPages ?? []).map((p: any) => String(p.url).toLowerCase())));
    const missing = wanted.filter((w) => ![...found].some((f) => f.includes(w) || host(f) === host(w)));
    if (missing.length) dataNotes.push(`Competitor URL(s) not present in the research data and therefore not analysed: ${missing.join(', ')}.`);
  }
  const hasCompetitorData = competitors.length > 0;
  if (!hasCompetitorData) dataNotes.push('No competitor or SERP data was found in the research for this keyword.');

  return {
    primaryDoc,
    clusterId,
    secondaryKeywords: secondary,
    context: {
      domain: research.targetDomain,
      target: research.target,
      businessDescription: research.businessDescription ?? null,
      industry: research.industry ?? null,
      primary: toFacts(primaryDoc, opts.primaryKeyword),
      secondary: secFacts,
      cluster,
      relatedQuestions,
      gaps,
      competitors,
      hasCompetitorData,
      dataNotes,
    },
  };
}

/** Page-to-keyword mapping rows for a research run (Module 2), keyed by page id. */
export async function mappingsByPage(researchId: any): Promise<Map<string, any>> {
  const rows: any[] = await PageMappingModel.find({ researchId }).lean();
  return new Map(rows.map((r) => [String(r.pageId), r]));
}
