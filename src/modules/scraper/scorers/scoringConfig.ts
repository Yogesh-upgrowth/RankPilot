import type { CategoryId } from '../types';

/** All thresholds and weights live here so rules can be tuned without touching scoring logic. */
export interface ScoringConfig {
  weights: Record<CategoryId, number>;
  title: { minLength: number; maxLength: number; softMin: number; softMax: number };
  description: { minLength: number; maxLength: number; softMin: number; softMax: number };
  content: {
    thinWords: number;
    criticalThinWords: number;
    minAvgParagraphWords: number;
    maxAvgParagraphWords: number;
    minParagraphs: number;
    maxWordsPerHeadingSection: number;
  };
  links: { maxLinks: number; maxNofollowInternalRatio: number; genericAnchors: string[] };
  images: { lazyLoadAfter: number; minModernFormatRatio: number };
  technical: { maxRedirects: number };
}

export const DEFAULT_SCORING_CONFIG: ScoringConfig = {
  weights: { titleMeta: 15, headings: 15, content: 25, links: 15, images: 10, technical: 15, structuredData: 5 },
  title: { minLength: 30, maxLength: 60, softMin: 20, softMax: 70 },
  description: { minLength: 70, maxLength: 160, softMin: 50, softMax: 180 },
  content: {
    thinWords: 300,
    criticalThinWords: 100,
    minAvgParagraphWords: 10,
    maxAvgParagraphWords: 150,
    minParagraphs: 3,
    maxWordsPerHeadingSection: 600,
  },
  links: {
    maxLinks: 300,
    maxNofollowInternalRatio: 0.2,
    genericAnchors: ['click here', 'here', 'read more', 'more', 'learn more', 'link', 'this', 'click'],
  },
  images: { lazyLoadAfter: 2, minModernFormatRatio: 0.5 },
  technical: { maxRedirects: 1 },
};

export type DeepPartial<T> = { [K in keyof T]?: T[K] extends object ? (T[K] extends any[] ? T[K] : DeepPartial<T[K]>) : T[K] };

export function mergeScoringConfig(overrides?: DeepPartial<ScoringConfig>): ScoringConfig {
  if (!overrides) return DEFAULT_SCORING_CONFIG;
  const out: any = structuredClone(DEFAULT_SCORING_CONFIG);
  for (const [k, v] of Object.entries(overrides)) {
    out[k] = v && typeof v === 'object' && !Array.isArray(v) ? { ...out[k], ...v } : v;
  }
  return out;
}
