/**
 * Agent 1 (Google SEO & AIO auditor) types.
 * `SeoAuditReport` is the versioned, self-contained audit object a future Agent 2 consumes without needing the
 * original request, the page, or any AI conversation. Bump REPORT_SCHEMA_VERSION on any breaking change.
 */
import type { ExtractedPage, ProviderAttempt, ProviderName, ProviderUsage } from '../../scraper/types';

export const REPORT_SCHEMA_VERSION = '1.0';

export const RULE_CATEGORIES = [
  'technical_seo',
  'on_page_seo',
  'content_quality',
  'search_intent',
  'internal_linking',
  'structured_data',
  'aio_readiness',
  'spam_policies',
] as const;
export type RuleCategory = (typeof RULE_CATEGORIES)[number];

/** Categories that make up the overall SEO score (spam policies and AIO are reported separately). */
export const SEO_SCORE_CATEGORIES = ['technical_seo', 'on_page_seo', 'content_quality', 'search_intent', 'internal_linking', 'structured_data'] as const;
export type SeoScoreCategory = (typeof SEO_SCORE_CATEGORIES)[number];

export const SEVERITIES = ['critical', 'high', 'medium', 'low', 'informational'] as const;
export type Severity = (typeof SEVERITIES)[number];

export const RULE_TYPES = [
  'requirement',
  'recommendation',
  'conditional_requirement',
  'quality_guidance',
  'search_feature_eligibility',
  'prohibited_practice',
  'informational_guidance',
] as const;
export type RuleType = (typeof RULE_TYPES)[number];

export const VALIDATION_TYPES = ['automated', 'ai_assisted', 'external_data', 'manual', 'not_reliably_verifiable'] as const;
export type ValidationType = (typeof VALIDATION_TYPES)[number];

export const EVAL_STATUSES = ['passed', 'failed', 'warning', 'not_applicable', 'not_verifiable'] as const;
export type EvalStatus = (typeof EVAL_STATUSES)[number];

export const CONTENT_TYPES = ['blog_article', 'news_article', 'guide', 'review', 'landing_page', 'product_page', 'category_page', 'homepage', 'service_page', 'other'] as const;
export type ContentType = (typeof CONTENT_TYPES)[number];
/** Content types for which authorship, dates and sources are expected. */
export const ARTICLE_CONTENT_TYPES: readonly string[] = ['blog_article', 'news_article', 'guide', 'review'];

// ---------------------------------------------------------------- knowledge base
export interface KbSource {
  id: string;
  tier: 'primary' | 'supporting';
  title: string;
  url: string;
  googleLastUpdated: string;
  lastVerifiedAt: string;
}

export interface KbRule {
  id: string;
  name: string;
  category: RuleCategory;
  description: string;
  severity: Severity;
  ruleType: RuleType;
  validationType: ValidationType;
  applicability: {
    pageTypes: string[];
    /** Inputs / capabilities the rule needs: targetKeyword, targetAudience, ai_assist, link_check, pagespeed_data, search_console_access */
    requires?: string[];
    contentTypes?: string[];
    languages?: string[];
    when?: string;
  };
  scoring: { seo: boolean; aio: boolean };
  sourceId: string;
  sourceSection: string;
  googleSays: string;
  limitations?: string;
  enabled: boolean;
  /** Optional explicit weight overriding the severity weight. */
  weight?: number;
  lastVerifiedAt: string;
}

export interface ScoringCap {
  scope: 'seo' | 'aio';
  ruleId: string;
  whenStatus: EvalStatus[];
  maxScore: number;
  reason: string;
}

export interface ScoringConfig {
  version: string;
  method: string;
  severityWeights: Record<Severity, number>;
  statusCredit: { passed: number; warning: number; failed: number };
  seoCategoryWeights: Record<SeoScoreCategory, number>;
  fullTrustCoverage: number;
  minCoverageForOverall: number;
  /** A score needs at least this many evaluated, scored rules: a handful of checks must not produce a number */
  minEvaluatedRulesForScore: number;
  caps: ScoringCap[];
  ratings: { min: number; label: string }[];
  thresholds: Record<string, number>;
}

