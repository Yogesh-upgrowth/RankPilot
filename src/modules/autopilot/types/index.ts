import { z } from 'zod';

export const autopilotBody = z.object({
  /** a Search Console property exactly as listed, e.g. "sc-domain:example.com" or "https://www.example.com/" */
  siteUrl: z.string().trim().min(3).max(500),
  days: z.number().int().min(1).max(90).default(90),
  top: z.number().int().min(1).max(10).default(5),
  useAi: z.boolean().default(false),
  autoApprove: z.boolean().default(true),
  minImpressions: z.number().int().min(1).max(100000).default(15),
  /** pages left out of the ranking (the closed loop passes pages whose last change is still being measured) */
  excludeUrls: z.array(z.string().trim().min(1).max(2000)).max(1000).optional(),
  /** the closed-loop cycle this run belongs to, if any */
  cycleId: z.string().regex(/^[a-f\d]{24}$/i).optional(),
});
export type AutopilotBody = z.infer<typeof autopilotBody>;

export const idParam = z.object({ id: z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id') });

export const STEP_NAMES = ['sync_gsc', 'rank_pages', 'audit_pages', 'plan', 'approve', 'draft', 'accept', 'reaudit'] as const;
export type StepName = (typeof STEP_NAMES)[number];
export const STEP_LABELS: Record<StepName, string> = {
  sync_gsc: 'Read Search Console data',
  rank_pages: 'Find the pages with the most to gain',
  audit_pages: 'Audit those pages (Agent 1)',
  plan: 'Build the improvement plan (Agent 2)',
  approve: 'Approve draftable recommendations',
  draft: 'Draft the changes (Module 3)',
  accept: 'Accept drafted changes',
  reaudit: 'Re-audit the drafted pages (Module 4)',
};
export type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped';
export interface Step {
  name: StepName;
  label: string;
  status: StepStatus;
  detail: string | null;
  startedAt: string | null;
  finishedAt: string | null;
}

export interface WeakPage {
  url: string;
  reasons: string[];
  score: number | null;
  impressions: number;
  clicks: number;
  position: number;
  rank: number;
  whyWeak: string;
}

export type RunStatus = 'queued' | 'running' | 'completed' | 'failed';
