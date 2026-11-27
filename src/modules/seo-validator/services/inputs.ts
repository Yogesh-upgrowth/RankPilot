import { AppError, NotFoundError } from '../../../shared/errors';
import { config } from '../../../config';
import { ContentVersion } from '../../content-generation/models';
import { mustBrief } from '../../content-generation/services/briefService';
import { loadBrandVoice, mustProject, oid, pageInventory, knownUrlSet } from '../../content-generation/services/context';
import { mustContent } from '../../content-generation/services/generationService';
import { CrawledPage, SEOAudit } from '../../scraper/models';
import { KeywordModel, PageMappingModel, SeoResearch } from '../../seo-research/models';
import { normalizeKeyword } from '../../seo-research/utils/keywordNormalizer';
import { hash } from '../../content-generation/utils/text';
import type { ValidationInput } from '../types/context';

export interface InputRequest {
  contentId: string;
  projectId?: string;
  /** Specific stored version (number or ContentVersion id). Default: the content's current version. */
  version?: number;
  versionId?: string;
  options: ValidationInput['options'];
}

export interface ResolvedVersion {
  version: number;
  versionId: string | null;
  snapshot: Record<string, any>;
  snapshotHash: string;
  isCurrent: boolean;
}

const snapshotOfDoc = (c: any) => ({ title: c.title ?? '', slug: c.slug ?? '', seoTitle: c.seoTitle ?? '', metaDescription: c.metaDescription ?? '', introduction: c.body?.introduction ?? '', sections: c.body?.sections ?? [], conclusion: c.body?.conclusion ?? '', faqs: c.faqs ?? [], extras: c.extras ?? {}, claimsToVerify: c.claimsToVerify ?? [] });

/** Finds the exact stored text of the requested version, so a report is tied to what was actually checked. */
export async function resolveVersion(content: any, req: { version?: number; versionId?: string }): Promise<ResolvedVersion> {
  const cid = oid(String(content._id));
  let row: any = null;
  if (req.versionId) {
    row = await ContentVersion.findOne({ _id: req.versionId, contentId: cid }).lean();
    if (!row) throw new NotFoundError('Content version');
  } else {
    row = await ContentVersion.findOne({ contentId: cid, version: req.version ?? content.version }).lean();
    if (!row && req.version !== undefined && req.version !== content.version) throw new NotFoundError('Content version');
  }
  if (row) return { version: row.version, versionId: String(row._id), snapshot: row.snapshot, snapshotHash: row.snapshotHash, isCurrent: row.version === content.version };
  // A document without a stored version row (should not happen after generation): validate the live text and hash it.
  const snap = snapshotOfDoc(content);
  return { version: content.version, versionId: null, snapshot: snap, snapshotHash: hash(snap), isCurrent: true };
}

/** A cheap fingerprint of the inputs outside the content text (brief, research, crawl) that can change a verdict. */
export async function contextStamp(content: any): Promise<string> {
  const [brief, research, pages] = await Promise.all([
    mustBrief(String(content.briefId), String(content.projectId)).catch(() => null),
    SeoResearch.findById(content.researchId).select('status updatedAt completedAt').lean(),
    CrawledPage.aggregate([{ $match: { projectId: oid(String(content.projectId)) } }, { $group: { _id: null, n: { $sum: 1 }, last: { $max: '$crawledAt' } } }]),
  ]);
  const b: any = brief;
  const r: any = research;
  return hash(b?.status, b?.outlineStatus, b?.updatedAt, b?.approvedAt, r?.status, r?.completedAt ?? r?.updatedAt, pages[0]?.n, pages[0]?.last, content.internalLinks?.length, hash(content.internalLinks ?? []));
}

