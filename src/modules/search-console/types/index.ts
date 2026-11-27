import { z } from 'zod';

export const syncBody = z.object({
  /** exactly as Search Console lists it, e.g. "sc-domain:example.com" or "https://www.example.com/" */
  siteUrl: z.string().trim().min(3).max(500),
  days: z.number().int().min(1).max(90).default(28),
});
export type SyncBody = z.infer<typeof syncBody>;

const oid = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
export const opportunitiesQuery = z.object({
  snapshotId: oid.optional(),
  siteUrl: z.string().trim().min(3).max(500).optional(),
  minImpressions: z.coerce.number().int().min(1).max(100000).default(50),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});
export const improveBody = z.object({
  snapshotId: oid,
  top: z.number().int().min(1).max(10).default(10),
  minImpressions: z.number().int().min(1).max(100000).default(50),
});
export const idParam = z.object({ id: oid });
