/**
 * Stable, versioned output contract for Module 1 (Agent 1: Scraper & SEO Auditor).
 * Future agents consume these types and never the raw HTML.
 * Bump SCHEMA_VERSION on any breaking change. See docs/future-agents.md.
 */
export const SCHEMA_VERSION = '1.0';

export type ProviderName = 'fetch' | 'playwright' | 'firecrawl';
export type ExtractionStatus = 'good' | 'thin' | 'failed';

export interface RobotsDirectives {
  raw: string | null;
  noindex: boolean;
  nofollow: boolean;
  /** Directives from the X-Robots-Tag response header */
  headerRaw: string | null;
}

export interface HreflangEntry {
  lang: string;
  href: string;
}

export interface SeoMeta {
  title: string | null;
  metaDescription: string | null;
  canonical: string | null;
  lang: string | null;
  robots: RobotsDirectives;
  viewport: string | null;
  charset: string | null;
  isHttps: boolean;
  hreflang: HreflangEntry[];
  /** Sitemap URLs referenced from the page (<link rel="sitemap">) */
  sitemapRefs: string[];
}

export interface HeadingItem {
  level: 1 | 2 | 3 | 4 | 5 | 6;
  text: string;
  order: number;
}

export interface HeadingsData {
  items: HeadingItem[];
  counts: Record<'h1' | 'h2' | 'h3' | 'h4' | 'h5' | 'h6', number>;
  emptyCount: number;
  /** Text values (normalized) appearing more than once */
  duplicates: string[];
  /** e.g. an H2 followed directly by an H4 -> { from: 2, to: 4, order } */
  skippedLevels: { from: number; to: number; order: number }[];
  startsWithH1: boolean;
}

export interface ListData {
  type: 'ul' | 'ol';
  items: string[];
}

export interface TableData {
  rows: number;
  columns: number;
  hasHeader: boolean;
  caption: string | null;
}

export interface ContentBlockStats {
  wordCount: number;
  textLength: number;
  paragraphs: string[];
  paragraphCount: number;
  lists: ListData[];
  tables: TableData[];
}

export interface ContentData {
  /** Cleaned main content as identified by Mozilla Readability (or a semantic fallback) */
  article: ContentBlockStats & {
    method: 'readability' | 'semantic' | 'body' | 'none';
    title: string | null;
    byline: string | null;
    excerpt: string | null;
    text: string;
  };
  /** Content of the whole page body as originally structured (nav, footer, etc. included) */
  page: ContentBlockStats;
  structure: {
    headingCount: number;
    sections: { heading: string; level: number; wordCount: number }[];
    /** words in main content per heading */
    wordsPerHeading: number | null;
  };
}

export interface ImageData {
  src: string;
  alt: string | null;
  /** true when alt attribute exists, even if empty (decorative) */
  hasAltAttribute: boolean;
  title: string | null;
  width: number | null;
  height: number | null;
  loading: string | null;
  format: string | null;
  dataSrc: string | null;
  srcset: { url: string; descriptor: string | null }[];
  inPicture: boolean;
}

export interface LinkData {
  href: string;
  anchorText: string;
  isInternal: boolean;
  target: string | null;
  rel: string[];
  isNofollow: boolean;
  /** Candidate for a broken link: empty/fragment/javascript: href or malformed URL. Not verified over HTTP. */
  brokenCandidate: boolean;
  brokenReason: string | null;
}

export interface LinksData {
  items: LinkData[];
  internalCount: number;
  externalCount: number;
  nofollowCount: number;
  brokenCandidateCount: number;
}

export interface StructuredData {
  jsonLd: unknown[];
  jsonLdParseErrors: number;
  schemaTypes: string[];
  openGraph: Record<string, string>;
  twitterCard: Record<string, string>;
}

export interface RedirectHop {
  url: string;
  status: number;
  location: string | null;
}

export interface TechnicalData {
  statusCode: number;
  redirectChain: RedirectHop[];
  contentType: string | null;
  htmlBytes: number;
}

export interface ExtractionCoverage {
  title: boolean;
  description: boolean;
  headings: boolean;
  images: boolean;
  links: boolean;
  mainContent: boolean;
  structuredData: boolean;
}

