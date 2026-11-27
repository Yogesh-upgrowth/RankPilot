import { z } from 'zod';
import { CONTENT_TYPES, POINTS_OF_VIEW, SEARCH_INTENTS, TONES } from '../types';

export const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
const str = (max: number) => z.string().trim().min(1).max(max);
const optStr = (max: number) => z.string().trim().max(max).nullish();
const strList = (itemMax: number, max: number) => z.array(z.string().trim().min(1).max(itemMax)).max(max);
const contentType = z.enum(CONTENT_TYPES);
const intent = z.enum(SEARCH_INTENTS);

// ---------------------------------------------------------------- params / scoping
export const idParam = (name: string) => z.object({ [name]: objectId });
export const strategyIdParam = idParam('strategyId');
export const briefIdParam = idParam('briefId');
export const contentIdParam = idParam('contentId');
export const jobIdParam = idParam('jobId');
export const refreshIdParam = idParam('refreshId');
export const brandVoiceIdParam = idParam('brandVoiceId');
export const versionParams = z.object({ contentId: objectId, versionId: objectId });
export const sectionParams = z.object({ contentId: objectId, sectionId: z.string().trim().min(1).max(40).regex(/^[A-Za-z0-9_-]+$/, 'Invalid section id') });
/** Optional ownership scope: when supplied, the entity must belong to this project. */
export const scopeQuery = z.object({ projectId: objectId.optional() });
export const projectQuery = z.object({ projectId: objectId });
export const compareQuery = z.object({ from: objectId, to: objectId, projectId: objectId.optional() });

// ---------------------------------------------------------------- brand voice
const brandVoiceFields = {
  name: str(80),
  brandName: str(120),
  businessDescription: optStr(1500),
  targetAudience: optStr(500),
  industry: optStr(120),
  tone: z.enum(TONES),
  writingStyle: optStr(800),
  preferredVocabulary: strList(60, 40).default([]),
  wordsToAvoid: strList(60, 60).default([]),
  formattingPreferences: optStr(800),
  readingLevel: optStr(120),
  pointOfView: z.enum(POINTS_OF_VIEW).nullish(),
  ctaStyle: optStr(500),
  guidelines: optStr(4000),
  sampleContent: optStr(6000),
};
export const createBrandVoiceBody = z.object({ projectId: objectId, ...brandVoiceFields });
export const updateBrandVoiceBody = z
  .object({
    name: brandVoiceFields.name,
    brandName: brandVoiceFields.brandName,
    businessDescription: brandVoiceFields.businessDescription,
    targetAudience: brandVoiceFields.targetAudience,
    industry: brandVoiceFields.industry,
    tone: brandVoiceFields.tone,
    writingStyle: brandVoiceFields.writingStyle,
    preferredVocabulary: strList(60, 40),
    wordsToAvoid: strList(60, 60),
    formattingPreferences: brandVoiceFields.formattingPreferences,
    readingLevel: brandVoiceFields.readingLevel,
    pointOfView: brandVoiceFields.pointOfView,
    ctaStyle: brandVoiceFields.ctaStyle,
    guidelines: brandVoiceFields.guidelines,
    sampleContent: brandVoiceFields.sampleContent,
  })
  .partial()
  .refine((b) => Object.keys(b).length > 0, 'Provide at least one field to update');

// ---------------------------------------------------------------- strategy
export const createStrategyBody = z.object({
  projectId: objectId,
  researchId: objectId,
  maxTopics: z.number().int().min(1).max(50).default(10),
  contentTypes: z.array(contentType).max(10).optional(),
  targetAudience: optStr(300),
  brandVoiceId: objectId.nullish(),
});
export const patchStrategyBody = z
  .object({
    summary: z.string().trim().min(1).max(3000).optional(),
    archive: z.boolean().optional(),
    topics: z
      .array(
        z.object({
          id: str(40),
          remove: z.boolean().optional(),
          title: str(200).optional(),
          angle: str(800).optional(),
          rationale: str(1000).optional(),
          targetAudience: optStr(300),
          contentType: contentType.optional(),
          sequence: z.number().int().min(1).max(200).optional(),
        }),
      )
      .max(100)
      .optional(),
  })
  .refine((b) => b.summary !== undefined || b.archive !== undefined || (b.topics?.length ?? 0) > 0, 'Provide at least one change');

// ---------------------------------------------------------------- brief / outline
export const createBriefBody = z.object({
  projectId: objectId,
  researchId: objectId,
  strategyId: objectId.nullish(),
  topicId: str(40).nullish(),
  contentType: contentType.optional(),
  primaryKeyword: str(120).optional(),
  secondaryKeywords: strList(120, 15).optional(),
  searchIntent: intent.optional(),
  targetAudience: optStr(500),
  targetCountry: z.string().trim().length(2).optional(),
  language: z.string().trim().min(2).max(5).optional(),
  competitorUrls: strList(500, 10).optional(),
  brandVoiceId: objectId.nullish(),
  existingPageId: objectId.nullish(),
  facts: strList(500, 60).optional(),
  note: optStr(1500),
});

