import { createHash } from 'node:crypto';
import { SEVERITY_WEIGHT, type BriefRequirement, type CheckResult, type ClaimFinding, type IntentEvaluation, type IssueLocation, type ResolvedRule, type Severity, type ValidationIssue } from '../types';

export interface LinkCheckResult {
  url: string;
  kind: 'internal' | 'external';
  status: 'ok' | 'broken' | 'server_error' | 'unreachable' | 'blocked_by_policy' | 'unverified' | 'not_checked';
  httpStatus: number | null;
  detail: string | null;
}

export type RuleSet = Map<string, ResolvedRule>;

export interface IssueSpec {
  title: string;
  description: string;
  evidence?: Record<string, unknown>;
  location?: IssueLocation | null;
  recommendation: string;
  /** Severity for this particular finding; ignored when an operator overrode the rule severity. */
  severity?: Severity;
  requiresHumanReview?: boolean;
  source?: 'rule' | 'ai';
  whyItMatters?: string;
}

/**
 * Collects check results and issues for the analyzers. Disabled rules are invisible (neither counted nor reported),
 * and a check that cannot be evaluated is recorded as skipped with its reason, never as a failure.
 */
export class Collector {
  readonly checks: CheckResult[] = [];
  readonly issues: ValidationIssue[] = [];
  /** Structured by-products of the analyzers that are stored on the report next to the score. */
  readonly extras: { intent?: IntentEvaluation; briefRequirements?: BriefRequirement[]; claims?: ClaimFinding[]; linkChecks?: LinkCheckResult[]; keywordPlacement?: Record<string, unknown> } = {};
  private seen = new Map<string, number>();

  constructor(private readonly rules: RuleSet) {}

  rule(ruleId: string): ResolvedRule | undefined {
    const r = this.rules.get(ruleId);
    return r && r.enabled ? r : undefined;
  }

  cfg<T extends number | string | boolean | string[]>(ruleId: string, key: string): T {
    return this.rules.get(ruleId)?.configuration[key] as T;
  }

  skip(ruleId: string, reason: string) {
    const r = this.rule(ruleId);
    if (!r) return;
    this.checks.push({ ruleId, category: r.category, status: 'skipped', credit: null, weight: SEVERITY_WEIGHT[r.severity], detail: reason, skippedReason: reason });
  }

  /** Records an evaluated check. `credit` is 0-1 (1 = fully satisfied); issues raised by this evaluation are attached. */
  record(ruleId: string, credit: number, detail: string, issues: IssueSpec[] = []) {
    const r = this.rule(ruleId);
    if (!r) return;
    const c = Math.max(0, Math.min(1, credit));
    this.checks.push({ ruleId, category: r.category, status: c >= 1 ? 'passed' : c <= 0 ? 'failed' : 'partial', credit: Math.round(c * 1000) / 1000, weight: SEVERITY_WEIGHT[r.severity], detail, skippedReason: null });
    for (const spec of issues) this.raise(r, spec);
  }

  pass(ruleId: string, detail: string) {
    this.record(ruleId, 1, detail);
  }

  fail(ruleId: string, detail: string, issues: IssueSpec[], credit = 0) {
    this.record(ruleId, credit, detail, issues);
  }

  /** Raises an issue without changing the check result (for secondary findings of an already recorded check). */
  extra(ruleId: string, spec: IssueSpec) {
    const r = this.rule(ruleId);
    if (r) this.raise(r, spec);
  }

  private raise(r: ResolvedRule, spec: IssueSpec) {
    const severity = r.severityOverridden ? r.severity : (spec.severity ?? r.severity);
    const base = `${r.ruleId}|${spec.location?.field ?? ''}|${spec.location?.sectionId ?? ''}|${spec.title}`;
    const n = this.seen.get(base) ?? 0;
    this.seen.set(base, n + 1);
    const issueId = `iss_${createHash('sha1').update(`${base}|${n}`).digest('hex').slice(0, 12)}`;
    this.issues.push({
      issueId,
      category: r.category,
      severity: spec.source === 'ai' && severity === 'critical' ? 'high' : severity,
      title: spec.title,
      description: spec.description,
      evidence: spec.evidence ?? {},
      location: spec.location ?? null,
      whyItMatters: spec.whyItMatters ?? r.whyItMatters,
      recommendation: spec.recommendation,
      ruleId: r.ruleId,
      requiresHumanReview: spec.requiresHumanReview ?? spec.source === 'ai',
      source: spec.source ?? 'rule',
    });
  }
}

export const clip = (s: string, n = 160) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
