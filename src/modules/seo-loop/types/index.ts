import { z } from 'zod';

const oid = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');

export const upsertLoopBody = z.object({
  /** a Search Console property exactly as listed, e.g. "sc-domain:example.com" */
  siteUrl: z.string().trim().min(3).max(500),
  enabled: z.boolean().default(true),
  /** days between cycles */
  cadenceDays: z.number().int().min(1).max(60).default(7),
  autopilot: z
    .object({
      days: z.number().int().min(7).max(90).default(28),
      top: z.number().int().min(1).max(10).default(5),
      minImpressions: z.number().int().min(1).max(100000).default(15),
      useAi: z.boolean().default(false),
    })
    .default({}),
  /** where pull requests go; null = cycles stop at the change pack */
  github: z
    .object({ installationId: z.number().int().positive(), repo: z.string().min(3).max(201), base: z.string().min(1).max(100).optional() })
    .nullable()
    .default(null),
  /** merge title/description pull requests by themselves once the preview build passes (see engine/policy.ts) */
  autoMerge: z.boolean().default(false),
  /** open (and, with autoMerge, merge) a revert for pages measured worse */
  autoRevert: z.boolean().default(true),
  impactWindowDays: z.number().int().min(7).max(28).default(28),
  /** a check whose name contains this must pass before an automatic merge */
  requiredCheck: z.string().trim().min(2).max(60).default('vercel'),
  /** open the preview deployment and check every changed page before an automatic merge */
  previewCheck: z.boolean().default(true),
  /** keep the URL inventory, the opportunity backlog and page quality up to date on a schedule */
  discovery: z.boolean().default(true),
});
export type UpsertLoopBody = z.infer<typeof upsertLoopBody>;

export const idParam = z.object({ id: oid });
export const cycleParam = z.object({ cycleId: oid });

export const CYCLE_STAGES = ['autopilot', 'handoff', 'publish', 'merge', 'track', 'measure', 'revert', 'done'] as const;
export type CycleStage = (typeof CYCLE_STAGES)[number];

export const STAGE_LABELS: Record<CycleStage, string> = {
  autopilot: 'Autopilot on the weakest pages',
  handoff: 'Change pack',
  publish: 'Pull request',
  merge: 'Merge',
  track: 'Start impact tracking',
  measure: 'Measure in Search Console',
  revert: 'Revert pages that got worse',
  done: 'Done',
};
