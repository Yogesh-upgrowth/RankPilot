import { z } from 'zod';
import { CATEGORIES, SEVERITIES } from '../types';

export const objectId = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
const bool = z.union([z.boolean(), z.enum(['true', 'false']).transform((v) => v === 'true')]);
const csv = <T extends string>(values: readonly [T, ...T[]]) =>
  z
    .string()
    .transform((s) => s.split(',').map((x) => x.trim()).filter(Boolean))
    .pipe(z.array(z.enum(values)));

export const validationIdParam = z.object({ validationId: objectId });
export const contentIdParam = z.object({ contentId: objectId });
export const jobIdParam = z.object({ jobId: objectId });
export const ruleIdParam = z.object({ ruleId: z.string().trim().min(1).max(60).regex(/^[a-z_]+\.[a-z_]+$/, 'Invalid rule id') });

export const scopeQuery = z.object({ projectId: objectId.optional() });
export const pageQuery = z.object({ page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(20) });

const options = z
  .object({
    /** Optional AI semantic review. Costs tokens and runs as a background job. Off by default. */
    aiSemantic: bool.default(false),
    /** Fetches internal link destinations to check they respond (SSRF-protected, bounded). Off by default. */
    linkCheck: bool.default(false),
    /** Also fetches external link destinations (only with linkCheck). */
    checkExternalLinks: bool.default(false),
  })
  .default({});

export const runBody = z
  .object({
    contentId: objectId,
    projectId: objectId.optional(),
    /** Content version number. Default: the content's current version. */
    version: z.number().int().min(0).optional(),
    versionId: objectId.optional(),
    options,
    /** Ignore an identical earlier run and create a new report. */
    force: z.boolean().default(false),
  })
  .refine((b) => b.version === undefined || b.versionId === undefined, 'Provide either version or versionId, not both');

export const revalidateBody = z
  .object({ projectId: objectId.optional(), options: options.optional() })
  .default({});

export const historyQuery = pageQuery.extend({ projectId: objectId.optional(), version: z.coerce.number().int().min(0).optional() });
export const latestQuery = z.object({ projectId: objectId.optional(), version: z.coerce.number().int().min(0).optional() });

export const issuesQuery = pageQuery.extend({
  projectId: objectId.optional(),
  severity: csv(SEVERITIES).optional(),
  category: csv(CATEGORIES).optional(),
  requiresHumanReview: bool.optional(),
  source: z.enum(['rule', 'ai']).optional(),
});

export const rulesQuery = pageQuery.extend({ projectId: objectId.optional(), category: z.enum(CATEGORIES).optional(), enabled: bool.optional() });

export const patchRuleBody = z
  .object({
    enabled: z.boolean().optional(),
    severity: z.enum(SEVERITIES).nullable().optional(),
    configuration: z.record(z.union([z.number(), z.string().max(200), z.boolean(), z.array(z.string().max(200)).max(100)])).optional(),
    /** Scope of the override. Omit for a global override that applies to every project. */
    projectId: objectId.nullable().optional(),
    /** Remove the override and return to the built-in default. */
    reset: z.boolean().optional(),
  })
  .refine((b) => b.reset === true || b.enabled !== undefined || b.severity !== undefined || b.configuration !== undefined, 'Provide enabled, severity, configuration or reset');