/** One schema.org type section of a Google structured-data feature page (ingested from Google's own property tables). */
export interface SdSection {
  types: string[];
  heading: string;
  required: { name: string; conditional?: boolean }[];
  requiredOneOf: string[][];
  requiredMode: 'all' | 'any';
  recommended: { name: string }[];
  limited: boolean;
}
export interface SdFeature {
  id: string;
  url: string;
  title: string;
  googleLastUpdated: string | null;
  primaryTypes: string[];
  sections: SdSection[];
}
export interface StructuredDataKb {
  generatedAt: string;
  features: SdFeature[];
}

export interface KnowledgeBase {
  schemaVersion: string;
  version: string;
  updatedAt: string;
  sources: Map<string, KbSource>;
  rules: KbRule[];
  scoring: ScoringConfig;
  structuredData: StructuredDataKb;
}

// ---------------------------------------------------------------- input
export interface AuditOptions {
  /** Ask a language model for the editorial (AI-assisted) checks. Off by default; costs tokens. */
  aiAssist: boolean;
  /** Request the destination of the page's links (bounded). Default follows AUDIT_LINK_CHECK_ENABLED. */
  linkCheck: boolean;
  /** Fetch Core Web Vitals from the PageSpeed Insights API. Default follows AUDIT_PSI_ENABLED. */
  pageSpeed: boolean;
}

export interface AuditInput {
  url: string;
  targetKeyword?: string;
  targetAudience?: string;
  contentType?: ContentType;
  options: AuditOptions;
}

// ---------------------------------------------------------------- scan evidence
export interface RobotsTxtEvidence {
  url: string;
  status: 'ok' | 'not_found' | 'unreachable' | 'server_error' | 'not_checked';
  httpStatus: number | null;
  /** null when robots.txt could not be evaluated */
  allowedForGooglebot: boolean | null;
  sitemaps: string[];
  error?: string;
  /** image and video URLs of this page evaluated against robots.txt for Googlebot-Image / Googlebot-Video (absent when not evaluated) */
  mediaAccess?: { images: { checked: number; blocked: string[] }; videos: { checked: number; blocked: string[] } };
}

export interface SitemapAnalysis {
  isIndex: boolean;
  /** size of the file that was read (uncompressed bytes) */
  bytes: number;
  /** <url> entries in the sitemap (for an index: summed over the child sitemaps that were read) */
  urlCount: number;
  relativeUrls: number;
  /** URLs on another host than the audited page */
  otherHostUrls: number;
  /** the audited page (or its canonical) is listed; false only when everything was read, see childrenRead / truncated */
  listsPage: boolean;
  videoEntries: number;
  videoIncomplete: { loc: string; missing: string[] }[];
  maxImagesPerUrl: number;
  encoding: string | null;
  childrenRead: number;
  childrenTotal: number;
  /** child sitemaps that could not be read (HTTP error or network failure) */
  childProblems: { url: string; status: number | null }[];
  /** the file (or a child) was larger than what the auditor reads, so counts are lower bounds */
  truncated: boolean;
}

export interface SitemapEvidence {
  found: boolean;
  url: string | null;
  checked: string[];
  note?: string;
  analysis?: SitemapAnalysis;
}

export interface LinkCheckEntry {
  url: string;
  kind: 'internal' | 'external';
  /** HTTP status of the destination, null if the request failed */
  status: number | null;
  /** ok | broken (404/410/5xx/dns) | unverified (blocked, rate-limited, timeout) | skipped */
  verdict: 'ok' | 'broken' | 'unverified' | 'redirect';
  note?: string;
  finalUrl?: string;
}

export interface LinkCheckEvidence {
  enabled: boolean;
  checked: LinkCheckEntry[];
  /** Unique link destinations found but not requested because of the cap */
  notChecked: number;
  /** Total unique http(s) destinations found on the page */
  uniqueDestinations: number;
  reason?: string;
}

export interface PageSpeedEvidence {
  available: boolean;
  reason?: string;
  fetchedAt?: string;
  strategy?: 'mobile' | 'desktop';
  field?: {
    available: boolean;
    overallCategory?: string | null;
    lcpMs?: number | null;
    inpMs?: number | null;
    cls?: number | null;
    note?: string;
  };
  lab?: { performanceScore?: number | null; lcpMs?: number | null; cls?: number | null; tbtMs?: number | null };
}

