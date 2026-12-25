import { z } from 'zod';
import { CHANGE_TYPES } from '../../page-draft-generator/types';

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
  /** work on exactly these pages instead of picking them from Search Console (a campaign's chosen pages) */
  urls: z.array(z.string().trim().url().max(2000)).min(1).max(50).optional(),
  /** accept only these kinds of drafted change; the rest stay for a person (a campaign's switches) */
  changeTypes: z.array(z.enum(CHANGE_TYPES)).min(1).optional(),
  /** the campaign this run belongs to, if any */
  campaignId: z.string().regex(/^[a-f\d]{24}$/i).optional(),
  /** what the top Google results do, as wording guidance for the drafts (a campaign's findings) */
  competitorBrief: z.string().trim().max(4000).optional(),
  /** what is trending for the topic: adds recommendations (title, description, answers) even to pages the audit finds nothing wrong with */
  trendFocus: z.object({ topic: z.string().trim().min(1).max(200), phrases: z.array(z.string().trim().min(1).max(200)).max(10).default([]), questions: z.array(z.string().trim().min(1).max(300)).max(10).default([]) }).optional(),
  /** what each page needs, from the expert's study: its own searches, questions and missing parts; `reword` when people see it in Google and do not choose it */
  pageFocus: z
    .array(z.object({ url: z.string().url().max(2000), name: z.string().max(300).default(''), why: z.string().max(1000).default(''), query: z.string().max(300).nullable().default(null), searches: z.array(z.string().max(300)).max(10).default([]), questions: z.array(z.string().max(300)).max(10).default([]), add: z.array(z.string().max(300)).max(10).default([]), reword: z.boolean().optional() }))
    .max(100)
    .optional(),
  /** drop changes that state or alter a price, RERA detail, distance, return or date */
  leaveSensitiveAlone: z.boolean().optional(),
});
export type AutopilotBody = z.infer<typeof autopilotBody>;
export type TrendFocus = NonNullable<AutopilotBody['trendFocus']>;
export type PageFocus = NonNullable<AutopilotBody['pageFocus']>[number];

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
