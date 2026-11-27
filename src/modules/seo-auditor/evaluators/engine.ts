import { logger } from '../../../shared/logger';
import { sourceRef } from '../knowledge';
import type { AiRun } from '../ai/aiAssist';
import type { AuditInput, KbRule, KnowledgeBase, Outcome, RuleResult, ScanEvidence } from '../types';
import { buildContext, EVALUATORS } from './index';
import { notApplicable, notVerifiable } from './context';

/** Rules that can be judged even when the page content could not be read or is not HTML. */
const NO_CONTENT_NEEDED = new Set(['TECH-001', 'TECH-004', 'TECH-005', 'TECH-014']);

/** Why a rule is skipped before its evaluator runs (null = run it). */
function gate(rule: KbRule, input: AuditInput, scan: ScanEvidence): Outcome | null {
  const req = rule.applicability.requires ?? [];
  if (!scan.isHtml && !NO_CONTENT_NEEDED.has(rule.id)) return notApplicable(`The resource is not an HTML page (${scan.contentType ?? 'unknown content type'}), so this HTML check does not apply.`);
  if (req.includes('targetKeyword') && !input.targetKeyword?.trim()) return notApplicable('No target keyword was supplied, so this check is not applicable and is not scored. Supply a target keyword to enable it.');
  if (req.includes('targetAudience') && !input.targetAudience?.trim()) return notApplicable('No target audience was supplied, so this check is not applicable and is not scored.');
  if (scan.accessBlocked && !NO_CONTENT_NEEDED.has(rule.id)) return notVerifiable(`The page content could not be read: ${scan.blockReason ?? `the site refused the scanner (HTTP ${scan.statusCode})`}. This check could not be completed.`, 'data_unavailable');
  return null;
}

/**
 * Evaluates every enabled rule of the knowledge base against the scan evidence. Deterministic evaluators decide all
 * measurable checks; AI-assisted rules take their outcome from the optional AI run (or are reported as not verifiable
 * when it was not requested or failed). The result for every rule always carries its official source.
 */
export function evaluateRules(kb: KnowledgeBase, input: AuditInput, scan: ScanEvidence, aiRun: AiRun | null): { results: RuleResult[]; disabled: string[] } {
  const ctx = buildContext(input, scan, kb);
  const results: RuleResult[] = [];
  const disabled: string[] = [];

  for (const rule of kb.rules) {
    if (!rule.enabled) {
      disabled.push(rule.id);
      continue;
    }
    let outcome: Outcome | null = gate(rule, input, scan);

    if (!outcome && rule.validationType === 'ai_assisted') {
      if (!input.options.aiAssist) outcome = notVerifiable('AI-assisted review was not requested for this audit. Enable it (options.aiAssist) to evaluate this editorial check.', 'data_unavailable');
      else outcome = (aiRun?.outcomes as Record<string, Outcome> | undefined)?.[rule.id] ?? notVerifiable(aiRun?.usage.ran ? 'The AI review did not return a verdict for this check.' : `The AI review could not be completed. ${aiRun?.usage.note ?? ''}`.trim(), aiRun?.usage.ran ? 'data_unavailable' : 'error');
    }

    if (!outcome) {
      const ev = EVALUATORS[rule.id];
      if (!ev) outcome = notVerifiable(`No evaluator is implemented for ${rule.id}.`, 'error');
      else {
        try {
          outcome = ev(ctx);
        } catch (err) {
          logger.error({ err, ruleId: rule.id }, 'rule evaluator failed');
          outcome = notVerifiable(`The check failed to run (${(err as Error).message.slice(0, 120)}).`, 'error');
        }
      }
    }

    results.push({
      ruleId: rule.id,
      ruleName: rule.name,
      category: rule.category,
      status: outcome.status,
      severity: rule.severity,
      ruleType: rule.ruleType,
      validationMethod: rule.validationType,
      evidence: { observed: outcome.observed ?? null, ...(outcome.location ? { location: outcome.location } : {}), ...(outcome.details !== undefined ? { details: outcome.details } : {}) },
      reason: outcome.reason,
      recommendation: outcome.status === 'passed' || outcome.status === 'not_applicable' ? null : (outcome.recommendation ?? null),
      source: sourceRef(kb, rule),
      confidence: outcome.confidence ?? (outcome.status === 'not_verifiable' || outcome.status === 'not_applicable' ? 0 : 0.8),
      ...(outcome.unverifiableKind ? { unverifiableKind: outcome.unverifiableKind } : {}),
      scoring: rule.scoring,
      ...(outcome.synthetic ? { synthetic: true } : {}),
    });
  }
  return { results, disabled };
}