export interface HtmlExtras {
  author: string | null;
  authorSource: string | null;
  datePublished: string | null;
  dateModified: string | null;
  dateSource: string | null;
  ogType: string | null;
  /** Value of <meta name="googlebot"> (or null) */
  googlebotMeta: string | null;
  metaRefresh: { delaySeconds: number; url: string | null } | null;
  dataNoSnippet: { elements: number; wordsInside: number };
  microdataTypes: string[];
  rdfaTypes: string[];
  hiddenInline: { elements: number; wordsHidden: number; linksHidden: number; samples: string[] };
  adMarkers: number;
  /** img elements lacking src but carrying a data-src style attribute */
  lazyImagesWithoutSrc: number;
  imageCount: number;
  videoEmbeds: number;
  /** external (different-host) links found inside the main content block */
  mainContentExternalLinks: number;
  firstParagraph: string;
  /** Canonical declared in the Link: HTTP header, if any (not inspected: always null) */
  canonicalHeader: string | null;
  /** Every distinct rel=canonical href in the HTML */
  canonicalHrefs: string[];
}

/** Evidence for the checks added from Google's technical, URL, link, date, hreflang, favicon and pagination documentation. */
export interface DocExtras {
  viewport: string | null;
  /** charset declared by <meta charset> / http-equiv, and by the Content-Type header */
  charset: { meta: string | null; header: string | null };
  /** metadata elements that ended up in <body> because an invalid element earlier in <head> closed it (Google then ignores them) */
  headBreak: { breaker: string | null; displaced: string[] };
  favicon: { isHomePage: boolean; icons: { rel: string; href: string }[]; /** HTTP status of /favicon.ico, looked up only for a home page with no icon link */ rootIcoStatus?: number | null };
  hreflang: { lang: string; href: string }[];
  /** characteristics of the page's own URL */
  urlIssues: { underscoreInPath: boolean; sessionIdParam: string | null; fragmentRoute: boolean; oddParamSeparators: boolean };
  /** internal links that rely on a URL fragment to change content (#/route, #!route) */
  hashRouteLinks: { count: number; samples: string[] };
  pagination: { relNext: string | null; relPrev: string | null; pageNumber: number | null; canonical: string | null; isFirstPageCanonical: boolean };
  /** external links inside user-content containers (comments, forums, reviews) lacking ugc/nofollow/sponsored */
  ugcLinks: { total: number; unqualified: number; samples: string[] };
  /** external links that look like affiliate / paid links lacking sponsored */
  paidLinks: { total: number; unqualified: number; samples: string[] };
  /** structured vs visible dates (null when the page declares none of one kind) */
  dates: { structured: { source: string; value: string }[]; visible: { label: string; value: string }[]; future: string[]; mismatches: { structured: string; visible: string }[] };
  siteName: { webSite: boolean; name: string | null; url: string | null };
  /** title / description / canonical / robots in the plain HTML vs the rendered page (null when no separate raw HTML was kept) */
  jsChangedMeta: { field: string; raw: string | null; rendered: string | null }[] | null;
  /** videos embedded on the page and the metadata that describes them */
  video: {
    /** <video>, <embed>, <object> and <iframe> embeds Google can find (iframes only for known video hosts) */
    embeds: { kind: 'video' | 'embed' | 'object' | 'iframe'; src: string | null }[];
    /** embed or source URLs that load the video through a URL fragment (#...) */
    fragmentLoaded: string[];
    videoObject: boolean;
    ogVideo: boolean;
    /** a page that describes a video (VideoObject / og:video) but has no embedding element in its HTML */
    describedWithoutEmbed: boolean;
    /** poster / thumbnail image URLs to check against robots.txt */
    thumbnailUrls: string[];
    /** video file URLs (<video src>, <source src>, VideoObject contentUrl) to check against robots.txt */
    fileUrls: string[];
  };
  /** image URLs on the page that Googlebot-Image would fetch (og:image and the first content images) */
  imageUrls: string[];
  amp: { isAmp: boolean; ampHtmlHref: string | null; canonical: string | null; robotsNoindex: boolean };
  webStory: { isStory: boolean; missingAttributes: string[]; canonical: string | null };
  /** Discover eligibility signals for article-like pages */
  discover: { articleLike: boolean; maxImagePreview: string | null; ogImage: string | null; schemaImage: boolean };
}

