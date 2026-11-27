import { z } from 'zod';
import { CONTENT_TYPES, POINTS_OF_VIEW, SEARCH_INTENTS, TONES } from '../types';

/** Strings the model returns are trimmed and bounded so one bad response cannot bloat a document. */
const text = (max = 4000) => z.string().trim().max(max);
const shortText = text(300);
const list = (item: z.ZodTypeAny = shortText, max = 30) => z.array(item).max(max).default([]);
const level = z.union([z.literal(2), z.literal(3)]);
// Models sometimes emit levels as strings or h-levels; normalise leniently, then validate strictly.
const looseLevel = z.preprocess((v) => (typeof v === 'string' ? Number.parseInt(v.replace(/\D/g, ''), 10) : v), level);

export const contentTypeSchema = z.enum(CONTENT_TYPES);
export const searchIntentSchema = z.enum(SEARCH_INTENTS);
export const toneSchema = z.enum(TONES);
export const pointOfViewSchema = z.enum(POINTS_OF_VIEW);

// ---------------------------------------------------------------- strategy narrative
export const strategyNarrativeSchema = z.object({
  summary: text(2500),
  topics: z
    .array(z.object({ topicId: shortText, title: text(160), angle: text(600), targetAudience: text(200).nullish(), rationale: text(800) }))
    .max(60),
});
export type StrategyNarrative = z.infer<typeof strategyNarrativeSchema>;
export const STRATEGY_SHAPE = `{"summary": string, "topics": [{"topicId": string (copy from input), "title": string, "angle": string, "targetAudience": string|null, "rationale": string}]}`;

// ---------------------------------------------------------------- brief
export const briefSectionSchema = z.object({ heading: text(160), level: looseLevel, purpose: text(400).default(''), keyPoints: list(text(300), 12) });

export const briefBodySchema = z.object({
  titleSuggestions: z.array(text(160)).min(1).max(8),
  slug: text(120),
  intentAnalysis: z.object({
    searcherWants: text(800),
    problemToSolve: text(800),
    appropriateContentType: text(300),
    expectedInformation: list(text(300), 15),
  }),
  angle: text(800),
  wordCountRange: z.object({ min: z.number().int().min(50).max(20000), max: z.number().int().min(50).max(20000) }).refine((w) => w.max >= w.min, 'max must be >= min'),
  requiredSections: z.array(briefSectionSchema).min(1).max(30),
  questionsToAnswer: list(text(300), 25),
  subtopics: list(text(200), 25),
  examples: list(text(300), 15),
  ctas: list(text(250), 8),
  competitorInsights: z.object({
    commonTopics: list(text(200), 20),
    importantSubtopics: list(text(200), 20),
    formats: list(text(120), 10),
    missingInformation: list(text(300), 15),
    opportunities: list(text(300), 15),
  }),
  seo: z.object({
    primaryKeywordPlacement: list(text(300), 10),
    secondaryKeywordGuidance: list(text(300), 10),
    metaDescriptionSuggestions: list(text(200), 5),
    schemaSuggestions: list(text(200), 8),
  }),
  claimsToVerify: list(text(300), 20),
});
export type BriefBody = z.infer<typeof briefBodySchema>;
export const BRIEF_SHAPE = `{"titleSuggestions": string[1-5], "slug": string (lowercase-hyphenated), "intentAnalysis": {"searcherWants": string, "problemToSolve": string, "appropriateContentType": string, "expectedInformation": string[]}, "angle": string, "wordCountRange": {"min": int, "max": int}, "requiredSections": [{"heading": string, "level": 2|3, "purpose": string, "keyPoints": string[]}], "questionsToAnswer": string[], "subtopics": string[], "examples": string[], "ctas": string[], "competitorInsights": {"commonTopics": string[], "importantSubtopics": string[], "formats": string[], "missingInformation": string[], "opportunities": string[]}, "seo": {"primaryKeywordPlacement": string[], "secondaryKeywordGuidance": string[], "metaDescriptionSuggestions": string[], "schemaSuggestions": string[]}, "claimsToVerify": string[]}`;

// ---------------------------------------------------------------- outline
export const outlineSectionSchema = z.object({
  heading: text(160),
  level: looseLevel,
  keyPoints: list(text(300), 15),
  questionsToAnswer: list(text(300), 10),
  examples: list(text(300), 8),
  internalLinkOpportunities: list(text(300), 8),
  role: text(60).nullish(),
});
export const outlineSchema = z.object({
  title: text(160),
  introductionPurpose: text(500),
  sections: z.array(outlineSectionSchema).min(1).max(30),
  conclusionPurpose: text(500),
  ctaRecommendation: text(500),
});
export type OutlineDraft = z.infer<typeof outlineSchema>;
export const OUTLINE_SHAPE = `{"title": string, "introductionPurpose": string, "sections": [{"heading": string, "level": 2|3, "keyPoints": string[], "questionsToAnswer": string[], "examples": string[], "internalLinkOpportunities": string[], "role": string|null}], "conclusionPurpose": string, "ctaRecommendation": string}`;
export const OUTLINE_SECTION_SHAPE = `{"heading": string, "level": 2|3, "keyPoints": string[], "questionsToAnswer": string[], "examples": string[], "internalLinkOpportunities": string[], "role": string|null}`;

