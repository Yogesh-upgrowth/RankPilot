import { z } from 'zod';

/** Bump when the shape of a plan or the generation logic changes in a way consumers must know about. */
export const ENGINE_VERSION = '1.1.0';
export const PLAN_SCHEMA_VERSION = '1.0';
/** 1.1 adds the competitor comparison prompt (ai/competitorGapsAi.ts), used only with a competitor analysis */
export const PROMPT_VERSION = 'strategist-gaps-1.1';

export const CATEGORIES = [
  'metadata_improvement',
  'content_addition',
  'content_update',
  'content_rewrite',
  'content_removal',
  'heading_improvement',
  'image_addition',
  'image_replacement',
  'image_alt_text',
  'diagram_addition',
  'table_addition',
  'internal_linking',
  'external_reference',
  'structured_data',
  'technical_seo',
  'aio_improvement',
  'freshness_update',
  'user_experience',
] as const;
export type RecCategory = (typeof CATEGORIES)[number];

export const PRIORITIES = ['critical', 'high', 'medium', 'low', 'optional'] as const;
export type Priority = (typeof PRIORITIES)[number];
export const LEVELS = ['high', 'medium', 'low'] as const;
export type Level = (typeof LEVELS)[number];
export const STATUSES = ['pending', 'approved', 'rejected', 'implemented', 'verified'] as const;
export type RecStatus = (typeof STATUSES)[number];
/** What the API lets a person set in this phase. implemented / verified are reserved for the future implementation module. */
export const SETTABLE_STATUSES = ['pending', 'approved', 'rejected'] as const;

const text = (max: number) => z.string().trim().min(1).max(max);

export const visualSchema = z.object({
  type: z.enum(['image', 'diagram', 'screenshot', 'table', 'chart', 'illustration']),
  suggestedLocation: text(240),
  purpose: text(400),
  description: text(500),
  caption: text(200),
  altText: text(200),
  origin: z.enum(['original', 'screenshot', 'diagram', 'sourced']),
  requiredSource: z.string().trim().max(300).nullable().default(null),
});
export type VisualGuidance = z.infer<typeof visualSchema>;

export const linkSuggestionSchema = z.object({
  sourceUrl: z.string().url(),
  destinationUrl: z.string().url(),
  anchorText: text(160),
  insertionContext: text(400),
  reason: text(300),
});
export type LinkSuggestion = z.infer<typeof linkSuggestionSchema>;

export const researchRefSchema = z.object({
  title: text(300),
  url: z.string().url(),
  publishedAt: z.string().nullable().default(null),
  accessedAt: z.string(),
  finding: text(600),
});
export type ResearchRef = z.infer<typeof researchRefSchema>;

export const guidanceSchema = z.object({
  suggestedHeading: z.string().trim().max(200).nullable().default(null),
  suggestedPosition: z.string().trim().max(240).nullable().default(null),
  requiredPoints: z.array(text(300)).max(12).default([]),
  existingContext: z.string().trim().max(400).nullable().default(null),
  currentValue: z.string().trim().max(400).nullable().default(null),
  proposedValue: z.string().trim().max(400).nullable().default(null),
  /** a proposal derived from the page's own text (never from outside knowledge) is marked as a draft */
  proposalBasis: z.string().trim().max(240).nullable().default(null),
  visual: visualSchema.nullable().default(null),
  links: z.array(linkSuggestionSchema).max(10).default([]),
  outdated: z
    .object({ existingStatement: text(400), whyVerify: text(300), sourceNeeded: text(240), updateDirection: text(300), freshnessClass: z.enum(['demonstrably_outdated', 'possibly_outdated', 'no_visible_date']) })
    .nullable()
    .default(null),
});
export type Guidance = z.infer<typeof guidanceSchema>;

export const verificationSchema = z.object({
  /** how a person (or a later module) can tell the change was made */
  howToVerify: text(500),
  /** machine-checkable hints, evaluated by re-running the audit; none claims the change improves rankings */
  reauditRules: z.array(z.string()).max(8).default([]),
  expectedTextPresent: z.array(text(200)).max(6).default([]),
});

/**
 * Pages ranking for the page's keyword that have what the recommendation asks for (from a competitor analysis). Additive in
 * engine 1.1.0. `observed` is what was seen on that page (a heading, "FAQPage in JSON-LD", "1,850 words"); competitor text
 * is never quoted beyond that, and `quotes` stays reserved for text from the page itself.
 */