export interface HreflangReturnEvidence {
  checked: { lang: string; url: string; status: 'returns' | 'missing' | 'unverified'; note?: string }[];
  notChecked: number;
}

export interface MobileParityDifference {
  field: string;
  label: string;
  desktop: string | number | null;
  mobile: string | number | null;
  /** critical: the mobile version is unavailable or noindexed; notable: a difference Google may treat as a different page */
  severity: 'critical' | 'notable';
}

/** The page fetched with a smartphone user agent and compared with the desktop request (Google indexes the mobile version). */
export interface MobileParityEvidence {
  status: 'compared' | 'unavailable';
  note?: string;
  mobileUserAgent: string;
  desktopStatus: number;
  mobileStatus: number | null;
  mobileFinalUrl: string | null;
  /** a separate mobile URL (m. site, or rel=alternate media) when one was found */
  separateMobileUrl: string | null;
  /** false when the HTML has too little text (an app shell) for the word comparison to mean anything */
  comparedWords: boolean;
  differences: MobileParityDifference[];
}

export interface ScanEvidence {
  requestedUrl: string;
  /** URL of the page as finally rendered (may differ from httpFinalUrl when JavaScript navigates) */
  finalUrl: string;
  /** Where the HTTP redirect chain ended, from the plain (non-rendered) request */
  httpFinalUrl: string;
  /** Set when the browser render ended on a different URL than the HTTP response (a client-side redirect) */
  clientSideRedirectTo: string | null;
  fetchedAt: string;
  statusCode: number;
  contentType: string | null;
  isHtml: boolean;
  /** true when the scanner was refused access (401/403/429...) so the page content could not be read */
  accessBlocked: boolean;
  /** Why the content could not be read (refused status, or a bot-protection challenge page); null when it could */
  blockReason: string | null;
  /** Status of the plain (non-browser) request, which can differ from `statusCode` when only a browser render was allowed in */
  plainRequestStatus: number | null;
  provider: ProviderName;
  extractionStatus: 'good' | 'thin' | 'failed';
  qualityReasons: string[];
  providerTrail: ProviderUsage[];
  attempts: ProviderAttempt[];
  /** the first (non-rendered) fetch, if it succeeded */
  rawFetch: ProviderAttempt | null;
  /** true when the winning provider was a browser render because the raw HTML lacked the content */
  renderedWithBrowser: boolean;
  /** Raw HTML was lacking its content (app shell) */
  jsDependent: boolean;
  redirectChain: { url: string; status: number; location: string | null }[];
  xRobotsTag: string | null;
  page: ExtractedPage;
  extras: HtmlExtras;
  docs: DocExtras;
  /** return-link check of the hreflang alternates (null when the page has none) */
  hreflangReturn: HreflangReturnEvidence | null;
  /** smartphone vs desktop comparison (null when it was not attempted, for example a blocked or non-HTML page) */
  mobileParity: MobileParityEvidence | null;
  robotsTxt: RobotsTxtEvidence;
  sitemap: SitemapEvidence;
  linkCheck: LinkCheckEvidence;
  pageSpeed: PageSpeedEvidence;
  /** Language detected from the html lang attribute */
  language: string | null;
  scannerLimitations: string[];
  timings: Record<string, number>;
}

// ---------------------------------------------------------------- rule evaluation
export interface RuleSourceRef {
  id: string;
  title: string;
  url: string;
  section: string;
}

export type UnverifiableKind =
  /** needs a human (visual, editorial or site-wide judgement) */
  | 'needs_manual_review'
  /** could be checked, but the data/feature was not available or not requested */
  | 'data_unavailable'
  /** the check failed to run */
  | 'error';

export interface RuleResult {
  ruleId: string;
  ruleName: string;
  category: RuleCategory;
  status: EvalStatus;
  severity: Severity;
  ruleType: RuleType;
  validationMethod: ValidationType;
  evidence: { observed: unknown; location?: string; details?: unknown };
  reason: string;
  recommendation: string | null;
  source: RuleSourceRef;
  /** For automated checks: certainty of the check itself. For AI checks: the model's stated uncertainty, not a calibrated probability. */
  confidence: number;
  unverifiableKind?: UnverifiableKind;
  /** which scores the rule feeds */
  scoring: { seo: boolean; aio: boolean };
  /** true when produced from a synthetic (mock) provider; such results are never scored */
  synthetic?: boolean;
}

