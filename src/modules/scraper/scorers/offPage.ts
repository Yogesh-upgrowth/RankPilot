/**
 * Off-page SEO contracts. No implementation calls a paid API in Module 1 and nothing here invents metrics.
 * Unavailable data is represented as `{ available: false }`, never as zero.
 */

export type Availability<T> = { available: true; data: T; source: string; fetchedAt: string } | { available: false; reason: string };

export interface BacklinkSummary {
  backlinkCount: number;
  referringDomains: number;
}

export interface DomainAuthority {
  /** Provider-specific scale (e.g. Moz DA 0-100, Ahrefs DR 0-100). Do not compare across providers. */
  metric: string;
  value: number;
}

export interface BrandMentions {
  mentionCount: number;
  period: string;
}

export interface CompetitorBacklinks {
  competitorDomain: string;
  backlinkCount: number;
  referringDomains: number;
  sharedReferringDomains?: number;
}

/** Implement per vendor (Ahrefs, Moz, DataForSEO). Every method must return `available: false` rather than throw on missing data. */
export interface OffPageProvider {
  readonly name: string;
  getBacklinkSummary(url: string): Promise<Availability<BacklinkSummary>>;
  getDomainAuthority(domain: string): Promise<Availability<DomainAuthority>>;
  getBrandMentions(brand: string): Promise<Availability<BrandMentions>>;
  getCompetitorBacklinks(domain: string, competitors: string[]): Promise<Availability<CompetitorBacklinks[]>>;
}

/** Default: nothing configured, everything unavailable. */
export class NullOffPageProvider implements OffPageProvider {
  readonly name = 'none';
  private readonly reason = 'No off-page provider configured';
  private unavailable<T>(): Availability<T> {
    return { available: false, reason: this.reason };
  }
  async getBacklinkSummary() { return this.unavailable<BacklinkSummary>(); }
  async getDomainAuthority() { return this.unavailable<DomainAuthority>(); }
  async getBrandMentions() { return this.unavailable<BrandMentions>(); }
  async getCompetitorBacklinks() { return this.unavailable<CompetitorBacklinks[]>(); }
}

export interface CombinedScore {
  onPage: number;
  offPage: number | null;
  /** null until a reliable off-page score exists. On-page and off-page scores are never silently blended. */
  combined: number | null;
  reason?: string;
}

/**
 * Future combined score. `offPageWeight` is the share (0-1) given to off-page when available.
 * With no off-page score the combined score is null (not the on-page score and not a zero-padded value).
 */
export function combineScores(onPage: number, offPage: number | null, offPageWeight = 0.3): CombinedScore {
  if (offPage === null) return { onPage, offPage: null, combined: null, reason: 'Off-page data unavailable' };
  return { onPage, offPage, combined: Math.round(onPage * (1 - offPageWeight) + offPage * offPageWeight) };
}

/** Future AI integration point for semantic relevance / search-intent analysis. Not implemented in Module 1. */
export interface SemanticAnalyzer {
  analyze(input: { url: string; title: string | null; headings: string[]; mainText: string; targetKeyword?: string }): Promise<
    Availability<{ relevanceScore: number; intentMatch: string; notes: string[] }>
  >;
}
