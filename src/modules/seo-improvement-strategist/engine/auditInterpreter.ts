import { EFFORT } from '../../seo-auditor/report/builder';
import type { RuleResult } from '../../seo-auditor/types';
import type { RecCategory } from '../types';
import { clip, type Draft, type PageInput } from './util';

/**
 * Rules that a specialist generator (metadata, content, visuals, freshness, internal links) turns into a richer recommendation, so
 * the interpreter does not repeat them. Anything not listed here is turned into an implementation recommendation directly.
 */
export const HANDLED_BY_SPECIALISTS = new Set(['ONP-001', 'ONP-002', 'ONP-003', 'ONP-004', 'ONP-005', 'ONP-006', 'ONP-007', 'ONP-008', 'ONP-009', 'CQ-001', 'CQ-003', 'CQ-005', 'CQ-013', 'LNK-001', 'LNK-002']);

/** Indexing blockers: failing these means the page cannot be indexed as itself. */
export const BLOCKER_RULES = new Set(['TECH-001', 'TECH-002', 'TECH-003', 'TECH-004', 'TECH-010']);

function categoryFor(r: RuleResult): RecCategory {
  if (r.category === 'structured_data') return 'structured_data';
  if (r.category === 'aio_readiness') return 'aio_improvement';
  if (r.category === 'internal_linking') return 'internal_linking';
  if (r.category === 'technical_seo') return 'technical_seo';
  if (r.category === 'content_quality') return /sourc|support|link/i.test(r.ruleName) ? 'external_reference' : /date|fresh|updat/i.test(r.ruleName) ? 'freshness_update' : 'content_update';
  if (r.category === 'search_intent') return 'content_update';
  return 'user_experience';
}

/** Rules whose fix needs someone to change the site itself (templates, server, robots.txt), not only page copy. */
const needsDeveloper = (r: RuleResult) => r.category === 'technical_seo' || r.category === 'structured_data' || ['LNK-003', 'LNK-006'].includes(r.ruleId);

const quoteOf = (r: RuleResult) => {
  const loc = r.evidence?.location;
  return typeof loc === 'string' ? loc : null;
};

/** A short, readable title: the first sentence of the audit's advice when it is brief, otherwise the name of the rule. */
function titleFor(r: RuleResult): string {
  const first = (r.recommendation ?? '').split(/(?<=[.!?])\s/)[0]?.replace(/\.$/, '').trim() ?? '';
  return first.length >= 12 && first.length <= 90 ? first : `Resolve: ${r.ruleName}`;
}

/**
 * Stage A: turns each failed or warned audit finding that no specialist covers into an implementation recommendation. The audit
 * already explains the finding, so the problem statement is the audit's own reason; what this adds is who must act, how to verify the
 * fix, and where it sits in the plan. Nothing is invented: every draft cites the rule that produced it.
 */
export function interpretAudit(p: PageInput, skip: Set<string> = new Set()): Draft[] {
  const out: Draft[] = [];
  for (const r of p.report.ruleResults) {
    if (r.synthetic || (r.status !== 'failed' && r.status !== 'warning') || r.severity === 'informational') continue;
    if (HANDLED_BY_SPECIALISTS.has(r.ruleId) || skip.has(r.ruleId)) continue;
    const category = categoryFor(r);
    const dev = needsDeveloper(r);
    const effort = EFFORT[r.ruleId] ?? 'medium';
    out.push({
      pageUrl: p.url,
      title: titleFor(r),
      category,
      issue: clip(`${r.ruleName}: ${r.reason}`, 690),
      evidence: { sourceRuleIds: [r.ruleId], observed: clip(r.reason, 880), affectedSection: quoteOf(r), quotes: [] },
      whyItMatters: `Google's documentation (${r.source.title}${r.source.section ? `, "${r.source.section}"` : ''}) sets this expectation. The audit rated it ${r.status} at ${r.severity} severity.`,
      recommendedAction: r.recommendation ?? `Resolve the finding described above and re-run the audit.`,
      guidance: dev ? { requiredPoints: [] } : {},
      impact: r.severity === 'critical' || r.severity === 'high' ? 'high' : r.severity === 'medium' ? 'medium' : 'low',
      effort,
      confidence: Math.round(Math.min(0.95, r.confidence || 0.7) * 100) / 100,
      developerAction: dev,
      affectedComponent: quoteOf(r),
      severity: r.severity,
      ruleStatus: r.status === 'failed' ? 'failed' : 'warning',
      blocksIndexing: r.status === 'failed' && BLOCKER_RULES.has(r.ruleId),
      verification: { howToVerify: `Re-run the audit for this URL: ${r.ruleId} (${r.ruleName}) should show as passed.`, reauditRules: [r.ruleId] },
    });
  }
  return out;
}
