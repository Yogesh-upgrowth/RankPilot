import { z } from 'zod';

const oid = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
export const createImpactBody = z.object({
  handoffId: oid,
  siteUrl: z.string().min(1).max(300),
  publishedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}/, 'Use an ISO date, e.g. 2026-11-20').optional(),
  windowDays: z.number().int().min(7).max(28).default(28),
  /** track only these changes (a loop cycle tracks the changes its own pull request published) */
  changeIds: z.array(z.string().min(1).max(40)).max(500).optional(),
});
export type CreateImpactBody = z.infer<typeof createImpactBody>;
export const idParam = z.object({ id: oid });
export const listQuery = z.object({ handoffId: oid.optional(), page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(20) });
export const reportQuery = z.object({ format: z.enum(['json', 'markdown']).default('json') });

export interface Metrics { clicks: number; impressions: number; ctr: number; position: number }
export type ImpactVerdict = 'improved' | 'worse' | 'no clear change' | 'too little data';
export interface PageImpact {
  pageUrl: string;
  changes: Array<{ changeId: string; type: string }>;
  baseline: Metrics;
  after: Metrics | null;
  delta: { clicks: number; impressions: number; ctrPercentagePoints: number; position: number } | null;
  verdict: ImpactVerdict | null;
  explanation: string | null;
}
export const MIN_IMPRESSIONS = 30;
export const CAVEAT = 'This is an observation, not proof of cause. Seasonality, other site changes, Google updates and normal ranking movement can all change clicks and impressions. RankPilot does not claim the published changes caused the difference.';
