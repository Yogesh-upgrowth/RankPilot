import { analyzeBrief } from '../analyzers/brief';
import { analyzeGrounding } from '../analyzers/grounding';
import { analyzeIntent } from '../analyzers/intent';
import { analyzeKeywords } from '../analyzers/keywords';
import { analyzeLinks, checkLinksLive } from '../analyzers/links';
import { analyzeMetadata } from '../analyzers/metadata';
import { analyzeQuality } from '../analyzers/quality';
import { analyzeTechnical } from '../analyzers/technical';
import { scoreChecks, type ScoreResult } from '../scorers/engine';
import type { CheckResult, Category, ValidationIssue } from '../types';
import type { ValidationInput } from '../types/context';
import { Collector, type RuleSet } from '../utils/collector';
import { parseDoc, type ParsedDoc } from '../utils/doc';

export interface DeterministicResult {
  collector: Collector;
  doc: ParsedDoc;
}

const SEV_ORDER = { critical: 0, high: 1, medium: 2, low: 3 } as const;
export const sortIssues = (issues: ValidationIssue[]) => [...issues].sort((a, b) => SEV_ORDER[a.severity] - SEV_ORDER[b.severity] || a.category.localeCompare(b.category) || a.title.localeCompare(b.title));

/** All rule-based checks. Pure apart from the optional live link check, which only runs when requested. */
export async function runDeterministic(input: ValidationInput, rules: RuleSet): Promise<DeterministicResult> {
  const doc = parseDoc(input);
  const col = new Collector(rules);
  analyzeTechnical(input, doc, col);
  analyzeMetadata(input, col);
  analyzeKeywords(input, doc, col);
  analyzeIntent(input, doc, col);
  analyzeQuality(input, doc, col);
  analyzeBrief(input, doc, col);
  analyzeLinks(input, doc, col);
  if (input.options.linkCheck) await checkLinksLive(input, doc, col);
  analyzeGrounding(input, doc, col);
  return { collector: col, doc };
}

export interface Finalized extends ScoreResult {
  issues: ValidationIssue[];
  recommendations: { issueId: string; severity: ValidationIssue['severity']; category: Category; title: string; recommendation: string; requiresHumanReview: boolean }[];
}

export function finalize(checks: CheckResult[], issues: ValidationIssue[], weights: Record<Category, number>): Finalized {
  const sorted = sortIssues(issues);
  const score = scoreChecks(checks, sorted, weights);
  return {
    ...score,
    issues: sorted,
    recommendations: sorted.map((i) => ({ issueId: i.issueId, severity: i.severity, category: i.category, title: i.title, recommendation: i.recommendation, requiresHumanReview: i.requiresHumanReview })),
  };
}
