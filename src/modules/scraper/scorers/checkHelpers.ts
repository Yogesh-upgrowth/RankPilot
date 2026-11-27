import type { CategoryId, CheckResult, CheckStatus, Severity } from '../types';

interface CheckInit {
  id: string;
  category: CategoryId;
  title: string;
  possible: number;
  /** 0..1 fraction of possible points awarded */
  fraction: number;
  status: CheckStatus;
  severity: Severity;
  evidence: string;
  explanation: string;
  recommendation?: string | null;
}

const round1 = (n: number) => Math.round(n * 10) / 10;

export function check(i: CheckInit): CheckResult {
  return {
    id: i.id,
    category: i.category,
    title: i.title,
    status: i.status,
    severity: i.severity,
    pointsPossible: i.possible,
    pointsAwarded: round1(i.possible * Math.max(0, Math.min(1, i.fraction))),
    evidence: i.evidence,
    explanation: i.explanation,
    recommendation: i.recommendation ?? null,
  };
}

export function pass(i: Omit<CheckInit, 'fraction' | 'status' | 'severity'>): CheckResult {
  return check({ ...i, fraction: 1, status: 'pass', severity: 'info', recommendation: null });
}

/** A check that could not be evaluated (e.g. needs crawl-wide context). Excluded from the category score. */
export function notEvaluated(i: { id: string; category: CategoryId; title: string; evidence: string; explanation: string }): CheckResult {
  return {
    id: i.id,
    category: i.category,
    title: i.title,
    status: 'not_evaluated',
    severity: 'info',
    pointsPossible: 0,
    pointsAwarded: 0,
    evidence: i.evidence,
    explanation: i.explanation,
    recommendation: null,
  };
}
