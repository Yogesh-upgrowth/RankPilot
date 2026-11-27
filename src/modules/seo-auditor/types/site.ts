/** Types for the site-sample audit: several pages of one site audited together with a combined summary. */
import type { ImprovementOpportunity, RuleSourceRef, Severity } from './index';

export type PageSource = 'start' | 'sitemap' | 'homepage_links' | 'provided';
export type SelectionMethod = 'single' | 'provided' | 'sitemap' | 'homepage_links' | 'start_only';

export interface SiteSelection {
  method: SelectionMethod;
  /** the sitemap the pages were taken from, if any */
  sitemapUrl: string | null;
  /** how many same-site page candidates were available before choosing */
  candidatesConsidered: number;
  /** plain-language account of what happened (never silent about falling back) */
  note: string;
}

export interface SitePage {
  url: string;
  source: PageSource;
  auditId: string | null;
  /** set when the page could not even be queued (for example an unsafe address) */
  error?: string;
}

export interface SitePageRow {
  auditId: string;
  url: string;
  finalUrl: string | null;
  title: string | null;
  status: 'completed' | 'failed' | 'running' | 'queued';
  httpStatus: number | null;
  seoScore: number | null;
  aioScore: number | null;
  rating: string | null;
  coveragePct: number | null;
  failed: number;
  warnings: number;
  /** why there is no score, when there is none */
  note: string | null;
}

export interface RepeatedIssue {
  ruleId: string;
  ruleName: string;
  severity: Severity;
  /** worst status seen across pages */
  status: 'failed' | 'warning';
  pages: number;
  of: number;
  urls: string[];
  recommendation: string | null;
  source: RuleSourceRef;
}

export interface CrossPageFinding {
  id: 'duplicate_title' | 'duplicate_meta_description' | 'duplicate_h1' | 'shared_canonical' | 'near_duplicate_content';
  severity: Severity;
  value: string;
  urls: string[];
  explanation: string;
  source: RuleSourceRef;
}

export interface SiteSummary {
  pagesRequested: number;
  pagesCompleted: number;
  pagesFailed: number;
  pagesScored: number;
  /** mean overall SEO score of the pages that were scored (null when none were) */
  averageSeoScore: number | null;
  averageAioScore: number | null;
  lowest: { auditId: string; url: string; seoScore: number } | null;
  highest: { auditId: string; url: string; seoScore: number } | null;
  /** highest minus lowest scored page */
  spread: number | null;
  rows: SitePageRow[];
  repeatedIssues: RepeatedIssue[];
  crossPage: CrossPageFinding[];
  /** the site-level to-do list built from the audited pages (indexing blockers, near-duplicates, thin and weakly linked pages, broken links) */
  opportunities: ImprovementOpportunity[];
  weakest: { auditId: string; url: string; seoScore: number }[];
  notes: string[];
}
