import { z } from 'zod';
import type { FactIssue } from '../engine/factGuard';

export const ENGINE_VERSION = '1.0.0';
export const PROMPT_VERSION = 'page-draft-1.1';

export const CHANGE_TYPES = ['rewrite_text', 'replace_title', 'replace_meta_description', 'replace_h1', 'rename_heading', 'insert_section', 'insert_link', 'add_visual_spec', 'add_table', 'developer_task'] as const;
export type ChangeType = (typeof CHANGE_TYPES)[number];
export const CHANGE_STATUSES = ['proposed', 'accepted', 'rejected'] as const;
export type ChangeStatus = (typeof CHANGE_STATUSES)[number];

const oid = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');
const recId = z.string().regex(/^REC-\d{3,4}$/);

export const createDraftBody = z.object({
  planId: oid,
  /** default: every approved recommendation in the plan */
  recommendationIds: z.array(recId).min(1).max(100).optional(),
  /** a language model is used only when this is true */
  useAi: z.boolean().default(false),
  /** facts the user supplies; the only outside information a draft may use */
  businessContext: z.string().trim().max(1500).optional(),
  /** what the top Google results do (their titles, what they cover): guidance on how to word things, never a source of facts */
  competitorBrief: z.string().trim().max(4000).optional(),
  /** drop any change that states or alters a price, RERA detail, distance, return or possession date, instead of holding it for approval */
  leaveSensitiveAlone: z.boolean().default(false),
});
export type CreateDraftBody = z.infer<typeof createDraftBody>;

export const patchChangeBody = z.object({ status: z.enum(CHANGE_STATUSES), note: z.string().trim().max(500).optional(), /** set to accept a change whose figures the fact guard flagged */ confirmFacts: z.boolean().optional() });
export const idParam = z.object({ id: oid });
export const changeParam = z.object({ id: oid, changeId: z.string().regex(/^CHG-\d{3,4}$/) });
export const listQuery = z.object({ planId: oid.optional(), page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(20) });
export const reportQuery = z.object({ format: z.enum(['json', 'markdown']).default('json') });

export interface PageChange {
  id: string;
  recommendationId: string;
  pageUrl: string;
  type: ChangeType;
  /** the heading or element the change concerns */
  target: string | null;
  /** existing text, verbatim from the stored page; null for a pure addition */
  before: string | null;
  after: string;
  placement: string | null;
  origin: 'deterministic' | 'ai';
  /** what the proposal rests on: a quote from the page or a statement of where the text came from */
  basis: string;
  /** what people type to find the page: the evidence for this wording */
  searches?: string[];
  /** facts a person must supply before this can be used */
  placeholders: string[];
  confidence: number;
  /** figures in `after` that a person must confirm before accepting (see engine/factGuard.ts) */
  unconfirmedFacts?: FactIssue[];
  status: ChangeStatus;
  review?: { note: string | null; at: string; factsConfirmed?: boolean };
}

export interface NotDrafted {
  recommendationId: string;
  pageUrl: string;
  title: string;
  reason: string;
}

export interface PageDraft {
  pageUrl: string;
  title: string | null;
  changes: PageChange[];
  /** the page's sections with every change marked in place (Markdown) */
  preview: string;
}

export interface DraftAiSummary {
  requested: boolean;
  ran: boolean;
  provider: string | null;
  model: string | null;
  synthetic: boolean;
  promptVersion: string;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number | null;
  proposed: number;
  accepted: number;
  rejected: { recommendationId: string; reason: string }[];
  note: string | null;
  /** true when the request supplied businessContext (its content is never echoed) */
  businessContextSupplied?: boolean;
}

export interface DraftReport {
  schemaVersion: '1.0';
  engineVersion: string;
  plan: { id: string; url: string; mode: 'page' | 'site'; auditId: string | null; siteAuditId: string | null };
  coverage: { approved: number; drafted: number; notDrafted: number; changes: number; ai: number };
  pages: PageDraft[];
  notDrafted: NotDrafted[];
  ai: DraftAiSummary;
  notes: string[];
}