/** The normalized page record. This is the unit future agents consume. */
export interface ExtractedPage {
  schemaVersion: typeof SCHEMA_VERSION;
  requestedUrl: string;
  finalUrl: string;
  statusCode: number;
  fetchedAt: string;
  seo: SeoMeta;
  headings: HeadingsData;
  content: ContentData;
  images: ImageData[];
  links: LinksData;
  structuredData: StructuredData;
  technical: TechnicalData;
  /** Hash of the whole normalized extraction (SEO fields, headings, text, links, images). Detects any change. */
  contentHash: string;
  /** Hash of the main article text only. Used for duplicate-content detection. */
  textHash: string;
  coverage: ExtractionCoverage;
}

export interface ProviderUsage {
  provider: ProviderName;
  attempted: boolean;
  success: boolean;
  reason?: string;
  creditsUsed?: number;
}

/** What one provider returned for a scrape: lets callers see the raw fetch even when a rendering provider won. */
export interface ProviderAttempt {
  provider: ProviderName;
  status: ExtractionStatus;
  reasons: string[];
  mainWords: number;
  statusCode: number;
  finalUrl: string;
  contentType: string | null;
  xRobotsTag: string | null;
  redirectChain: RedirectHop[];
  htmlBytes: number;
  /** this provider's HTML; only present when the caller asked to keep it (SEO auditor) */
  html?: string;
}

export interface ScrapeResult {
  page: ExtractedPage;
  /** One entry per provider that returned a page (the winner and any earlier attempt). Additive; used by the SEO auditor. */
  attempts?: ProviderAttempt[];
  provider: ProviderName;
  status: ExtractionStatus;
  qualityReasons: string[];
  providerTrail: ProviderUsage[];
  /** Raw HTML, only retained when STORE_RAW_HTML=true */
  html?: string;
  estimatedCredits: number;
  estimatedCostUsd: number;
}

// ---------------- SEO audit contract ----------------

export type Severity = 'critical' | 'high' | 'medium' | 'low' | 'info';
export type CheckStatus = 'pass' | 'warn' | 'fail' | 'review' | 'not_evaluated';

export type CategoryId =
  | 'titleMeta'
  | 'headings'
  | 'content'
  | 'links'
  | 'images'
  | 'technical'
  | 'structuredData';

export interface CheckResult {
  id: string;
  category: CategoryId;
  title: string;
  status: CheckStatus;
  severity: Severity;
  pointsPossible: number;
  pointsAwarded: number;
  evidence: string;
  explanation: string;
  recommendation: string | null;
}

export interface CategoryScore {
  category: CategoryId;
  label: string;
  maxPoints: number;
  /** Points earned out of maxPoints, from applicable checks only (normalized) */
  score: number;
  applicable: boolean;
  checks: CheckResult[];
}

export interface AuditIssue {
  checkId: string;
  category: CategoryId;
  severity: Severity;
  message: string;
  evidence: string;
}

export interface Recommendation {
  checkId: string;
  severity: Severity;
  action: string;
}

export interface SeoAuditResult {
  schemaVersion: typeof SCHEMA_VERSION;
  scoreType: 'rankpilot_on_page_v1';
  /** Not Google's ranking score. A deterministic, rule-based on-page heuristic. */
  totalScore: number;
  categories: CategoryScore[];
  checks: CheckResult[];
  issues: AuditIssue[];
  recommendations: Recommendation[];
  offPage: { available: false; reason: string } | { available: true; data: unknown };
  semanticAnalysis: { available: false; reason: string };
  /** false when the page could not be read (e.g. JS-rendered shell): totalScore then describes the empty HTML, not the real page. */
  reliability: { reliable: boolean; reasons: string[] };
  auditedAt: string;
}

/** Cross-page information the scorer may use (duplicates etc). Optional. */
export interface SiteContext {
  duplicateTitleCount?: number;
  duplicateDescriptionCount?: number;
  duplicateContentCount?: number;
  /** Outcome of scraping this page; lets the scorer flag audits of unreadable pages as unreliable. */
  extraction?: { status: 'good' | 'thin' | 'failed'; reasons: string[] };
}

export interface CrawlConfig {
  maxPages: number;
  maxDepth: number;
  concurrency: number;
  requestTimeoutMs: number;
  retryAttempts: number;
  retryBaseDelayMs: number;
  minDelayMs: number;
  respectRobots: boolean;
  includeSubdomains: boolean;
  /** Skip URLs matching these regex sources */
  excludePatterns: string[];
}
