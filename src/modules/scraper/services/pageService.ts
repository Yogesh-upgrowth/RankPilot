import type { Types } from 'mongoose';
import { config } from '../../../config';
import { CrawledPage, type CrawledPageDoc } from '../models';
import { SCHEMA_VERSION, type ExtractedPage, type ScrapeResult } from '../types';
import { normalizeUrl } from '../utils/url';

const keyOf = (s: string | null | undefined) => (s ? s.trim().toLowerCase().replace(/\s+/g, ' ') : null);

/**
 * Upserts a crawled page keyed by (projectId, normalizedUrl). If the stored contentHash equals the new one only
 * crawledAt is refreshed, so unchanged pages cause no document rewrite and no downstream re-processing.
 */
export async function savePage(
  projectId: Types.ObjectId | string,
  depth: number,
  r: ScrapeResult,
): Promise<{ doc: CrawledPageDoc; unchanged: boolean; created: boolean }> {
  const p = r.page;
  const normalizedUrl = normalizeUrl(p.requestedUrl) ?? p.requestedUrl;
  const existing = await CrawledPage.findOne({ projectId, normalizedUrl }, { contentHash: 1 }).lean();

  if (existing && existing.contentHash === p.contentHash) {
    const doc = await CrawledPage.findByIdAndUpdate(existing._id, { crawledAt: new Date(p.fetchedAt), httpStatus: p.statusCode }, { new: true }).lean();
    return { doc: doc as CrawledPageDoc, unchanged: true, created: false };
  }

  const fields = {
    requestedUrl: p.requestedUrl,
    finalUrl: p.finalUrl,
    httpStatus: p.statusCode,
    depth,
    schemaVersion: p.schemaVersion,
    seo: p.seo,
    headings: p.headings,
    mainContent: p.content.article,
    pageContent: p.content.page,
    images: p.images,
    links: p.links,
    structuredData: p.structuredData,
    technical: { ...p.technical, structure: p.content.structure },
    coverage: p.coverage,
    provider: r.provider,
    extractionStatus: r.status,
    qualityReasons: r.qualityReasons,
    providerTrail: r.providerTrail,
    contentHash: p.contentHash,
    textHash: p.textHash,
    titleKey: keyOf(p.seo.title),
    descriptionKey: keyOf(p.seo.metaDescription),
    ...(config.extraction.storeRawHtml && r.html ? { rawHtml: r.html } : {}),
    crawledAt: new Date(p.fetchedAt),
    lastChangedAt: new Date(),
  };

  const doc = await CrawledPage.findOneAndUpdate({ projectId, normalizedUrl }, { $set: fields, $setOnInsert: { projectId, normalizedUrl } }, { upsert: true, new: true, lean: true });
  return { doc: doc as CrawledPageDoc, unchanged: false, created: !existing };
}

/** Rebuilds the normalized ExtractedPage contract from a stored document (what future agents consume). */
export function toExtractedPage(doc: CrawledPageDoc): ExtractedPage {
  const technical = doc.technical as any;
  const { structure, ...tech } = technical;
  return {
    schemaVersion: SCHEMA_VERSION,
    requestedUrl: doc.requestedUrl,
    finalUrl: doc.finalUrl,
    statusCode: doc.httpStatus,
    fetchedAt: doc.crawledAt.toISOString(),
    seo: doc.seo as any,
    headings: doc.headings as any,
    content: { article: doc.mainContent as any, page: doc.pageContent as any, structure: structure ?? { headingCount: 0, sections: [], wordsPerHeading: null } },
    images: doc.images as any,
    links: doc.links as any,
    structuredData: doc.structuredData as any,
    technical: tech,
    contentHash: doc.contentHash,
    textHash: doc.textHash,
    coverage: doc.coverage as any,
  };
}

export interface PageListFilters {
  page: number;
  limit: number;
  status?: 'good' | 'thin' | 'failed';
  minStatus?: number;
}

export async function listPages(projectId: string, f: PageListFilters) {
  const q: Record<string, unknown> = { projectId };
  if (f.status) q.extractionStatus = f.status;
  const [items, total] = await Promise.all([
    CrawledPage.find(q, {
      requestedUrl: 1, finalUrl: 1, httpStatus: 1, depth: 1, provider: 1, extractionStatus: 1, contentHash: 1, crawledAt: 1,
      'seo.title': 1, 'seo.metaDescription': 1, 'mainContent.wordCount': 1,
    })
      .sort({ crawledAt: -1, _id: 1 })
      .skip((f.page - 1) * f.limit)
      .limit(f.limit)
      .lean(),
    CrawledPage.countDocuments(q),
  ]);
  return { items, total, page: f.page, limit: f.limit, totalPages: Math.ceil(total / f.limit) };
}