/** What an evaluator returns; the engine fills in the rule metadata. */
export interface Outcome {
  status: EvalStatus;
  reason: string;
  observed?: unknown;
  location?: string;
  details?: unknown;
  recommendation?: string | null;
  confidence?: number;
  unverifiableKind?: UnverifiableKind;
  synthetic?: boolean;
}

// ---------------------------------------------------------------- scoring
export interface CategoryScore {
  category: RuleCategory;
  label: string;
  /** null = no scoring rule could be evaluated (not applicable or no evidence) */
  score: number | null;
  /** base weight from the scoring config (0 for categories outside the overall score) */
  baseWeight: number;
  /** weight actually used after coverage scaling */
  effectiveWeight: number;
  coverage: number | null;
  confidence: 'high' | 'medium' | 'low' | 'none';
  counts: { applicable: number; passed: number; failed: number; warning: number; notVerifiable: number; notApplicable: number };
  note: string;
}

export interface ScoreBreakdown {
  score: number | null;
  rating: string | null;
  uncappedScore: number | null;
  capsApplied: { ruleId: string; maxScore: number; reason: string }[];
  coverage: number | null;
  contributions: { category: RuleCategory; score: number; effectiveWeight: number; sharePct: number }[];
  note: string;
}

export interface CoverageSummary {
  /** applicable rules */
  applicable: number;
  evaluated: number;
  passed: number;
  failed: number;
  warning: number;
  notApplicable: number;
  notVerifiable: number;
  /** not verifiable because a human must judge */
  needsManualReview: number;
  /** not verifiable because data/feature was unavailable or not requested (could be verified) */
  dataUnavailable: number;
  errors: number;
  /** evaluated / (evaluated + dataUnavailable + errors) as a percentage */
  coveragePct: number | null;
  /** evaluated / applicable as a percentage (manual-review items count as not covered) */
  reviewCoveragePct: number | null;
  total: number;
}

// ---------------------------------------------------------------- report
export interface Finding {
  ruleId: string;
  ruleName: string;
  category: RuleCategory;
  status: EvalStatus;
  severity: Severity;
  problem: string;
  evidence: RuleResult['evidence'];
  explanation: string;
  recommendedAction: string | null;
  source: RuleSourceRef;
  confidence: number;
  validationMethod: ValidationType;
  affects: { seo: boolean; aio: boolean };
}

export interface Recommendation {
  rank: number;
  ruleId: string;
  title: string;
  action: string;
  severity: Severity;
  /** potential impact on the internal score: sum of the rule weight the fix could recover */
  scoreImpact: number;
  confidence: number;
  effort: 'low' | 'medium' | 'high';
  priorityScore: number;
  source: RuleSourceRef;
  /** the audit does not apply anything: recommendations are findings only */
  appliedAutomatically: false;
}

export interface AiUsageSummary {
  requested: boolean;
  ran: boolean;
  provider: string | null;
  model: string | null;
  synthetic: boolean;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number | null;
  note: string | null;
}

export interface RankingDriver {
  id: string;
  name: string;
  /** why this matters for indexing or ranking */
  why: string;
  status: 'assessed' | 'partly_assessed' | 'not_assessed';
  checksEvaluated: number;
  checksUnverified: number;
  issuesFound: number;
  /** what is needed for the audit to assess it; null when it was assessed */
  whatItTakes: string | null;
}

/** Which of the things that decide indexing and ranking the audit could actually see (the headline score covers only part of them). */
export interface RankingReadiness {
  assessedCount: number;
  partlyAssessedCount: number;
  totalCount: number;
  summary: string;
  drivers: RankingDriver[];
}

/**
 * What to do next on a page (or across a site) beyond the failed and warned checks, so a clean score still comes with a to-do list.
 * 'optional' items are improvements Google calls optional or that the evidence suggests; 'needs_data' items cannot be judged without
 * data this audit does not have (a target keyword, Search Console). Nothing here changes any score.
 */
