/**
 * Module 4 (SEO Validator) types. `ValidationResultContract` is the versioned contract Module 5 will consume.
 * Additive changes keep 1.x. The validator only evaluates and recommends: it never edits, approves or publishes content.
 */
export const VALIDATION_SCHEMA_VERSION = '1.0';
export const VALIDATION_ENGINE_VERSION = 'rankpilot_seo_validator_v1';

export const SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;
export type Severity = (typeof SEVERITIES)[number];
export const SEVERITY_WEIGHT: Record<Severity, number> = { critical: 4, high: 3, medium: 2, low: 1 };

export const CATEGORIES = ['technical_onpage', 'keyword_optimization', 'search_intent', 'content_quality', 'brief_compliance', 'links', 'metadata_structured', 'factual_grounding'] as const;
export type Category = (typeof CATEGORIES)[number];

/** Suggested weights from the module spec; configurable via VALIDATION_CATEGORY_WEIGHTS. They are re-normalised over the categories that could be evaluated. */
export const DEFAULT_CATEGORY_WEIGHTS: Record<Category, number> = {
  technical_onpage: 15,
  keyword_optimization: 15,
  search_intent: 15,
  content_quality: 20,
  brief_compliance: 15,
  links: 10,
  metadata_structured: 5,
  factual_grounding: 5,
};

export const RATINGS = ['excellent', 'good', 'needs_improvement', 'poor'] as const;
export type Rating = (typeof RATINGS)[number];

/** Lifecycle of a validation run (not the quality verdict). */
export const VALIDATION_STATUSES = ['queued', 'running', 'completed', 'partial', 'failed'] as const;
export type ValidationStatus = (typeof VALIDATION_STATUSES)[number];

export type ConfigValue = number | string | boolean | string[];

export interface RuleDefinition {
  ruleId: string;
  name: string;
  category: Category;
  description: string;
  /** Why a failure matters (shown on every issue this rule raises). */
  whyItMatters: string;
  severity: Severity;
  /** Whether this check needs an AI provider. */
  ai?: boolean;
  /** Tunable thresholds. A guideline, not a universal Google ranking rule. */
  configuration: Record<string, ConfigValue>;
}

export interface ResolvedRule extends RuleDefinition {
  enabled: boolean;
  /** true when a stored override changed the severity (then it applies to every issue of the rule). */
  severityOverridden: boolean;
  scope: 'default' | 'global' | 'project';
}

export interface IssueLocation {
  field?: 'title' | 'slug' | 'seoTitle' | 'metaDescription' | 'introduction' | 'conclusion' | 'section' | 'faq' | 'extras' | 'links' | 'content';
  sectionId?: string | null;
  heading?: string | null;
  excerpt?: string | null;
}

export interface ValidationIssue {
  issueId: string;
  category: Category;
  severity: Severity;
  title: string;
  description: string;
  evidence: Record<string, unknown>;
  location: IssueLocation | null;
  whyItMatters: string;
  recommendation: string;
  ruleId: string;
  requiresHumanReview: boolean;
  /** `ai` issues are opinions from a language model: never critical, always human-reviewed. */
  source: 'rule' | 'ai';
}

export interface CheckResult {
  ruleId: string;
  category: Category;
  status: 'passed' | 'partial' | 'failed' | 'skipped';
  /** 0-1. null when skipped (unavailable checks are never scored as zero). */
  credit: number | null;
  weight: number;
  detail: string;
  skippedReason: string | null;
}

export interface CategoryScore {
  category: Category;
  /** 0-100, or null when no check in the category could be evaluated. */
  score: number | null;
  weight: number;
  /** Weight actually used after redistributing the weight of unavailable categories. */
  effectiveWeight: number;
  checksEvaluated: number;
  checksSkipped: number;
  coverage: number;
  explanation: string;
}

export interface CheckCoverage {
  evaluated: number;
  skipped: number;
  total: number;
  /** evaluated / total (0-1). */
  ratio: number;
  /** Share of the configured category weight that could be scored (0-1). */
  weightedRatio: number;
  skippedChecks: { ruleId: string; reason: string }[];
}

export type RequirementStatus = 'covered' | 'partial' | 'missing';
export interface BriefRequirement {
  type: 'required_section' | 'subtopic' | 'question' | 'keyword' | 'cta' | 'internal_link' | 'targeting' | 'content_type' | 'word_count' | 'approval';
  requirement: string;
  status: RequirementStatus;
  evidence: string | null;
}

export interface IntentEvaluation {
  expected: string;
  detected: string;
  matchScore: number | null;
  confidence: number;
  evidence: string[];
  recommendations: string[];
  method: 'rules' | 'rules+ai';
}

export type ClaimVerdict = 'verified' | 'supported_by_supplied_material' | 'unverified' | 'contradictory' | 'requires_human_review';
export interface ClaimFinding {
  type: 'statistic' | 'research' | 'product_spec' | 'price' | 'certification' | 'testimonial' | 'case_study' | 'performance' | 'medical_legal_financial' | 'flagged_by_generator';
  text: string;
  verdict: ClaimVerdict;
  support: string | null;
  location: IssueLocation | null;
}

export interface AiUsage {
  inputTokens: number;
  outputTokens: number;
  calls: number;
  cacheHits: number;
  estimatedCostUsd: number | null;
}

export interface AiSemanticResult {
  provider: string;
  model: string;
  synthetic: boolean;
  scores: { intentAlignment: number; topicCompleteness: number; usefulness: number; semanticRelevance: number; readability: number; briefCompliance: number; audienceSuitability: number | null; brandVoice: number | null };
  detectedIntent: string;
  intentConfidence: number;
  notes: string[];
  truncated: boolean;
}

/** Stable, versioned result handed to Module 5. */
export interface ValidationResultContract {
  schemaVersion: string;
  contentId: string;
  contentVersionId: string | null;
  contentVersion: number;
  validationId: string;
  projectId: string;
  /** Quality band from the 0-100 score. Not a Google ranking score. */
  status: Rating;
  overallScore: number | null;
  criticalIssues: number;
  highIssues: number;
  mediumIssues: number;
  lowIssues: number;
  /** True only when the run is complete, no critical issue is open and the band is good or excellent. Never implies approval. */
  readyForNextStage: boolean;
  blockingReasons: string[];
  humanApprovalRequired: true;
  /** Status of the Module 3 document at validation time (informational; the validator never changes it). */
  contentStatusAtValidation: string;
  stale: boolean;
  checkCoverage: { evaluated: number; total: number; ratio: number };
  recommendations: { issueId: string; severity: Severity; category: Category; title: string; recommendation: string; requiresHumanReview: boolean }[];
  validatedAt: string;
}
