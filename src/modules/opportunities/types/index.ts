import { z } from 'zod';

const oid = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
export const KINDS = ['new_page', 'technical', 'indexing', 'no_impressions', 'content_quality'] as const;

export const listQuery = z.object({
  siteUrl: z.string().trim().min(3).max(500),
  kind: z.enum(KINDS).optional(),
  status: z.enum(['open', 'accepted', 'in_review', 'live', 'dismissed', 'resolved', 'active', 'all']).default('active'),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});
export type ListQuery = z.infer<typeof listQuery>;

export const refreshBody = z.object({ siteUrl: z.string().trim().min(3).max(500) });
export const idParam = z.object({ id: oid });
export const decisionBody = z.object({ decision: z.enum(['accepted', 'dismissed', 'open']), note: z.string().trim().max(500).optional() });
export const publishBody = z.object({
  siteUrl: z.string().trim().min(3).max(500),
  /** accepted new-page opportunities to publish; default: every accepted one */
  ids: z.array(oid).min(1).max(10).optional(),
  dryRun: z.boolean().default(true),
});
export type PublishBody = z.infer<typeof publishBody>;
