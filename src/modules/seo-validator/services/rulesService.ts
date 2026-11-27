import { createHash } from 'node:crypto';
import mongoose from 'mongoose';
import { config } from '../../../config';
import { NotFoundError, ValidationError } from '../../../shared/errors';
import { ValidationAuditLog, ValidationRule } from '../models';
import { CATEGORIES, DEFAULT_CATEGORY_WEIGHTS, type Category, type ConfigValue, type ResolvedRule, type Severity } from '../types';
import type { RuleSet } from '../utils/collector';
import { RULE_BY_ID, RULES } from '../utils/rules';

const oid = (s: string) => new mongoose.Types.ObjectId(s);

/** Category weights from VALIDATION_CATEGORY_WEIGHTS (JSON) over the defaults. Invalid entries are ignored, never fatal. */
export function categoryWeights(): Record<Category, number> {
  const out = { ...DEFAULT_CATEGORY_WEIGHTS };
  const raw = config.validation.categoryWeights;
  if (!raw) return out;
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    for (const c of CATEGORIES) if (typeof parsed[c] === 'number' && Number.isFinite(parsed[c]) && (parsed[c] as number) >= 0) out[c] = parsed[c] as number;
  } catch {
    /* ignore a malformed value and keep the defaults */
  }
  return out;
}

/** Built-ins merged with global overrides, then project overrides (later wins). */
export async function loadRules(projectId?: string | null): Promise<ResolvedRule[]> {
  const rows: any[] = await ValidationRule.find({ projectId: { $in: projectId ? [null, oid(projectId)] : [null] } }).lean();
  const scopeRank = (r: any) => (r.projectId ? 2 : 1);
  return RULES.map((def) => {
    const resolved: ResolvedRule = { ...def, configuration: { ...def.configuration }, enabled: true, severityOverridden: false, scope: 'default' };
    for (const row of rows.filter((r) => r.ruleId === def.ruleId).sort((a, b) => scopeRank(a) - scopeRank(b))) {
      if (typeof row.enabled === 'boolean') resolved.enabled = row.enabled;
      if (row.severity) {
        resolved.severity = row.severity as Severity;
        resolved.severityOverridden = true;
      }
      resolved.configuration = { ...resolved.configuration, ...(row.configuration ?? {}) };
      resolved.scope = row.projectId ? 'project' : 'global';
    }
    return resolved;
  });
}

export async function loadRuleSet(projectId?: string | null): Promise<RuleSet> {
  return new Map((await loadRules(projectId)).map((r) => [r.ruleId, r]));
}

/** Stable fingerprint of the effective rules and weights: part of the duplicate-run key, so changing a rule forces a fresh run. */
export function rulesFingerprint(rules: ResolvedRule[], weights = categoryWeights()): string {
  const view = rules.map((r) => [r.ruleId, r.enabled, r.severity, r.configuration]);
  return createHash('sha256').update(JSON.stringify([view, weights])).digest('hex').slice(0, 16);
}

export const serRule = (r: ResolvedRule) => ({ ruleId: r.ruleId, name: r.name, category: r.category, description: r.description, whyItMatters: r.whyItMatters, severity: r.severity, enabled: r.enabled, configuration: r.configuration, ai: !!r.ai, scope: r.scope, defaults: { severity: RULE_BY_ID.get(r.ruleId)?.severity, configuration: RULE_BY_ID.get(r.ruleId)?.configuration } });

export async function listRules(opts: { projectId?: string; category?: string; enabled?: boolean; page: number; limit: number }) {
  let rules = await loadRules(opts.projectId);
  if (opts.category) rules = rules.filter((r) => r.category === opts.category);
  if (opts.enabled !== undefined) rules = rules.filter((r) => r.enabled === opts.enabled);
  const total = rules.length;
  const start = (opts.page - 1) * opts.limit;
  return { items: rules.slice(start, start + opts.limit).map(serRule), total, page: opts.page, limit: opts.limit, categoryWeights: categoryWeights() };
}

function checkConfig(ruleId: string, patch: Record<string, ConfigValue>) {
  const def = RULE_BY_ID.get(ruleId);
  if (!def) throw new NotFoundError('Validation rule');
  for (const [k, v] of Object.entries(patch)) {
    const base = def.configuration[k];
    if (base === undefined) throw new ValidationError(`Unknown setting "${k}" for rule ${ruleId}`, { allowed: Object.keys(def.configuration) });
    if (typeof v !== typeof base || Array.isArray(v) !== Array.isArray(base)) throw new ValidationError(`Setting "${k}" must be a ${Array.isArray(base) ? 'string list' : typeof base}`);
    if (typeof v === 'number' && (!Number.isFinite(v) || v < 0 || v > 100000)) throw new ValidationError(`Setting "${k}" must be between 0 and 100000`);
  }
}

export interface RulePatch {
  enabled?: boolean;
  severity?: Severity | null;
  configuration?: Record<string, ConfigValue>;
  projectId?: string | null;
  reset?: boolean;
}

export async function updateRule(ruleId: string, patch: RulePatch, actor = 'api') {
  const def = RULE_BY_ID.get(ruleId);
  if (!def) throw new NotFoundError('Validation rule');
  const projectId = patch.projectId ?? null;
  const filter = { ruleId, projectId: projectId ? oid(projectId) : null };
  if (patch.reset) {
    await ValidationRule.deleteOne(filter);
  } else {
    if (patch.configuration) checkConfig(ruleId, patch.configuration);
    const prev: any = await ValidationRule.findOne(filter).lean();
    const $set: Record<string, unknown> = { name: def.name, category: def.category, description: def.description, updatedBy: actor, updatedAt: new Date() };
    if (patch.enabled !== undefined) $set.enabled = patch.enabled;
    if (patch.severity !== undefined) $set.severity = patch.severity;
    if (patch.configuration) $set.configuration = { ...(prev?.configuration ?? {}), ...patch.configuration };
    await ValidationRule.findOneAndUpdate(filter, { $set, $setOnInsert: { createdAt: new Date() } }, { upsert: true });
  }
  await ValidationAuditLog.create({ action: patch.reset ? 'rule_reset' : 'rule_updated', projectId: projectId ? oid(projectId) : null, actor, details: { ruleId, patch } });
  const rule = (await loadRules(projectId)).find((r) => r.ruleId === ruleId) as ResolvedRule;
  return serRule(rule);
}