/** Where a competitor finding's pages came from: the service that returned the Google results, or only pages the user named. */
export const COMPETITOR_SOURCES = ['dataforseo', 'serper', 'serpapi', 'searxng', 'user_urls'] as const;
export type CompetitorSource = (typeof COMPETITOR_SOURCES)[number];
export const COMPETITOR_SOURCE_LABEL: Record<CompetitorSource, string> = { dataforseo: 'DataForSEO', serper: 'Serper', serpapi: 'SerpAPI', searxng: 'SearXNG', user_urls: 'the pages you named' };

export const competitorEvidenceSchema = z.object({
  benchmarkId: z.string(),
  keyword: z.string().max(160).nullable(),
  market: z.object({ country: z.string(), language: z.string(), location: z.string().nullable() }),
  /** the service that returned the Google results (dataforseo, serper, serpapi, searxng); user_urls = only pages the user named */
  source: z.enum(COMPETITOR_SOURCES),
  retrievedAt: z.string().nullable(),
  ownPosition: z.number().nullable(),
  coverage: z.object({ count: z.number(), of: z.number(), includesTop1: z.boolean() }),
  items: z
    .array(z.object({ position: z.number().nullable(), domain: z.string().max(200), url: z.string().url(), source: z.enum(['serp', 'user']), observed: text(300) }))
    .min(1)
    .max(6),
});
export type CompetitorEvidence = z.infer<typeof competitorEvidenceSchema>;

export const recommendationSchema = z.object({
  id: z.string().regex(/^REC-\d{3,4}$/),
  scope: z.enum(['page', 'site']),
  pageUrl: z.string().url(),
  /** for a site-wide recommendation: every audited page it concerns */
  affectedUrls: z.array(z.string().url()).max(200).default([]),
  title: text(200),
  category: z.enum(CATEGORIES),
  issue: text(700),
  evidence: z.object({
    sourceRuleIds: z.array(z.string()).max(10).default([]),
    observed: text(900),
    affectedSection: z.string().trim().max(200).nullable().default(null),
    /** short verbatim quotes from the page that the recommendation rests on */
    quotes: z.array(text(300)).max(4).default([]),
    /** Search Console numbers for this page, present only when the plan was made with a snapshot that lists the page */
    searchConsole: z
      .object({
        impressions: z.number(),
        clicks: z.number(),
        ctr: z.number(),
        position: z.number(),
        topQueries: z.array(z.string()).max(3).default([]),
        kinds: z.array(z.string()).default([]),
        days: z.number().nullable().default(null),
      })
      .optional(),
    /** pages ranking for the keyword that have what this recommendation asks for (present only when the plan was made with a competitor analysis) */
    competitors: competitorEvidenceSchema.optional(),
  }),
  whyItMatters: text(700),
  recommendedAction: text(900),
  guidance: guidanceSchema.default({}),
  priority: z.enum(PRIORITIES),
  priorityReason: text(400),
  impact: z.enum(LEVELS),
  effort: z.enum(LEVELS),
  /** the engine's own assessment, not a statistical probability */
  confidence: z.number().min(0).max(1),
  origin: z.enum(['deterministic', 'ai']),
  /** a developer or site owner must act on the site itself (not only edit page copy) */
  developerAction: z.boolean(),
  affectedComponent: z.string().trim().max(200).nullable().default(null),
  /** what people type to find this page: the evidence for its new wording */
  searches: z.array(z.string().max(300)).max(10).optional(),
  requiresResearch: z.boolean().default(false),
  researchNeeded: z.string().trim().max(300).nullable().default(null),
  research: z.array(researchRefSchema).max(6).default([]),
  verification: verificationSchema,
  status: z.enum(STATUSES).default('pending'),
});
export type Recommendation = z.infer<typeof recommendationSchema>;

export interface Diagnosis {
  summary: string;
  strengths: string[];
  weaknesses: string[];
  /** an inference, never a fact: derived from the URL, title and headings when no target query was supplied */
  inferredIntent: { intent: 'informational' | 'commercial_investigation' | 'transactional' | 'navigational' | 'mixed' | 'unclear'; basis: string; isInference: true; confidence: number };
  /** what the plan could not examine, so a reader does not mistake silence for a clean bill of health */
  notAssessed: string[];
}

export interface PagePlanOverview {
  url: string;
  auditId: string;
  pageTitle: string | null;
  seoScore: number | null;
  aioScore: number | null;
  issuesDiagnosed: number;
  recommendations: number;
  byPriority: Record<Priority, number>;
}

