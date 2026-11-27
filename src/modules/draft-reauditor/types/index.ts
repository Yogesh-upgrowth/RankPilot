import { z } from 'zod';

export const ENGINE_VERSION = '1.0.0';

const oid = z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id');

export const createReauditBody = z.object({
  draftId: oid,
  /** which changes to apply: only those the user accepted (default), or also the ones still proposed */
  include: z.enum(['accepted', 'accepted_and_proposed']).default('accepted'),
  /** also run the model-judged editorial rules (first 2 pages only) */
  aiAssist: z.boolean().default(false),
});
export type CreateReauditBody = z.infer<typeof createReauditBody>;
export const idParam = z.object({ id: oid });
export const listQuery = z.object({ draftId: oid.optional(), page: z.coerce.number().int().min(1).default(1), limit: z.coerce.number().int().min(1).max(100).default(20) });
export const reportQuery = z.object({ format: z.enum(['json', 'markdown']).default('json') });

export type RuleStatus = 'passed' | 'failed' | 'warning' | 'not_applicable' | 'not_verifiable';

export interface ScoreSnapshot {
  seo: number | null;
  aio: number | null;
  coveragePct: number | null;
  words: number;
}

export interface AppliedChange {
  changeId: string;
  recommendationId: string;
  type: string;
  applied: boolean;
  /** why a change could not be applied (page text not found, needs a person, ...) */
  reason: string | null;
  /** 'approximate' when the named section was not found and the text went at the end of the main content */
  placement: 'exact' | 'approximate' | null;
}

export interface RuleDelta {
  ruleId: string;
  ruleName: string;
  severity: string;
  before: RuleStatus;
  after: RuleStatus;
}

/**
 * `confirmed_in_copy` / `check_failed`: no audit rule measures the change, so a direct check on the changed copy decides whether the
 * change is present, in the right place and carries its target term. This says nothing about ranking.
 */
export type Outcome = 'improved' | 'partly_improved' | 'no_change' | 'worse' | 'not_measurable' | 'not_applied' | 'confirmed_in_copy' | 'check_failed';

/** One direct check of a drafted change on the changed copy of the page. */
export interface ChangeCheckItem {
  name: string;
  passed: boolean;
  detail: string;
  /** true when a failure should not stop the change being judged present (a caveat, not a defect) */
  caveat?: boolean;
}
export interface ChangeCheckResult {
  changeId: string;
  recommendationId: string;
  type: string;
  items: ChangeCheckItem[];
  /** every non-caveat check passed */
  confirmed: boolean;
}

export interface RecommendationVerdict {
  recommendationId: string;
  title: string;
  changeIds: string[];
  outcome: Outcome;
  /** direct checks on the changed copy (present, placed, target term), when the change type has them */
  checks?: ChangeCheckResult[];
  /** the audit rules this recommendation was raised from, with their status before and after */
  rules: { ruleId: string; before: RuleStatus; after: RuleStatus }[];
  explanation: string;
}

export interface StillNeedsWork {
  kind: 'failing_rule' | 'change_not_applied' | 'not_drafted' | 'regression' | 'not_measured';
  text: string;
  ruleId?: string;
  recommendationId?: string;
  changeId?: string;
}

export interface PageAiInfo {
  requested: boolean;
  ran: boolean;
  provider: string | null;
  model: string | null;
  inputTokens: number;
  outputTokens: number;
  estimatedCostUsd: number | null;
  note: string | null;
}

export interface PageReaudit {
  pageUrl: string;
  /** model-judged rules, before and after; reported apart from improved/regressed because they can vary between runs */
  editorial?: RuleDelta[];
  ai?: PageAiInfo;
  status: 'completed' | 'failed';
  error: string | null;
  before: ScoreSnapshot | null;
  after: ScoreSnapshot | null;
  applied: AppliedChange[];
  improved: RuleDelta[];
  regressed: RuleDelta[];
  verdicts: RecommendationVerdict[];
  stillNeedsWork: StillNeedsWork[];
  /** how many rules were judged the same before and after */
  unchangedRules: number;
}

export interface ReauditReport {
  schemaVersion: '1.0';
  engineVersion: string;
  draft: { id: string; planId: string; url: string };
  include: 'accepted' | 'accepted_and_proposed';
  pages: PageReaudit[];
  summary: { pages: number; changesApplied: number; changesNotApplied: number; improvedRules: number; regressedRules: number; outcomes: Record<Outcome, number> };
  notes: string[];
}
