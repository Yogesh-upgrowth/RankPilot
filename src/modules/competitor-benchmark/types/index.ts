import { z } from 'zod';
import { CONTENT_TYPES } from '../../seo-auditor/types';
import type { ResultFormat } from '../../seo-research/analyzers/serpAnalyzer';

/**
 * Competitor benchmark: for each audited page, the pages ranking on Google for its keyword (and any URLs the user pasted),
 * read and compared with the page before Agent 2 recommends anything. Additive changes keep 1.x.
 */
export const BENCHMARK_SCHEMA_VERSION = '1.0';

export interface Market {
  /** ISO 3166 alpha-2, e.g. IN */
  country: string;
  /** e.g. en */
  language: string;
  /** a city or region passed to the results service (DataForSEO location_name, Serper/SerpAPI location); null = the whole country */
  location: string | null;
}

export type KeywordSource = 'user' | 'search_console' | 'title' | 'h1';
export type FetchStatus = 'ok' | 'blocked' | 'robots_disallowed' | 'not_html' | 'failed' | 'skipped_budget' | 'pending';
export type PageType = 'category' | 'article' | 'product' | 'home' | 'other';

/** What was read from one page. Built the same way for our page and for competitors, so the comparison is like for like. */
export interface PageProfile {
  title: string | null;
  metaDescription: string | null;
  h1: string | null;
  /** H2/H3 headings after boilerplate and listing-card repeats are removed (capped) */
  outline: { level: 2 | 3; text: string }[];
  wordCount: number | null;
  /** content images (tiny, SVG, data: and logo/icon images are not counted) */
  images: number | null;
  /** tables with at least 3 rows and 2 columns */
  tables: number | null;
  lists: number | null;
  faq: { present: boolean; via: ('FAQPage' | 'heading' | 'questions')[]; questions: string[] };
  /** top-level JSON-LD types from a whitelist (nested Offer/ListItem/Question are not counted) */
  schemaTypes: string[];
  /** ItemList numberOfItems or itemListElement length, when the page declares one */
  itemCount: number | null;
  /** headings dropped as repeated listing cards (six or more near-identical headings): a sign of a listing page */
  repeatedHeadings: number;
}

/** A page to read and compare: a Google result or a URL the user pasted. */
export interface CompetitorTarget {
  url: string;
  domain: string;
  source: 'serp' | 'user';
  alsoAddedByUser: boolean;
  position: number | null;
  serpTitle: string | null;
  serpSnippet: string | null;
  format: ResultFormat | null;
}

export interface FetchOutcome {
  status: FetchStatus;
  detail: string | null;
  provider: 'fetch' | 'firecrawl' | null;
  httpStatus: number | null;
  fetchedAt: string | null;
  cached: boolean;
}

export interface CompetitorEntry {
  url: string;
  finalUrl: string | null;
  domain: string;
  source: 'serp' | 'user';
  /** a SERP result the user also pasted */
  alsoAddedByUser: boolean;
  /** organic position in the checked results; null for a pasted URL that is not in them */
  position: number | null;
  serpTitle: string | null;
  serpSnippet: string | null;
  format: ResultFormat | null;
  fetch: FetchOutcome;
  /** null when the page could not be read: it is then compared on its Google title and snippet only, never structurally */
  profile: PageProfile | null;
}

export interface OwnEntry {
  url: string;
  profile: PageProfile | null;
  /** fetched with the same reader as the competitors, or (if that failed) taken from the stored audit */
  basis: 'fetched' | 'audit_snapshot';
  fetch: FetchOutcome | null;
}

/** the service that returned the Google results: DataForSEO (paid) or one of the free search chain (SERP_CHAIN) */
export type SerpService = 'dataforseo' | 'serper' | 'serpapi' | 'searxng';
export const SERP_SERVICE_LABEL: Record<SerpService, string> = { dataforseo: 'DataForSEO', serper: 'Serper', serpapi: 'SerpAPI', searxng: 'SearXNG' };