export interface ImprovementOpportunity {
  id: string;
  title: string;
  why: string;
  action: string;
  impact: 'high' | 'medium' | 'low';
  kind: 'fix' | 'optional' | 'needs_data';
  /** the evidence behind it, in a sentence */
  evidence: string;
  ruleIds: string[];
  /** pages involved (site-level items) */
  urls?: string[];
}

export interface SeoAuditReport {
  schemaVersion: typeof REPORT_SCHEMA_VERSION;
  auditId: string;
  overview: {
    submittedUrl: string;
    finalUrl: string;
    auditedAt: string;
    pageTitle: string | null;
    httpStatus: number;
    knowledgeBaseVersion: string;
    scoringVersion: string;
    overallSeoScore: number | null;
    overallRating: string | null;
    /** what the overall score measures, in words ("Technical and on-page health ...") */
    scoreLabel: string;
    aioReadinessScore: number | null;
    aioRating: string | null;
    coveragePct: number | null;
    reviewCoveragePct: number | null;
    inputs: { targetKeyword: string | null; targetAudience: string | null; contentType: string | null; options: AuditOptions };
    notAFlag: string;
    limitations: string[];
  };
  scores: {
    methodology: string;
    overall: ScoreBreakdown;
    aio: ScoreBreakdown;
    categories: CategoryScore[];
    weights: Record<string, number>;
    caveat: string;
  };
  coverage: CoverageSummary;
  rankingReadiness: RankingReadiness;
  improvementOpportunities: ImprovementOpportunity[];
  criticalFindings: Finding[];
  passedChecks: Finding[];
  warnings: Finding[];
  failedChecks: Finding[];
  unverifiableChecks: Finding[];
  technicalFindings: Finding[];
  contentFindings: Finding[];
  aioFindings: Finding[];
  recommendations: Recommendation[];
  /** the complete per-rule results, for programmatic consumers */
  ruleResults: RuleResult[];
  /** trimmed snapshot of what the scanner extracted (no raw HTML) */
  extracted: ExtractedSnapshot;
  technicalObservations: Record<string, unknown>;
  ai: AiUsageSummary;
  scanner: { provider: ProviderName; renderedWithBrowser: boolean; jsDependent: boolean; providerTrail: ProviderUsage[]; timingsMs: Record<string, number>; limitations: string[] };
}

export interface ExtractedSnapshot {
  seo: ExtractedPage['seo'];
  headings: { items: ExtractedPage['headings']['items']; counts: ExtractedPage['headings']['counts'] };
  mainContent: { method: string; wordCount: number; paragraphCount: number; text: string; textTruncated: boolean; byline: string | null };
  links: { total: number; internal: number; external: number; items: { href: string; anchorText: string; isInternal: boolean; rel: string[] }[]; itemsTruncated: boolean };
  images: { total: number; withoutAltAttribute: number; items: { src: string; alt: string | null; hasAltAttribute: boolean; width: number | null; height: number | null; loading: string | null }[]; itemsTruncated: boolean };
  structuredData: { jsonLdBlocks: number; jsonLdParseErrors: number; schemaTypes: string[]; microdataTypes: string[]; rdfaTypes: string[]; jsonLd: unknown[]; jsonLdTruncated: boolean; openGraph: Record<string, string>; twitterCard: Record<string, string> };
  author: string | null;
  datePublished: string | null;
  dateModified: string | null;
  robotsTxt: RobotsTxtEvidence;
  sitemap: SitemapEvidence;
  linkCheck: LinkCheckEvidence;
  pageSpeed: PageSpeedEvidence;
  redirectChain: ScanEvidence['redirectChain'];
}

// ---------------------------------------------------------------- audit lifecycle
export const STAGES = [
  'validating_url',
  'fetching_page',
  'extracting_content',
  'analyzing_technical',
  'retrieving_rules',
  'evaluating_rules',
  'calculating_scores',
  'generating_report',
] as const;
export type StageName = (typeof STAGES)[number];

export interface StageState {
  name: StageName;
  label: string;
  status: 'pending' | 'running' | 'done' | 'failed' | 'skipped';
  startedAt?: Date;
  finishedAt?: Date;
  detail?: string;
}

export type AuditStatus = 'queued' | 'running' | 'completed' | 'failed';
