import type { ReauditReport, ScoreSnapshot } from '../types';

const n = (v: number | null) => (v === null ? 'n/a' : String(v));
const delta = (a: number | null, b: number | null) => (a === null || b === null ? '' : ` (${b - a >= 0 ? '+' : ''}${Math.round((b - a) * 10) / 10})`);
const row = (label: string, b: ScoreSnapshot, a: ScoreSnapshot) => `| ${label} | ${n(b.seo)} | ${n(a.seo)}${delta(b.seo, a.seo)} |`;

export function reauditToMarkdown(r: ReauditReport): string {
  const L: string[] = [];
  L.push(`# Draft re-audit`, '', `Draft ${r.draft.id} for ${r.draft.url}. Changes included: ${r.include === 'accepted' ? 'accepted only' : 'accepted and proposed'}.`, '');
  const s = r.summary;
  L.push(`**${s.changesApplied} changes applied, ${s.changesNotApplied} not applied.** Audit rules improved: ${s.improvedRules}; got worse: ${s.regressedRules}.`, '');
  for (const p of r.pages) {
    L.push(`## ${p.pageUrl}`, '');
    if (p.status === 'failed' || !p.before || !p.after) { L.push(`Not re-audited: ${p.error ?? 'unknown error'}`, ''); continue; }
    L.push('| | Before | After |', '|---|---|---|', row('SEO score', p.before, p.after), `| AIO readiness | ${n(p.before.aio)} | ${n(p.after.aio)}${delta(p.before.aio, p.after.aio)} |`, `| Words of main content | ${p.before.words} | ${p.after.words} |`, '');
    if (p.verdicts.length) {
      L.push('### Each recommendation', '');
      for (const v of p.verdicts) {
        L.push(`- **${v.recommendationId}** ${v.title}: **${v.outcome.replace(/_/g, ' ')}**. ${v.explanation} (${v.changeIds.join(', ')})`);
        for (const c of v.checks ?? []) for (const i of c.items) L.push(`  - ${i.passed ? '✓' : i.caveat ? '•' : '✗'} ${c.changeId}: ${i.name}: ${i.detail}`);
      }
      L.push('');
    }
    if (p.improved.length) { L.push('### Improved', '', ...p.improved.map((d) => `- ${d.ruleName}: ${d.before} → ${d.after}`), ''); }
    if (p.regressed.length) { L.push('### Got worse', '', ...p.regressed.map((d) => `- ${d.ruleName}: ${d.before} → ${d.after}`), ''); }
    if (p.ai?.requested) {
      L.push('### Editorial checks', '');
      if (p.editorial?.length) L.push(...p.editorial.map((d) => `- ${d.ruleName}: ${d.before} → ${d.after}`), '');
      if (p.ai.ran) L.push(`Tokens used: ${p.ai.inputTokens} in, ${p.ai.outputTokens} out${p.ai.estimatedCostUsd !== null ? `; estimated cost $${p.ai.estimatedCostUsd}` : ''}${p.ai.model ? ` (${p.ai.provider ?? 'provider'} ${p.ai.model})` : ''}.`, '');
      if (p.ai.note) L.push(p.ai.note, '');
      L.push('Editorial checks are judged by a language model and can vary between runs; treat them as a second opinion.', '');
    }
    if (p.stillNeedsWork.length) { L.push('### Still needs work', '', ...p.stillNeedsWork.map((i) => `- ${i.text}`), ''); }
  }
  L.push('## Notes', '', ...r.notes.map((t) => `- ${t}`), '');
  return L.join('\n');
}
