import type { AppliedChange, ChangeCheckResult, Outcome, RecommendationVerdict, RuleDelta, RuleStatus, StillNeedsWork } from '../types';

export interface RuleLike {
  ruleId: string;
  ruleName: string;
  status: RuleStatus;
  severity: string;
  validationMethod?: string;
}

/** Only these three say whether the page passes; the others mean "does not apply" or "could not be checked". */
const RANK: Partial<Record<RuleStatus, number>> = { failed: 0, warning: 1, passed: 2 };
const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low', 'info'];
const sev = (s: string) => { const i = SEVERITY_ORDER.indexOf(s); return i < 0 ? 99 : i; };

/** A rule judged by a language model: reported separately because its verdict can vary between runs. */
export const isEditorial = (r: { validationMethod?: string }) => r.validationMethod === 'ai_assisted';

export function diffRules(before: RuleLike[], after: RuleLike[]): { improved: RuleDelta[]; regressed: RuleDelta[]; unchanged: number; editorial: RuleDelta[] } {
  const a = new Map(after.map((r) => [r.ruleId, r]));
  const improved: RuleDelta[] = [];
  const regressed: RuleDelta[] = [];
  const editorial: RuleDelta[] = [];
  let unchanged = 0;
  for (const b of before) {
    const n = a.get(b.ruleId);
    if (isEditorial(b) || (n && isEditorial(n))) {
      const after = n?.status ?? b.status;
      if (b.status === 'not_verifiable' && after === 'not_verifiable') unchanged++;
      else editorial.push({ ruleId: b.ruleId, ruleName: b.ruleName, severity: b.severity, before: b.status, after });
      continue;
    }
    if (!n || n.status === b.status) { unchanged++; continue; }
    const delta: RuleDelta = { ruleId: b.ruleId, ruleName: b.ruleName, severity: b.severity, before: b.status, after: n.status };
    const rb = RANK[b.status];
    const ra = RANK[n.status];
    if (rb !== undefined && ra !== undefined) (ra > rb ? improved : regressed).push(delta);
    // a rule that could no longer be checked is a loss of evidence, not an improvement. One that merely stopped applying is neutral
    // (a problem that vanished because the thing it concerned is gone has not been shown to be fixed).
    else if (rb !== undefined && n.status === 'not_verifiable') regressed.push(delta);
    else unchanged++;
  }
  const bySeverity = (x: RuleDelta, y: RuleDelta) => sev(x.severity) - sev(y.severity);
  return { improved: improved.sort(bySeverity), regressed: regressed.sort(bySeverity), unchanged, editorial: editorial.sort(bySeverity) };
}

export interface RecInput { id: string; title: string; sourceRuleIds: string[] }

/**
 * Per approved recommendation: did the audit rules it was raised from get better? The audit, not the drafting module, decides.
 * "not_measurable" means no audit rule covers it, so the audit cannot confirm or deny the change.
 */
