import { z } from 'zod';

export const ENGINE_VERSION = '1.0.0';

const oid = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');

export const createHandoffBody = z.object({ reauditId: oid, onlyVerified: z.boolean().default(false) });
export type CreateHandoffBody = z.infer<typeof createHandoffBody>;
export const idParam = z.object({ id: oid });
export const changeParams = z.object({ id: oid, changeId: z.string().min(1).max(40) });
export const decisionBody = z.object({ decision: z.enum(['ready', 'published', 'skipped']), note: z.string().max(500).optional() });
export type DecisionBody = z.infer<typeof decisionBody>;
export const listQuery = z.object({ reauditId: oid.optional(), page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(20) });
export const reportQuery = z.object({ format: z.enum(['json', 'markdown', 'html']).default('json') });

export type VerdictStatus = 'verified' | 'unverified' | 'worse';
export type Decision = 'pending' | 'ready' | 'published' | 'skipped';

export interface HandoffVerdict {
  outcome: string;
  status: VerdictStatus;
  /** plain-words reason (for unverified and worse) or what the audit rules showed (for verified) */
  explanation: string;
  doNotPublish: boolean;
}

export interface HandoffChange {
  changeId: string;
  recommendationId: string;
  type: string;
  before: string | null;
  after: string;
  target: string | null;
  placement: string | null;
  verdict: HandoffVerdict;
  instructions: string;
  /** ready HTML for the change, or null when there is nothing to paste (e.g. a link that could not be read) */
  html: string | null;
  decision: Decision;
  note: string | null;
  decidedAt: string | null;
  /** who wrote the text: RankPilot's rules ("deterministic") or the AI model */
  origin?: 'deterministic' | 'ai';
  /** what the text rests on: a quote from the page, or where the text came from */
  basis?: string | null;
  /** what people type to find the page: the evidence for this wording */
  searches?: string[];
  /**
   * Sensitive claims in `after` (prices, RERA numbers or status, distances, returns, possession dates). A change with any
   * is never published by the closed loop until a person approves it (see src/modules/approvals).
   */
  claims?: { kind: string; text: string; vague: boolean }[];
}

export interface HandoffRecommendation {
  recommendationId: string;
  title: string;
  changeIds: string[];
  verdict: HandoffVerdict;
  /** set only when the user marked every change of this recommendation as published; RankPilot never publishes */
  userMarkedPublished: boolean;
}

export interface NeedsAPersonItem {
  changeId: string;
  recommendationId: string;
  type: 'developer_task' | 'add_visual_spec';
  pageUrl: string;
  text: string;
  target: string | null;
  decision: Decision;
  note: string | null;
  decidedAt: string | null;
}

export interface HandoffPage {
  pageUrl: string;
  scores: { before: { seo: number | null; aio: number | null } | null; after: { seo: number | null; aio: number | null } | null };
  recommendations: HandoffRecommendation[];
  changes: HandoffChange[];
  needsAPerson: NeedsAPersonItem[];
  stillNeedsWork: { kind: string; text: string; ruleId?: string; recommendationId?: string; changeId?: string }[];
}

export interface HandoffPack {
  schemaVersion: '1.0';
  engineVersion: string;
  reaudit: { id: string; draftId: string; planId: string; url: string };
  onlyVerified: boolean;
  pages: HandoffPage[];
  summary: { pages: number; changes: number; verified: number; unverified: number; worse: number; needsAPerson: number; published: number; skipped: number };
  notes: string[];
}
