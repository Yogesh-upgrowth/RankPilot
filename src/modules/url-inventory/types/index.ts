import { z } from 'zod';

export const discoverBody = z.object({
  /** a Search Console property exactly as listed, e.g. "sc-domain:example.com" or "https://www.example.com/" */
  siteUrl: z.string().trim().min(3).max(500),
  /** an extra sitemap to read, besides the ones Search Console lists and /sitemap.xml */
  sitemapUrl: z.string().trim().url().max(500).optional(),
  /** most URLs collected */
  maxUrls: z.number().int().min(1).max(5000).default(1000),
  /** most URLs sent to Google URL Inspection (the daily quota is about 2000 per property) */
  maxInspect: z.number().int().min(0).max(2000).default(150),
});
export type DiscoverBody = z.infer<typeof discoverBody>;

export const siteQuery = z.object({ siteUrl: z.string().trim().min(3).max(500) });
export const sitePagesQuery = z.object({
  siteUrl: z.string().trim().min(3).max(500),
  bucket: z.enum(['A', 'B', 'C', 'D', 'unknown']).optional(),
  template: z.string().trim().max(300).optional(),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export const siteRefreshBody = z.object({ siteUrl: z.string().trim().min(3).max(500) });

export const idParam = z.object({ id: z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id') });
export const listQuery = z.object({ bucket: z.enum(['A', 'B', 'C', 'D', 'unknown']).optional() });

/**
 * A: indexed and getting impressions. B: indexed, no impressions. C: not indexed, a technical cause.
 * D: not indexed, Google chose not to (quality). unknown: not inspected, no impressions.
 */
export type Bucket = 'A' | 'B' | 'C' | 'D' | 'unknown';
export type UrlSource = 'sitemap' | 'search_console';

export interface InventoryUrl {
  url: string;
  sources: UrlSource[];
  impressions: number;
  clicks: number;
  inspected: boolean;
  indexed: boolean | null;
  coverageState: string | null;
  googleCanonical: string | null;
  lastCrawlTime: string | null;
  bucket: Bucket;
  reason: string;
  action: string;
}
