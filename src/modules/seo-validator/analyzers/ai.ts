import type { SemanticOutput } from '../providers/semantic';
import type { AiSemanticResult, IntentEvaluation } from '../types';
import type { Collector } from '../utils/collector';

const pct = (n: number | null | undefined) => (typeof n === 'number' ? Math.max(0, Math.min(1, n / 100)) : null);

/**
 * Turns the (already schema-validated) semantic review into extra checks and issues. These SUPPLEMENT the rule-based
 * results: they carry low weights, AI issues are never critical, and every AI issue is flagged for human review.
 */
export function applySemantic(output: SemanticOutput, meta: AiSemanticResult, col: Collector) {
  const s = output.scores;
  const note = (what: string, v: number) => `${what}: ${Math.round(v)}/100 from ${meta.provider}/${meta.model}${meta.synthetic ? ' (synthetic mock)' : ''}.`;
  const rate = (ruleId: string, v: number | null | undefined, what: string) => {
    const c = pct(v);
    if (c === null) col.skip(ruleId, `No ${what} basis was supplied (no profile or audience).`);
    else col.record(ruleId, c, note(what, v as number));
  };
  rate('ai.intent', s.intentAlignment, 'Intent alignment');
  rate('ai.completeness', s.topicCompleteness, 'Topic completeness');
  rate('ai.usefulness', s.usefulness, 'Usefulness');
  rate('ai.relevance', s.semanticRelevance, 'Semantic relevance');
  const readAudience = [s.readability, s.audienceSuitability].filter((x): x is number => typeof x === 'number');
  rate('ai.readability', readAudience.length ? readAudience.reduce((a, b) => a + b, 0) / readAudience.length : null, 'Readability and audience fit');
  rate('ai.brand_voice', s.brandVoice, 'Brand voice');
  rate('ai.brief_compliance', s.briefCompliance, 'Brief compliance');

  const factual = output.findings.filter((f) => f.kind === 'factual');
  if (col.rule('ai.factual')) col.record('ai.factual', Math.max(0, 1 - factual.length * 0.25), factual.length ? `${factual.length} possible factual inconsistency(ies) flagged for human review.` : 'No factual inconsistencies flagged (this is not verification).');

  for (const f of output.findings) {
    const ruleId = f.kind === 'factual' ? 'ai.factual' : 'ai.findings';
    const rule = col.rule(ruleId);
    if (!rule) continue;
    const spec = { title: `AI review: ${f.title}`, description: `${f.description} (An opinion from a language model, not a verified fact.)`, severity: f.severity, recommendation: f.recommendation, evidence: { excerpt: f.excerpt ?? null, kind: f.kind, model: `${meta.provider}/${meta.model}` }, location: f.excerpt ? { field: 'content' as const, excerpt: f.excerpt } : { field: 'content' as const }, requiresHumanReview: true, source: 'ai' as const };
    // The finding's own category is respected; the rule only supplies the "why it matters" text and the disable switch.
    col.extra(ruleId, spec);
    const last = col.issues[col.issues.length - 1];
    if (last && last.ruleId === ruleId && last.source === 'ai') last.category = f.category;
  }
  if (col.extras.intent) {
    const e: IntentEvaluation = col.extras.intent;
    col.extras.intent = { ...e, method: 'rules+ai', evidence: [...e.evidence, `AI reads the content as "${output.detectedIntent}" (confidence ${Math.round(output.intentConfidence * 100)}%, ${meta.synthetic ? 'synthetic' : 'model'} opinion).`] };
  }
}
