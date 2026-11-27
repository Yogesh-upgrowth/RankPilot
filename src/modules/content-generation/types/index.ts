/**
 * Module 3 (AI Content Generation & SEO Strategy) types. `GeneratedSeoContent` is the versioned contract that Module 4
 * (validator) reads and Module 5 (page optimizer) will eventually apply. Additive changes keep 1.x.
 *
 * Module 3 only produces proposals. Nothing here publishes or edits a live site.
 */
export const CONTENT_SCHEMA_VERSION = '1.0';
export const STRATEGY_SCORING_VERSION = 'rankpilot_content_priority_v1';
export const QUALITY_CHECK_VERSION = 'rankpilot_content_quality_v1';

export const CONTENT_TYPES = [
  'blog_article',
  'guide',
  'landing_page',
  'service_page',
  'product_page',
  'category_page',
  'comparison_article',
  'how_to_guide',
  'faq_page',
  'case_study',
] as const;
export type ContentType = (typeof CONTENT_TYPES)[number];

/** Which generation template/prompt family a content type uses. */
export type TemplateFamily = 'article' | 'landing' | 'product' | 'category' | 'faq';

export const SEARCH_INTENTS = ['informational', 'navigational', 'commercial', 'transactional', 'local', 'uncertain'] as const;
export type SearchIntent = (typeof SEARCH_INTENTS)[number];

export const TONES = ['professional', 'friendly', 'conversational', 'authoritative', 'educational', 'persuasive', 'technical', 'minimalist'] as const;
export type Tone = (typeof TONES)[number];

export const POINTS_OF_VIEW = ['first_person_plural', 'first_person_singular', 'second_person', 'third_person'] as const;
export type PointOfView = (typeof POINTS_OF_VIEW)[number];

// ------------------------------------------------------------------ lifecycle
/** Lifecycle of a generated document. `research_ready`..`outline_generated` live on the brief/strategy documents. */
export const CONTENT_STATUSES = [
  'generating',
  'content_generated',
  'quality_checked',
  'pending_review',
  'approved',
  'rejected',
  'needs_revision',
  'archived',
  'failed',
] as const;
export type ContentStatus = (typeof CONTENT_STATUSES)[number];

export const BRIEF_STATUSES = ['generating', 'brief_generated', 'approved', 'needs_revision', 'rejected', 'archived', 'failed'] as const;
export type BriefStatus = (typeof BRIEF_STATUSES)[number];

export const OUTLINE_STATUSES = ['none', 'generating', 'outline_generated', 'approved', 'failed'] as const;
export type OutlineStatus = (typeof OUTLINE_STATUSES)[number];

export const STRATEGY_STATUSES = ['generating', 'strategy_generated', 'archived', 'failed'] as const;
export type StrategyStatus = (typeof STRATEGY_STATUSES)[number];

/** Allowed generated-content transitions. Anything else is rejected with a 409. */
export const CONTENT_TRANSITIONS: Record<ContentStatus, ContentStatus[]> = {
  generating: ['content_generated', 'failed'],
  // `content_generated` is re-entered by every regeneration or material edit; quality is then re-run before review.
  content_generated: ['quality_checked', 'needs_revision', 'rejected', 'archived', 'failed'],
  quality_checked: ['pending_review', 'content_generated', 'needs_revision', 'rejected', 'archived'],
  pending_review: ['approved', 'rejected', 'needs_revision', 'quality_checked', 'content_generated', 'archived'],
  approved: ['pending_review', 'content_generated', 'archived'],
  rejected: ['needs_revision', 'content_generated', 'pending_review', 'archived'],
  needs_revision: ['content_generated', 'quality_checked', 'pending_review', 'rejected', 'archived'],
  archived: [],
  failed: ['generating', 'content_generated', 'archived'],
};

export const BRIEF_TRANSITIONS: Record<BriefStatus, BriefStatus[]> = {
  generating: ['brief_generated', 'failed'],
  brief_generated: ['approved', 'needs_revision', 'rejected', 'archived'],
  approved: ['brief_generated', 'needs_revision', 'archived'],
  needs_revision: ['brief_generated', 'approved', 'rejected', 'archived'],
  rejected: ['needs_revision', 'archived'],
  archived: [],
  failed: ['generating', 'archived'],
};

// ------------------------------------------------------------------ LLM usage
export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  calls: number;
  cacheHits: number;
  /** null = no price configured (never guessed). */
  estimatedCostUsd: number | null;
}
export const emptyUsage = (): TokenUsage => ({ inputTokens: 0, outputTokens: 0, calls: 0, cacheHits: 0, estimatedCostUsd: 0 });

// ------------------------------------------------------------------ brand voice
export interface BrandVoiceProfile {
  id: string;
  projectId: string;
  name: string;
  brandName: string;
  businessDescription: string | null;
  targetAudience: string | null;
  industry: string | null;
  tone: Tone;
  writingStyle: string | null;
  preferredVocabulary: string[];
  wordsToAvoid: string[];
  formattingPreferences: string | null;
  readingLevel: string | null;
  pointOfView: PointOfView | null;
  ctaStyle: string | null;
  guidelines: string | null;
  sampleContent: string | null;
}

// ------------------------------------------------------------------ strategy
export type PriorityTier = 'high' | 'medium' | 'low';