export interface SerpSummary {
  keyword: string;
  market: Market;
  provider: SerpService;
  retrievedAt: string;
  cached: boolean;
  checkUrl: string | null;
  /** every organic result parsed, up to the requested depth (10 by default) */
  organic: { position: number; url: string; domain: string; title: string; snippet: string | null; format: ResultFormat }[];
  ownPosition: number | null;
  ownRankedUrl: string | null;
  ownNote: string;
  featuredSnippet: { url: string; title: string; text: string | null } | null;
  peopleAlsoAsk: string[];
  relatedSearches: string[];
  features: string[];
  formats: Partial<Record<ResultFormat, number>>;
  dominantFormat: ResultFormat | null;
}

export type FindingKind = 'subtopic' | 'questions' | 'faq' | 'schema' | 'depth' | 'table' | 'images' | 'title_keyword' | 'h1_keyword' | 'items' | 'format';
export type Strength = 'strong' | 'moderate' | 'weak';

export interface Citation {
  url: string;
  domain: string;
  position: number | null;
  source: 'serp' | 'user';
  /** what was seen on that page, verbatim where it is text: a heading, "FAQPage in JSON-LD", "1,850 words" */
  observed: string;
}

export interface GapFinding {
  /** stable within a page, e.g. "subtopic:price-trend" */
  id: string;
  kind: FindingKind;
  label: string;
  summary: string;
  coverage: { count: number; of: number; includesTop1: boolean; onlyUserUrls: boolean };
  own: { status: 'missing' | 'partial'; observed: string };
  citations: Citation[];
  suggestedHeading: string | null;
  points: string[];
  strength: Strength;
  /** the engine's own assessment, not a probability */
  confidence: number;
}

export interface BenchmarkPage {
  auditId: string;
  url: string;
  keyword: string | null;
  keywordSource: KeywordSource | null;
  keywordBasis: string;
  keywordAlternatives: { keyword: string; source: KeywordSource; impressions?: number }[];
  contentType: string | null;
  pageType: { type: PageType; inferred: boolean; basis: string };
  status: 'pending' | 'running' | 'done' | 'failed' | 'skipped';
  stage: string | null;
  serp: SerpSummary | null;
  serpError: string | null;
  own: OwnEntry | null;
  competitors: CompetitorEntry[];
  gaps: GapFinding[];
  limitations: string[];
  error: { code: string; message: string } | null;
}

// ---------------------------------------------------------------- requests
const objectId = z.string().regex(/^[a-f\d]{24}$/i);

export const marketSchema = z
  .object({
    country: z.string().trim().regex(/^[A-Za-z]{2}$/).transform((s) => s.toUpperCase()),
    language: z.string().trim().regex(/^[a-z]{2}(?:-[A-Za-z]{2})?$/),
    location: z.string().trim().regex(/^[\p{L}\d ,.'-]{2,120}$/u).nullish().transform((s) => s ?? null),
  })
  .strict();

export const startBenchmarkBody = z
  .object({
    auditId: objectId.optional(),
    siteAuditId: objectId.optional(),
    /** page mode: the keyword to check (empty = chosen automatically) */
    keyword: z.string().trim().max(160).optional(),
    /** per page keywords (site mode) */
    keywords: z.array(z.object({ url: z.string().trim().max(2000), keyword: z.string().trim().min(1).max(160) }).strict()).max(10).optional(),
    /** competitor pages to compare alongside the Google results (page mode) */
    competitorUrls: z.array(z.string().trim().min(1).max(2000)).max(10).optional(),
    contentType: z.enum(CONTENT_TYPES).optional(),
    market: marketSchema.optional(),
    /** pages planned from Search Console: their keyword is the page's top query in this snapshot */
    gscSnapshotId: objectId.optional(),
    /** run again even if an identical run finished recently */
    refresh: z.boolean().default(false),
  })
  .strict()
  .refine((b) => !!b.auditId !== !!b.siteAuditId, { message: 'Provide exactly one of auditId or siteAuditId.' });
export type StartBenchmarkBody = z.infer<typeof startBenchmarkBody>;

export const suggestKeywordBody = z.object({ url: z.string().trim().min(1).max(2000), gscSnapshotId: objectId.optional() }).strict();
export type SuggestKeywordBody = z.infer<typeof suggestKeywordBody>;

export const benchmarkIdParam = z.object({ id: objectId });