const briefSection = z.object({ heading: str(160), level: z.union([z.literal(2), z.literal(3)]), purpose: z.string().trim().max(400).default(''), keyPoints: strList(300, 12).default([]) });
const briefEdit = z
  .object({
    titleSuggestions: z.array(str(160)).min(1).max(8),
    slug: str(120),
    intentAnalysis: z.object({ searcherWants: str(800), problemToSolve: str(800), appropriateContentType: str(300), expectedInformation: strList(300, 15).default([]) }),
    angle: str(800),
    wordCountRange: z.object({ min: z.number().int().min(50).max(20000), max: z.number().int().min(50).max(20000) }),
    requiredSections: z.array(briefSection).min(1).max(30),
    questionsToAnswer: strList(300, 25),
    subtopics: strList(200, 25),
    examples: strList(300, 15),
    ctas: strList(250, 8),
    competitorInsights: z.object({ commonTopics: strList(200, 20).default([]), importantSubtopics: strList(200, 20).default([]), formats: strList(120, 10).default([]), missingInformation: strList(300, 15).default([]), opportunities: strList(300, 15).default([]) }),
    seo: z.object({ primaryKeywordPlacement: strList(300, 10).default([]), secondaryKeywordGuidance: strList(300, 10).default([]), metaDescriptionSuggestions: strList(200, 5).default([]), schemaSuggestions: strList(200, 8).default([]) }),
    claimsToVerify: strList(300, 20),
  })
  .partial();

export const patchBriefBody = z
  .object({
    topic: str(200).optional(),
    primaryKeyword: str(120).optional(),
    secondaryKeywords: strList(120, 15).optional(),
    searchIntent: intent.optional(),
    targetAudience: optStr(500),
    facts: strList(500, 60).optional(),
    note: optStr(1500),
    brandVoiceId: objectId.nullish(),
    brief: briefEdit.optional(),
    reopen: z.boolean().optional(),
    status: z.literal('archived').optional(),
  })
  .refine((b) => Object.keys(b).length > 0, 'Provide at least one field to update');
export const notesBody = z.object({ notes: str(2000) });

export const createOutlineBody = z.object({ sectionId: str(40).nullish(), note: optStr(1500) }).default({});
const outlineSection = z.object({ id: str(40).optional(), heading: str(160), level: z.union([z.literal(2), z.literal(3)]), keyPoints: strList(300, 15).default([]), questionsToAnswer: strList(300, 10).default([]), examples: strList(300, 8).default([]), internalLinkOpportunities: strList(300, 8).default([]), role: optStr(60) });
export const patchOutlineBody = z
  .object({ title: str(160).optional(), introductionPurpose: str(500).optional(), conclusionPurpose: str(500).optional(), ctaRecommendation: str(500).optional(), sections: z.array(outlineSection).min(1).max(30).optional() })
  .refine((b) => Object.keys(b).length > 0, 'Provide at least one field to update');

// ---------------------------------------------------------------- content
export const generateBody = z.object({
  projectId: objectId.optional(),
  briefId: objectId,
  allowUnapprovedOutline: z.boolean().default(false),
  dryRun: z.boolean().default(false),
  instruction: optStr(1000),
  force: z.boolean().default(false),
});

const section = z.object({ id: str(40).optional(), heading: str(160), level: z.union([z.literal(2), z.literal(3)]), content: z.string().trim().max(12000), role: optStr(60) });
const faq = z.object({ id: str(40).optional(), question: str(300), answer: z.string().trim().max(2000), relatedKeyword: optStr(120), evidence: optStr(400), targetSection: optStr(160) });
export const patchContentBody = z
  .object({
    title: str(160).optional(),
    slug: str(120).optional(),
    seoTitle: str(120).optional(),
    metaDescription: str(400).optional(),
    introduction: z.string().trim().max(4000).optional(),
    conclusion: z.string().trim().max(3000).optional(),
    sections: z.array(section).min(1).max(40).optional(),
    faqs: z.array(faq).max(20).optional(),
    extras: z.record(z.unknown()).optional(),
    claimsToVerify: strList(300, 30).optional(),
    changeDescription: optStr(300),
    confirmOverwriteApproved: z.boolean().optional(),
  })
  .refine((b) => Object.keys(b).filter((k) => k !== 'changeDescription' && k !== 'confirmOverwriteApproved').length > 0, 'Provide at least one field to edit');

export const regenerateBody = z.object({ instruction: optStr(1000), confirmOverwriteApproved: z.boolean().optional() }).default({});
export const regenerateSectionBody = z
  .object({
    instruction: z.enum(['rewrite', 'expand', 'shorten', 'change_tone', 'improve_clarity', 'simplify', 'add_examples', 'new_introduction']).default('rewrite'),
    tone: z.enum(TONES).optional(),
    note: optStr(1000),
    confirmOverwriteApproved: z.boolean().optional(),
  })
  .refine((b) => b.instruction !== 'change_tone' || !!b.tone, { message: 'tone is required for change_tone', path: ['tone'] });
export const qualityCheckBody = z.object({ aiReview: z.boolean().default(false) }).default({});
export const approveBody = z.object({ notes: optStr(2000), overrideQuality: z.boolean().default(false) }).default({});
export const restoreBody = z.object({ confirmOverwriteApproved: z.boolean().optional() }).default({});

// ---------------------------------------------------------------- refresh
export const refreshAnalyzeBody = z.object({
  projectId: objectId,
  researchId: objectId,
  pageIds: z.array(objectId).max(100).optional(),
  maxPages: z.number().int().min(1).max(100).default(10),
  includeProposals: z.boolean().default(true),
  brandVoiceId: objectId.nullish(),
});