export interface PriorityFactor {
  factor: 'opportunityScore' | 'businessRelevance' | 'contentGap' | 'intentClarity' | 'competition' | 'existingPage' | 'effort';
  weight: number;
  effectiveWeight: number;
  /** 0-100, null = unavailable (weight is redistributed, never scored as zero). */
  value: number | null;
  available: boolean;
  explanation: string;
}

export interface TopicPriority {
  score: number;
  tier: PriorityTier;
  factors: PriorityFactor[];
  explanation: string;
  dataCompleteness: number;
  scoringVersion: string;
}

export interface StrategyTopic {
  id: string;
  sequence: number;
  action: 'create_new' | 'update_existing';
  keyword: string;
  keywordId: string | null;
  clusterId: string | null;
  secondaryKeywords: string[];
  relatedQuestions: string[];
  contentType: ContentType;
  searchIntent: SearchIntent;
  targetAudience: string | null;
  title: string;
  angle: string;
  rationale: string;
  existingPageId: string | null;
  existingPageUrl: string | null;
  priority: TopicPriority;
  internalLinks: InternalLinkSuggestion[];
  evidence: { kind: string; detail: string; source: string; url?: string }[];
  opportunityIds: string[];
  metrics: { searchVolume: number | null; keywordDifficulty: number | null; cpc: number | null; source: string | null };
}

// ------------------------------------------------------------------ internal links
export interface InternalLinkSuggestion {
  /** Crawled page that would contain the link. null when the source is the new/proposed content itself. */
  sourcePageId: string | null;
  sourceUrl: string | null;
  destinationPageId: string;
  /** Always a URL found in the Module 1 crawl - never invented. */
  destinationUrl: string;
  anchorText: string;
  reason: string;
  relevanceScore: number; // 0-1
  evidence: string[];
}

// ------------------------------------------------------------------ brief / outline
export interface OutlineSection {
  id: string;
  heading: string;
  level: 2 | 3;
  keyPoints: string[];
  questionsToAnswer: string[];
  examples: string[];
  internalLinkOpportunities: string[];
  role?: string | null;
}

export interface ContentOutline {
  title: string;
  introductionPurpose: string;
  sections: OutlineSection[];
  conclusionPurpose: string;
  ctaRecommendation: string;
}

// ------------------------------------------------------------------ generated content
export interface ContentSection {
  /** Stable id (`s1`, `s2`...) so a single section can be edited or regenerated. */
  id: string;
  heading: string;
  level: 2 | 3;
  content: string;
  role?: string | null;
}

export interface ContentFaq {
  id: string;
  question: string;
  answer: string;
  relatedKeyword: string | null;
  evidence: string | null;
  targetSection: string | null;
}

export interface ContentBodySnapshot {
  title: string;
  slug: string;
  seoTitle: string;
  metaDescription: string;
  introduction: string;
  sections: ContentSection[];
  conclusion: string;
  faqs: ContentFaq[];
  extras: Record<string, unknown>;
  claimsToVerify: string[];
}

export interface QualityIssue {
  checkId: string;
  severity: 'critical' | 'high' | 'medium' | 'low' | 'info';
  message: string;
  evidence?: string;
  sectionId?: string | null;
}

export interface QualityReport {
  version: string;
  status: 'passed' | 'passed_with_warnings' | 'failed';
  /** Deterministic heuristic over measurable checks. Not a ranking, originality or plagiarism score. */
  score: number;
  issues: QualityIssue[];
  checksRun: number;
  keywordUsage: {
    primary: { keyword: string; inTitle: boolean; inH1: boolean; inSeoTitle: boolean; inMetaDescription: boolean; inIntroduction: boolean; inHeadings: boolean; occurrences: number };
    secondary: { keyword: string; covered: boolean; locations: string[] }[];
    questionsCovered: { question: string; covered: boolean }[];
  };
  aiReview: null | { relevance: number; clarity: number; completeness: number; readability: number; usefulness: number; brandVoiceConsistency: number | null; notes: string[]; provider: string; model: string };
  notes: string[];
  checkedAt: string;
}

/** Stable, versioned contract for Modules 4 and 5. */
export interface GeneratedSeoContent {
  schemaVersion: string;
  contentId: string;
  projectId: string;
  researchId: string;
  briefId: string;
  contentType: ContentType;
  purpose: 'new_content' | 'improve_existing';
  sourcePageId: string | null;
  metadata: { title: string; slug: string; seoTitle: string; metaDescription: string };
  targeting: { primaryKeyword: string; secondaryKeywords: string[]; searchIntent: SearchIntent; targetAudience: string | null; country: string; language: string };
  body: { introduction: string; sections: ContentSection[]; conclusion: string };
  faqs: ContentFaq[];
  extras: Record<string, unknown>;
  internalLinks: InternalLinkSuggestion[];
  claimsToVerify: string[];
  quality: { status: string; score: number | null; issues: string[] };
  generatedBy: { provider: string; model: string | null; synthetic: boolean };
  status: ContentStatus;
  version: number;
  generatedAt: string;
}

// ------------------------------------------------------------------ jobs
export const JOB_TYPES = ['strategy', 'brief', 'outline', 'content', 'section', 'refresh', 'quality'] as const;
export type JobType = (typeof JOB_TYPES)[number];
export const JOB_STATUSES = ['queued', 'active', 'completed', 'failed', 'cancelled'] as const;
export type JobStatus = (typeof JOB_STATUSES)[number];

export interface JobStep {
  name: string;
  status: 'pending' | 'running' | 'completed' | 'failed' | 'skipped';
  detail: string | null;
  error: string | null;
}
