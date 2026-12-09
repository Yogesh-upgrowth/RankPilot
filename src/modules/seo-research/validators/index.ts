import { z } from 'zod';
import { config } from '../../../config';
import { normalizeDomain } from '../utils/text';

const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
export const researchIdParam = z.object({ researchId: objectId });
export const researchJobParam = z.object({ jobId: objectId });
export const keywordParams = z.object({ researchId: objectId, keywordId: objectId });

const domain = z
  .string()
  .trim()
  .min(3)
  .max(253)
  .transform((d, ctx) => {
    const n = normalizeDomain(d);
    if (!n) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: `"${d}" is not a valid domain` });
      return z.NEVER;
    }
    return n;
  });

const keyword = z.string().trim().min(2).max(120);

export const targetSchema = z
  .object({
    country: z.string().trim().length(2).transform((c) => c.toUpperCase()).default('US'),
    language: z.string().trim().min(2).max(5).transform((l) => l.toLowerCase()).default('en'),
    location: z.string().trim().min(2).max(120).optional(),
  })
  .default({});

const cap = (n: number, ceiling: number) => Math.min(n, ceiling);

export const settingsSchema = z
  .object({
    maxKeywords: z.number().int().min(1).max(Math.max(1, config.research.maxKeywords)).default(cap(200, Math.max(1, config.research.maxKeywords))),
    maxSerpRequests: z.number().int().min(0).max(config.research.maxSerpRequests).default(cap(20, config.research.maxSerpRequests)),
    serpDepth: z.number().int().min(3).max(100).default(10),
    includeCompetitors: z.boolean().default(true),
    includeContentGaps: z.boolean().default(true),
    includeKeywordClustering: z.boolean().default(true),
    includeSiteKeywords: z.boolean().default(true),
    fetchCompetitorPages: z.boolean().default(config.research.fetchCompetitorPages),
    useSearchConsole: z.boolean().default(false),
    clusterSimilarityThreshold: z.number().min(0.1).max(1).default(0.7),
    mappingMinScore: z.number().min(0.05).max(1).default(0.35),
    mappingStrongScore: z.number().min(0.1).max(1).default(0.7),
  })
  .default({})
  .refine((s) => s.mappingStrongScore > s.mappingMinScore, { message: 'mappingStrongScore must be greater than mappingMinScore', path: ['mappingStrongScore'] });

/** Everything except projectId is optional: research can be started from a crawl project alone. */
export const startResearchBody = z.object({
  projectId: objectId,
  target: targetSchema,
  seedKeywords: z.array(keyword).max(50).default([]),
  competitors: z.array(domain).max(10).default([]),
  businessDescription: z.string().trim().max(1000).optional(),
  industry: z.string().trim().max(120).optional(),
  settings: settingsSchema,
});

export const paging = {
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
};

const intent = z.enum(['informational', 'navigational', 'commercial', 'transactional', 'local', 'uncertain']);
const priority = z.enum(['high', 'medium', 'low']);

export const keywordsQuery = z.object({
  ...paging,
  search: z.string().trim().max(100).optional(),
  intent: intent.optional(),
  priority: priority.optional(),
  clusterId: objectId.optional(),
  hasMetrics: z.enum(['true', 'false']).optional(),
  sort: z.enum(['opportunity', 'volume', 'difficulty', 'keyword']).default('opportunity'),
  order: z.enum(['asc', 'desc']).default('desc'),
});

const gapType = z.enum(['missing_keyword', 'under_optimized_page', 'missing_subtopic', 'missing_question', 'new_content', 'cannibalization']);
export const opportunitiesQuery = z.object({ ...paging, type: gapType.optional(), priority: priority.optional(), status: z.enum(['open', 'dismissed', 'done']).optional() });
export const contentGapsQuery = z.object({ ...paging, type: gapType.optional(), priority: priority.optional() });
export const listQuery = z.object({ ...paging });
export const clustersQuery = z.object({ ...paging, intent: intent.optional() });
export const mappingQuery = z.object({ ...paging, search: z.string().trim().max(100).optional() });
export const outputQuery = z.object({ maxKeywords: z.coerce.number().int().min(1).max(5000).default(1000) });

// ------------------------------------------------------------------ keyword volumes (free chain)
const market = { country: z.string().trim().length(2).transform((c) => c.toUpperCase()).default('IN'), language: z.string().trim().min(2).max(5).transform((l) => l.toLowerCase()).default('en') };
/** A keyword export as text (Keyword Planner, Semrush, Ahrefs, ...). Large files are sent in parts by the UI. */
export const volumeImportBody = z.object({ csv: z.string().min(1).max(900_000), tool: z.string().trim().max(40).regex(/^[a-z0-9_ -]+$/i).optional(), ...market });
/** fetch=true asks the free services for keywords with no stored volume (spends their free allowance); otherwise stored figures only. */
export const volumeLookupBody = z.object({ keywords: z.array(keyword).min(1).max(500), fetch: z.boolean().default(false), ...market });
export const keywordIdeasBody = z.object({ seeds: z.array(keyword).min(1).max(10), limit: z.number().int().min(1).max(300).default(100), volumes: z.boolean().default(true), ...market });
