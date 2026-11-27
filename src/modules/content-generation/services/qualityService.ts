import { AppError, NotFoundError } from '../../../shared/errors';
import { GeneratedContent } from '../models';
import { buildQualityReviewPrompt } from '../prompts/writing';
import { QUALITY_REVIEW_SHAPE, qualityReviewSchema } from '../schemas';
import type { ContentBodySnapshot, QualityReport } from '../types';
import { bodyText } from '../utils/keywordChecker';
import { sanitizeText } from '../utils/text';
import { mustBrief } from './briefService';
import { knownUrlSet, loadBrandVoice, oid, pageInventory } from './context';
import { generate, type UsageTracker } from './llm';
import { runQualityChecks } from './qualityChecks';

export const snapshotOf = (c: any): ContentBodySnapshot => ({
  title: c.title ?? '',
  slug: c.slug ?? '',
  seoTitle: c.seoTitle ?? '',
  metaDescription: c.metaDescription ?? '',
  introduction: c.body?.introduction ?? '',
  sections: c.body?.sections ?? [],
  conclusion: c.body?.conclusion ?? '',
  faqs: c.faqs ?? [],
  extras: c.extras ?? {},
  claimsToVerify: c.claimsToVerify ?? [],
});

/** Deterministic checks for a stored content document (no AI, no cost). Optionally adds an AI editorial review. */
export async function computeQuality(content: any, opts: { aiReview?: boolean; tracker?: UsageTracker } = {}): Promise<QualityReport> {
  const brief = await mustBrief(String(content.briefId), String(content.projectId));
  const inventory = await pageInventory(String(content.projectId));
  const voice = await loadBrandVoice(String(content.projectId), content.targeting?.brandVoiceId ?? null);
  const synthetic = !!content.synthetic;
  const report = runQualityChecks({
    content: snapshotOf(content),
    contentType: content.contentType,
    primaryKeyword: content.targeting.primaryKeyword,
    secondaryKeywords: content.targeting.secondaryKeywords ?? [],
    questions: uniqueQuestions(brief),
    briefHeadings: ((brief.brief?.requiredSections ?? []) as { heading: string }[]).map((s) => s.heading),
    briefWordRange: brief.brief?.wordCountRange ?? null,
    facts: brief.facts ?? [],
    internalLinks: content.internalLinks ?? [],
    knownUrls: knownUrlSet(inventory),
    voice,
    synthetic,
  });
  if (opts.aiReview && opts.tracker) {
    const built = buildQualityReviewPrompt({ title: content.title, contentType: content.contentType, primaryKeyword: content.targeting.primaryKeyword, intent: content.targeting.searchIntent, audience: content.targeting.targetAudience ?? null, text: `${content.title}\n\n${bodyText(snapshotOf(content))}`, voice });
    try {
      const res = await generate(opts.tracker, { task: 'quality_review', system: built.system, prompt: built.prompt, schema: qualityReviewSchema, shape: QUALITY_REVIEW_SHAPE, context: built.context, bypassCache: true });
      report.aiReview = { ...res.data, brandVoiceConsistency: res.data.brandVoiceConsistency ?? null, notes: (res.data.notes ?? []).map((n) => sanitizeText(n)), provider: res.provider, model: res.model };
      report.notes.push('The AI review is an editorial opinion. It does not change the deterministic status, and it is not an originality or plagiarism check.');
    } catch (err) {
      report.notes.push(`AI review was requested but failed: ${(err as Error).message}`);
    }
  }
  return report;
}

export const uniqueQuestions = (brief: any): string[] => [...new Set<string>([...(brief.brief?.questionsToAnswer ?? []), ...(brief.relatedQuestions ?? [])])].slice(0, 15);

export async function getQualityReport(contentId: string, projectId?: string) {
  const c: any = await GeneratedContent.findOne({ _id: contentId, ...(projectId ? { projectId: oid(projectId) } : {}) }).lean();
  if (!c) throw new NotFoundError('Content');
  if (!c.quality) throw new AppError(404, 'NO_QUALITY_REPORT', 'No quality report exists yet for this content');
  return { contentId: String(c._id), version: c.version, status: c.status, quality: c.quality as QualityReport };
}