// ---------------------------------------------------------------- generated content (all template families)
export const generatedSectionSchema = z.object({ heading: text(160), level: looseLevel, content: text(12000), role: text(60).nullish() });
export const generatedFaqSchema = z.object({
  question: text(300),
  answer: text(2000),
  relatedKeyword: text(120).nullish(),
  evidence: text(400).nullish(),
  targetSection: text(160).nullish(),
});
export const generatedContentSchema = z.object({
  title: text(160),
  seoTitle: text(120),
  metaDescription: text(400),
  slug: text(120),
  introduction: text(4000),
  sections: z.array(generatedSectionSchema).min(1).max(40),
  conclusion: text(3000),
  faqs: z.array(generatedFaqSchema).max(20).default([]),
  extras: z.record(z.unknown()).default({}),
  claimsToVerify: list(text(300), 30),
});
export type GeneratedContentDraft = z.infer<typeof generatedContentSchema>;
export const CONTENT_SHAPE = `{"title": string (the H1), "seoTitle": string, "metaDescription": string, "slug": string, "introduction": string, "sections": [{"heading": string, "level": 2|3, "content": string (markdown paragraphs, lists, tables allowed; no HTML), "role": string|null}], "conclusion": string, "faqs": [{"question": string, "answer": string, "relatedKeyword": string|null, "evidence": string|null, "targetSection": string|null}], "extras": object (template-specific, see instructions), "claimsToVerify": string[]}`;

// ---------------------------------------------------------------- targeted edits
export const sectionRewriteSchema = z.object({ content: text(12000), heading: text(160).nullish() });
export const SECTION_REWRITE_SHAPE = `{"content": string (markdown, no HTML), "heading": string|null}`;
export const metadataSchema = z.object({ seoTitle: text(120), metaDescription: text(400), slug: text(120).nullish() });
export const METADATA_SHAPE = `{"seoTitle": string, "metaDescription": string, "slug": string|null}`;
export const faqAnswerSchema = z.object({ answer: text(2000), evidence: text(400).nullish() });
export const FAQ_ANSWER_SHAPE = `{"answer": string, "evidence": string|null}`;

export const qualityReviewSchema = z.object({
  relevance: z.number().min(0).max(100),
  clarity: z.number().min(0).max(100),
  completeness: z.number().min(0).max(100),
  readability: z.number().min(0).max(100),
  usefulness: z.number().min(0).max(100),
  brandVoiceConsistency: z.number().min(0).max(100).nullish(),
  notes: list(text(400), 15),
});
export const QUALITY_REVIEW_SHAPE = `{"relevance": 0-100, "clarity": 0-100, "completeness": 0-100, "readability": 0-100, "usefulness": 0-100, "brandVoiceConsistency": 0-100|null, "notes": string[]}`;

// ---------------------------------------------------------------- refresh
export const refreshProposalSchema = z.object({
  pages: z
    .array(
      z.object({
        pageId: shortText,
        suggestedTitle: text(160).nullish(),
        suggestedMetaDescription: text(400).nullish(),
        suggestedHeadingChanges: z.array(z.object({ current: text(200), suggested: text(200), reason: text(300) })).max(15).default([]),
        suggestedNewSections: z.array(z.object({ heading: text(160), level: looseLevel, summary: text(500), keyPoints: list(text(300), 8) })).max(10).default([]),
        faqs: z.array(z.object({ question: text(300), answer: text(1200), evidence: text(300).nullish() })).max(8).default([]),
        notes: list(text(300), 8),
      }),
    )
    .max(60),
});
export type RefreshProposal = z.infer<typeof refreshProposalSchema>;
export const REFRESH_SHAPE = `{"pages": [{"pageId": string (copy from input), "suggestedTitle": string|null, "suggestedMetaDescription": string|null, "suggestedHeadingChanges": [{"current": string, "suggested": string, "reason": string}], "suggestedNewSections": [{"heading": string, "level": 2|3, "summary": string, "keyPoints": string[]}], "faqs": [{"question": string, "answer": string, "evidence": string|null}], "notes": string[]}]}`;