export function judgeRecommendations(recs: RecInput[], applied: AppliedChange[], before: RuleLike[], after: RuleLike[], checks: ChangeCheckResult[] = []): RecommendationVerdict[] {
  // model-judged rules are a second opinion and never decide a verdict
  const b = new Map(before.filter((r) => !isEditorial(r)).map((r) => [r.ruleId, r.status]));
  const a = new Map(after.filter((r) => !isEditorial(r)).map((r) => [r.ruleId, r.status]));
  const out: RecommendationVerdict[] = [];
  for (const rec of recs) {
    const mine = applied.filter((c) => c.recommendationId === rec.id);
    if (!mine.length) continue;
    const changeIds = mine.map((c) => c.changeId);
    const done = mine.filter((c) => c.applied);
    const rules = rec.sourceRuleIds.filter((id) => b.has(id)).map((id) => ({ ruleId: id, before: b.get(id)!, after: a.get(id) ?? b.get(id)! }));
    const direct = checks.filter((c) => c.recommendationId === rec.id);
    const mk = (outcome: Outcome, explanation: string): RecommendationVerdict => ({ recommendationId: rec.id, title: rec.title, changeIds, outcome, ...(direct.length ? { checks: direct } : {}), rules, explanation });
    if (!done.length) { out.push(mk('not_applied', `Nothing could be applied to the page: ${mine[0]!.reason ?? 'unknown reason'}`)); continue; }
    const measurable = rules.filter((r) => RANK[r.before] !== undefined && RANK[r.after] !== undefined);
    if (!measurable.length) {
      // no audit rule measures it: the direct checks on the changed copy decide whether the change is in the page as intended
      if (direct.length) {
        const failed = direct.flatMap((c) => c.items.filter((i) => !i.passed && !i.caveat).map((i) => `${c.changeId}: ${i.detail}`));
        const caveats = direct.flatMap((c) => c.items.filter((i) => !i.passed && i.caveat).map((i) => i.detail));
        if (!failed.length) { out.push(mk('confirmed_in_copy', `No audit rule measures this, so it was checked directly on the changed copy: ${direct.flatMap((c) => c.items.filter((i) => i.passed).map((i) => i.name)).join('; ')}.${caveats.length ? ` Note: ${caveats.join(' ')}` : ''} This shows the change is in the page as intended; it does not show an effect on search results.`)); continue; }
        out.push(mk('check_failed', `No audit rule measures this, and the direct check on the changed copy failed: ${failed.join(' ')}`));
        continue;
      }
      out.push(mk('not_measurable', 'The audit has no rule that measures this change, so it can neither confirm nor reject it. Judge it by reading the draft.'));
      continue;
    }
    const better = measurable.filter((r) => RANK[r.after]! > RANK[r.before]!);
    const worse = measurable.filter((r) => RANK[r.after]! < RANK[r.before]!);
    const alreadyOk = measurable.filter((r) => r.before === 'passed' && r.after === 'passed');
    const stillBad = measurable.filter((r) => r.after !== 'passed');
    if (worse.length) out.push(mk('worse', `The audit now rates ${worse.map((r) => r.ruleId).join(', ')} lower than before.`));
    else if (better.length && !stillBad.length) out.push(mk('improved', `${better.map((r) => r.ruleId).join(', ')} now pass${better.length === 1 ? 'es' : ''}.`));
    else if (better.length) out.push(mk('partly_improved', `${better.map((r) => r.ruleId).join(', ')} improved, but ${stillBad.map((r) => r.ruleId).join(', ')} still ${stillBad.length === 1 ? 'is' : 'are'} not passing.`));
    else if (alreadyOk.length === measurable.length) out.push(mk('no_change', 'The audit rules behind this recommendation already passed before the change.'));
    else out.push(mk('no_change', `The change did not move ${stillBad.map((r) => r.ruleId).join(', ')}: still not passing.`));
  }
  return out;
}

export function stillNeedsWork(args: {
  after: RuleLike[];
  regressed: RuleDelta[];
  applied: AppliedChange[];
  notDrafted: { recommendationId: string; title: string; reason: string }[];
  aiRulesNotRun: number;
}): StillNeedsWork[] {
  const items: StillNeedsWork[] = [];
  for (const r of args.regressed) items.push({ kind: 'regression', ruleId: r.ruleId, text: `Got worse after the change: ${r.ruleName} (${r.before} → ${r.after}).` });
  const failing = args.after.filter((r) => r.status === 'failed' || r.status === 'warning').sort((x, y) => sev(x.severity) - sev(y.severity));
  for (const r of failing.slice(0, 15)) items.push({ kind: 'failing_rule', ruleId: r.ruleId, text: `${r.ruleName} is still ${r.status === 'failed' ? 'failing' : 'a warning'} (${r.severity}).` });
  if (failing.length > 15) items.push({ kind: 'failing_rule', text: `${failing.length - 15} more rules are still failing or warning; see the full audit.` });
  for (const c of args.applied.filter((x) => !x.applied)) items.push({ kind: 'change_not_applied', changeId: c.changeId, recommendationId: c.recommendationId, text: `${c.changeId} (${c.type.replace(/_/g, ' ')}) was not applied: ${c.reason ?? 'unknown reason'}` });
  for (const n of args.notDrafted) items.push({ kind: 'not_drafted', recommendationId: n.recommendationId, text: `${n.recommendationId} "${n.title}" was approved but not drafted: ${n.reason}` });
  if (args.aiRulesNotRun > 0) items.push({ kind: 'not_measured', text: `${args.aiRulesNotRun} editorial rules (judged by a language model) were not run in this re-audit, so content quality beyond the rule-based checks is not measured.` });
  return items;
}
