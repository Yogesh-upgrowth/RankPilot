import { Types } from 'mongoose';
import { NotFoundError } from '../../../shared/errors';
import { CrawledPage, SEOAudit, type CrawledPageDoc } from '../models';
import { scorePage } from '../scorers/engine';
import type { SeoAuditResult, SiteContext } from '../types';
import { toExtractedPage } from './pageService';

/** Crawl-wide duplicate maps built with three grouped aggregations (not per-page queries). */
export async function buildDuplicateMaps(projectId: Types.ObjectId | string) {
  const group = async (field: 'titleKey' | 'descriptionKey' | 'textHash') => {
    const rows = await CrawledPage.aggregate([
      { $match: { projectId: new Types.ObjectId(String(projectId)), [field]: { $ne: null }, httpStatus: { $lt: 400 } } },
      { $group: { _id: `$${field}`, n: { $sum: 1 } } },
      { $match: { n: { $gt: 1 } } },
    ]);
    return new Map<string, number>(rows.map((r) => [r._id as string, r.n as number]));
  };
  const [titles, descriptions, texts, total] = await Promise.all([
    group('titleKey'),
    group('descriptionKey'),
    group('textHash'),
    CrawledPage.countDocuments({ projectId }),
  ]);
  return { titles, descriptions, texts, total };
}

export function siteContextFor(doc: CrawledPageDoc, maps: Awaited<ReturnType<typeof buildDuplicateMaps>>): SiteContext {
  // Duplicate checks are meaningless for a single-page project, so they stay "not evaluated"
  if (maps.total < 2) return {};
  const wordCount = (doc.mainContent as any)?.wordCount ?? 0;
  return {
    duplicateTitleCount: doc.titleKey ? (maps.titles.get(doc.titleKey) ?? 1) - 1 : 0,
    duplicateDescriptionCount: doc.descriptionKey ? (maps.descriptions.get(doc.descriptionKey) ?? 1) - 1 : 0,
    duplicateContentCount: wordCount > 0 ? (maps.texts.get(doc.textHash) ?? 1) - 1 : 0,
    extraction: { status: (doc as any).extractionStatus ?? 'good', reasons: (doc as any).qualityReasons ?? [] },
  };
}

export async function storeAudit(doc: CrawledPageDoc, audit: SeoAuditResult) {
  return SEOAudit.findOneAndUpdate(
    { pageId: doc._id },
    {
      $set: {
        projectId: doc.projectId,
        pageId: doc._id,
        pageContentHash: doc.contentHash,
        schemaVersion: audit.schemaVersion,
        scoreType: audit.scoreType,
        totalScore: audit.totalScore,
        categoryScores: audit.categories,
        checks: audit.checks,
        issues: audit.issues,
        recommendations: audit.recommendations,
        offPage: audit.offPage,
        semanticAnalysis: audit.semanticAnalysis,
        auditedAt: new Date(audit.auditedAt),
      },
    },
    { upsert: true, new: true, lean: true },
  );
}

/** (Re)audits one page using crawl-wide duplicate context when the page belongs to a project. */
export async function auditPage(pageId: string) {
  const doc = await CrawledPage.findById(pageId).lean();
  if (!doc) throw new NotFoundError('Page');
  const maps = await buildDuplicateMaps(doc.projectId);
  const audit = scorePage(toExtractedPage(doc as CrawledPageDoc), siteContextFor(doc as CrawledPageDoc, maps));
  const stored = await storeAudit(doc as CrawledPageDoc, audit);
  return { audit, stored };
}

/** Audits every page of a project (used after a crawl completes). Duplicate maps are computed once. */
export async function auditProject(projectId: string): Promise<number> {
  const maps = await buildDuplicateMaps(projectId);
  let n = 0;
  const cursor = CrawledPage.find({ projectId }).lean().cursor();
  for await (const doc of cursor) {
    const audit = scorePage(toExtractedPage(doc as CrawledPageDoc), siteContextFor(doc as CrawledPageDoc, maps));
    await storeAudit(doc as CrawledPageDoc, audit);
    n++;
  }
  return n;
}

export async function getAudit(pageId: string) {
  const page = await CrawledPage.exists({ _id: pageId });
  if (!page) throw new NotFoundError('Page');
  const audit = await SEOAudit.findOne({ pageId }).lean();
  if (!audit) throw new NotFoundError('Audit for this page');
  return audit;
}
