import { z } from 'zod';
import { config } from '../../../config';

const httpUrl = z
  .string()
  .trim()
  .url()
  .refine((u) => /^https?:\/\//i.test(u), 'Only http and https URLs are allowed');

/** Per-request overrides. Values are clamped to the server-side limits from the environment. */
export const crawlOptionsSchema = z
  .object({
    maxPages: z.number().int().min(1).max(config.crawl.maxPages).default(config.crawl.maxPages),
    maxDepth: z.number().int().min(0).max(20).default(config.crawl.maxDepth),
    concurrency: z.number().int().min(1).max(10).default(config.crawl.concurrency),
    requestTimeoutMs: z.number().int().min(1000).max(60000).default(config.crawl.requestTimeoutMs),
    retryAttempts: z.number().int().min(0).max(5).default(config.crawl.retryAttempts),
    retryBaseDelayMs: z.number().int().min(0).max(10000).default(config.crawl.retryBaseDelayMs),
    minDelayMs: z.number().int().min(0).max(10000).default(config.crawl.minDelayMs),
    respectRobots: z.boolean().default(config.crawl.respectRobots),
    includeSubdomains: z.boolean().default(false),
    excludePatterns: z.array(z.string().max(200)).max(50).default([]),
  })
  .default({});

export const crawlUrlBody = z.object({ url: httpUrl, options: crawlOptionsSchema });

export const crawlDomainBody = z.object({
  domain: z
    .string()
    .trim()
    .min(3)
    .transform((d) => (/^https?:\/\//i.test(d) ? d : `https://${d}`))
    .pipe(httpUrl),
  projectName: z.string().trim().min(1).max(120).optional(),
  options: crawlOptionsSchema,
});

export const crawlSitemapBody = z.object({
  sitemapUrl: httpUrl,
  projectName: z.string().trim().min(1).max(120).optional(),
  followLinks: z.boolean().default(false),
  options: crawlOptionsSchema,
});

export const crawlUrlsBody = z.object({
  urls: z.array(httpUrl).min(1).max(1000),
  projectName: z.string().trim().min(1).max(120).optional(),
  options: crawlOptionsSchema,
});

const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
export const idParam = (name: string) => z.object({ [name]: objectId });

export const paginationQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(['good', 'thin', 'failed']).optional(),
});

export type CrawlOptionsInput = z.infer<typeof crawlOptionsSchema>;