export interface RoadmapGroup {
  key: 'quick_wins' | 'high_impact' | 'medium_term' | 'longer_term';
  label: string;
  recommendationIds: string[];
}

export interface AiRunSummary {
  requested: boolean;
  ran: boolean;
  provider: string | null;
  model: string | null;
  synthetic: boolean;
  promptVersion: string | null;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number | null;
  proposed: number;
  accepted: number;
  rejected: { title: string; reason: string }[];
  note: string | null;
}

export interface ResearchSummary {
  requested: boolean;
  provider: string | null;
  note: string;
}

/** What the competitor analysis found for one page (present only when the plan was made with one). */
export interface PageCompetition {
  keyword: string | null;
  keywordSource: string | null;
  ownPosition: number | null;
  ownNote: string | null;
  source: CompetitorSource;
  pagesCompared: number;
  pagesRead: number;
  /** pages that refused to be read, with the reason */
  pagesNotRead: { domain: string; status: string }[];
  findings: number;
}

export interface PagePlan {
  url: string;
  auditId: string;
  diagnosis: Diagnosis;
  overview: PagePlanOverview;
  competition?: PageCompetition;
}

export interface ImprovementPlanReport {
  schemaVersion: typeof PLAN_SCHEMA_VERSION;
  engineVersion: string;
  mode: 'page' | 'site';
  source: { auditId: string | null; siteAuditId: string | null; knowledgeBaseVersion: string | null; scoringVersion: string | null; auditedAt: string | null };
  domain: string;
  userContext: UserContext;
  overview: {
    pages: number;
    averageSeoScore: number | null;
    averageAioScore: number | null;
    recommendations: number;
    siteWideRecommendations: number;
    byPriority: Record<Priority, number>;
    byCategory: Partial<Record<RecCategory, number>>;
    headline: string;
  };
  pages: PagePlan[];
  recommendations: Recommendation[];
  roadmap: RoadmapGroup[];
  ai: AiRunSummary;
  research: ResearchSummary;
  /** the competitor analysis the plan used, if any */
  competitors?: { benchmarkId: string; status: string; source: CompetitorSource | null; market: { country: string; language: string; location: string | null } | null; used: boolean; note: string };
  notes: string[];
}

export const userContextSchema = z
  .object({
    targetKeyword: z.string().trim().max(160).optional(),
    targetAudience: z.string().trim().max(300).optional(),
    contentType: z.string().trim().max(60).optional(),
    businessDescription: z.string().trim().max(600).optional(),
    contentGoals: z.array(z.string().trim().min(1).max(200)).max(8).optional(),
  })
  .default({});
export type UserContext = z.infer<typeof userContextSchema>;

export const createPlanBody = z
  .object({
    auditId: z.string().regex(/^[a-f\d]{24}$/i).optional(),
    siteAuditId: z.string().regex(/^[a-f\d]{24}$/i).optional(),
    /** create a new plan even if one already exists for this audit */
    regenerate: z.boolean().default(false),
    /** optional Search Console snapshot (from POST /search-console/sync): adds the page's real impressions/clicks to the evidence and orders by them */
    gscSnapshotId: z.string().regex(/^[a-f\d]{24}$/i).optional(),
    /** a finished competitor analysis of the same audit (POST /competitor-benchmarks): adds recommendations backed by the pages that rank */
    competitorBenchmarkId: z.string().regex(/^[a-f\d]{24}$/i).optional(),
    userContext: userContextSchema,
    options: z
      .object({
        /** run the optional AI content-gap stage (uses the configured provider; mock unless one is configured) */
        useAi: z.boolean().default(false),
        /** look up current sources for recommendations that need verification (needs a configured research provider) */
        research: z.boolean().default(false),
      })
      .default({}),
  })
  .refine((b) => !!b.auditId !== !!b.siteAuditId, { message: 'Provide exactly one of auditId or siteAuditId.' });
export type CreatePlanBody = z.infer<typeof createPlanBody>;

export const patchRecommendationBody = z.object({ status: z.enum(SETTABLE_STATUSES), note: z.string().trim().max(500).optional() });
export const listPlansQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  url: z.string().trim().max(500).optional(),
});
export const planQuery = z.object({
  priority: z.enum(PRIORITIES).optional(),
  category: z.enum(CATEGORIES).optional(),
  status: z.enum(STATUSES).optional(),
  pageUrl: z.string().trim().max(500).optional(),
});
