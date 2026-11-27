import { z } from 'zod';
import { CONTENT_TYPES } from '../types';

export const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
const bool = z.union([z.boolean(), z.enum(['true', 'false']).transform((v) => v === 'true')]);

export const createBody = z
  .object({
    /** The only required field. "example.com/page" is accepted and treated as https. */
    url: z.string().trim().min(1).max(2048),
    targetKeyword: z.string().trim().max(200).optional(),
    targetAudience: z.string().trim().max(200).optional(),
    contentType: z.enum(CONTENT_TYPES).optional(),
    options: z
      .object({
        /** Ask a language model for the editorial checks. Off by default (costs tokens). */
        aiAssist: bool.optional(),
        /** Check where the page's links lead (bounded). Defaults to AUDIT_LINK_CHECK_ENABLED. */
        linkCheck: bool.optional(),
        /** Fetch Core Web Vitals from PageSpeed Insights. Defaults to AUDIT_PSI_ENABLED. */
        pageSpeed: bool.optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

export const idParam = z.object({ id: objectId });
export const listQuery = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  url: z.string().trim().max(200).optional(),
  status: z.enum(['queued', 'running', 'completed', 'failed']).optional(),
});
export const reportQuery = z.object({ format: z.enum(['json', 'markdown']).default('json') });
export const detailQuery = z.object({ includeReport: bool.default(false) });

/** Site-sample audit: one URL (pages chosen from the sitemap) or a list of URLs (audited as given). */
export const siteBody = z
  .object({
    url: z.string().trim().min(1).max(2048).optional(),
    urls: z.array(z.string().trim().min(1).max(2048)).min(1).max(10).optional(),
    /** pages to audit when one url is given */
    pages: z.coerce.number().int().min(1).max(10).optional(),
    targetKeyword: z.string().trim().max(200).optional(),
    targetAudience: z.string().trim().max(200).optional(),
    contentType: z.enum(CONTENT_TYPES).optional(),
    options: z.object({ aiAssist: bool.optional(), linkCheck: bool.optional(), pageSpeed: bool.optional() }).strict().optional(),
  })
  .strict()
  .refine((b) => !!b.url !== !!b.urls, { message: 'Provide either url or urls (not both)' });