/** Gathers everything the analyzers need from Modules 1-3. Missing pieces stay missing and are listed in `dataNotes`. */
export async function buildInput(req: InputRequest, content: any, v: ResolvedVersion): Promise<ValidationInput> {
  const projectId = String(content.projectId);
  const dataNotes: string[] = [];
  if (content.status === 'generating') throw new AppError(409, 'CONTENT_BUSY', 'Content is still being generated and cannot be validated yet');
  if (!v.snapshot?.sections && !v.snapshot?.introduction) throw new AppError(409, 'CONTENT_EMPTY', 'This content version has no body to validate');

  const project: any = await mustProject(projectId);
  const [briefDoc, voice, inventory] = await Promise.all([mustBrief(String(content.briefId), projectId).catch(() => null), loadBrandVoice(projectId, content.targeting?.brandVoiceId ?? null).catch(() => null), pageInventory(projectId)]);
  if (!briefDoc) dataNotes.push('The content brief could not be loaded, so brief-compliance checks were skipped.');
  if (inventory.length === 0) dataNotes.push('No crawled pages exist for this project (Module 1), so link and duplicate checks that need the crawl were skipped.');
  if (!voice && content.targeting?.brandVoiceId) dataNotes.push('The brand voice profile attached to the content no longer exists.');
  if (content.synthetic) dataNotes.push('The content was produced by the mock provider and is synthetic.');

  // ---- Module 2
  let research: ValidationInput['research'] = null;
  const researchDoc: any = await SeoResearch.findOne({ _id: content.researchId, projectId: oid(projectId) }).lean();
  if (!researchDoc) dataNotes.push('The research run behind this content was not found; keyword and page-mapping checks were skipped.');
  else {
    const kwDoc: any = await KeywordModel.findOne({ researchId: researchDoc._id, normalizedKeyword: normalizeKeyword(content.targeting.primaryKeyword) }).lean();
    const mappings: any[] = await PageMappingModel.find({ researchId: researchDoc._id, primaryKeyword: { $ne: null } }).select('pageId url primaryKeyword matchScore').limit(2000).lean();
    if (!kwDoc) dataNotes.push(`"${content.targeting.primaryKeyword}" is not in the research keyword set; its metrics are unavailable (not assumed).`);
    else if (kwDoc.metrics?.searchVolume == null) dataNotes.push('No search volume or difficulty is available for the primary keyword.');
    if (researchDoc.status === 'partial') dataNotes.push('The research finished partially; some data may be missing.');
    research = {
      researchId: String(researchDoc._id),
      status: researchDoc.status,
      keyword: kwDoc ? { keyword: kwDoc.keyword, searchIntent: kwDoc.searchIntent, intentConfidence: kwDoc.intentConfidence ?? 0, metrics: { searchVolume: kwDoc.metrics?.searchVolume ?? null, keywordDifficulty: kwDoc.metrics?.keywordDifficulty ?? null, cpc: kwDoc.metrics?.cpc ?? null, source: kwDoc.metrics?.source ?? null } } : null,
      mappings: mappings.map((m) => ({ pageId: String(m.pageId), url: m.url, primaryKeyword: m.primaryKeyword, matchScore: m.matchScore ?? 0 })),
    };
  }

  // ---- Module 1: the page being improved, plus first-party text used to find support for claims
  let sourcePage: ValidationInput['sourcePage'] = null;
  if (content.sourcePageId) {
    const p: any = await CrawledPage.findOne({ _id: content.sourcePageId, projectId: oid(projectId) }, { rawHtml: 0 }).lean();
    if (p) {
      const audit: any = await SEOAudit.findOne({ pageId: p._id }).lean();
      sourcePage = { id: String(p._id), url: p.finalUrl, title: p.seo?.title ?? null, metaDescription: p.seo?.metaDescription ?? null, canonical: p.seo?.canonical ?? null, schemaTypes: p.structuredData?.schemaTypes ?? [], auditScore: audit?.totalScore ?? null, auditIssues: (audit?.issues ?? []).slice(0, 12).map((i: any) => `${i.severity}: ${i.message}`), wordCount: p.mainContent?.wordCount ?? 0 };
    } else dataNotes.push('The page this content improves was not found in the crawl.');
  }
  const pageTexts: any[] = await CrawledPage.find({ projectId: oid(projectId), httpStatus: { $lt: 400 }, extractionStatus: { $ne: 'failed' } }, { 'mainContent.text': 1 }).limit(400).lean();
  let siteText = '';
  for (const p of pageTexts) {
    const t = String(p.mainContent?.text ?? '');
    if (siteText.length + t.length > config.validation.siteTextMaxChars) break;
    siteText += `${t}\n`;
  }

  const b: any = briefDoc;
  const brief: ValidationInput['brief'] = b
    ? {
        briefId: String(b._id),
        status: b.status,
        outlineStatus: b.outlineStatus ?? 'none',
        topic: b.topic,
        contentType: b.contentType,
        primaryKeyword: b.primaryKeyword,
        secondaryKeywords: b.secondaryKeywords ?? [],
        searchIntent: b.searchIntent,
        targetAudience: b.targetAudience ?? null,
        facts: b.facts ?? [],
        competitorUrls: b.competitorUrls ?? [],
        requiredSections: (b.brief?.requiredSections ?? []).map((s: any) => ({ heading: String(s.heading), level: Number(s.level ?? 2) })),
        questionsToAnswer: [...new Set<string>([...(b.brief?.questionsToAnswer ?? []), ...(b.relatedQuestions ?? [])])].slice(0, 25),
        subtopics: b.brief?.subtopics ?? [],
        expectedInformation: b.brief?.intentAnalysis?.expectedInformation ?? [],
        ctas: b.brief?.ctas ?? [],
        schemaSuggestions: b.brief?.seo?.schemaSuggestions ?? [],
        wordCountRange: b.brief?.wordCountRange ?? null,
        internalLinks: (b.internalLinks ?? []).map((l: any) => ({ destinationUrl: String(l.destinationUrl), anchorText: String(l.anchorText ?? '') })),
        outlineHeadings: (b.outline?.sections ?? []).map((s: any) => String(s.heading)),
        ctaRecommendation: b.outline?.ctaRecommendation ?? null,
      }
    : null;
  if (b && b.status !== 'approved') dataNotes.push(`The brief is "${b.status}", not approved.`);

  const s = v.snapshot;
  return {
    content: {
      contentId: String(content._id),
      projectId,
      researchId: String(content.researchId),
      briefId: String(content.briefId),
      version: v.version,
      versionId: v.versionId,
      snapshotHash: v.snapshotHash,
      status: content.status,
      contentType: content.contentType,
      purpose: content.purpose,
      synthetic: !!content.synthetic,
      title: s.title ?? '',
      slug: s.slug ?? '',
      seoTitle: s.seoTitle ?? '',
      metaDescription: s.metaDescription ?? '',
      introduction: s.introduction ?? '',
      sections: s.sections ?? [],
      conclusion: s.conclusion ?? '',
      faqs: s.faqs ?? [],
      extras: s.extras ?? {},
      claimsToVerify: s.claimsToVerify ?? [],
      // Link suggestions are not part of the versioned snapshot in Module 3; the current ones are used.
      internalLinks: content.internalLinks ?? [],
      targeting: { primaryKeyword: content.targeting.primaryKeyword, secondaryKeywords: content.targeting.secondaryKeywords ?? [], searchIntent: content.targeting.searchIntent, targetAudience: content.targeting.targetAudience ?? null, country: content.targeting.country ?? 'US', language: content.targeting.language ?? 'en' },
    },
    brief,
    voice,
    research,
    site: { domain: project.rootDomain, rootUrl: project.rootUrl ?? null, inventory, knownUrls: knownUrlSet(inventory) },
    sourcePage,
    siteText,
    options: req.options,
    dataNotes,
  };
}

export { mustContent };
