import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
  RULE_CATEGORIES,
  RULE_TYPES,
  SEVERITIES,
  VALIDATION_TYPES,
  type KbRule,
  type KbSource,
  type KnowledgeBase,
  type ScoringConfig,
} from '../types';

/**
 * The knowledge base is static, version-controlled JSON in docs/seo (no network access at audit time).
 * Resolved relative to this file so it works from src/ (tsx, vitest) and dist/ alike.
 */
export const DEFAULT_KB_DIR = path.resolve(__dirname, '../../../../docs/seo');

const sourceSchema = z.object({
  id: z.string().min(1),
  tier: z.enum(['primary', 'supporting']),
  title: z.string().min(1),
  url: z
    .string()
    .url()
    .regex(/^https:\/\/developers\.google\.com\/(search|crawling)\//, 'must be an official Google Search Central URL'),
  googleLastUpdated: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  lastVerifiedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
});

const ruleSchema = z.object({
  id: z.string().regex(/^[A-Z]{2,4}-\d{3}$/),
  name: z.string().min(3),
  category: z.enum(RULE_CATEGORIES),
  description: z.string().min(10),
  severity: z.enum(SEVERITIES),
  ruleType: z.enum(RULE_TYPES),
  validationType: z.enum(VALIDATION_TYPES),
  applicability: z.object({
    pageTypes: z.array(z.string()).min(1),
    requires: z.array(z.string()).optional(),
    contentTypes: z.array(z.string()).optional(),
    languages: z.array(z.string()).optional(),
    when: z.string().optional(),
  }),
  scoring: z.object({ seo: z.boolean(), aio: z.boolean() }),
  sourceId: z.string().min(1),
  sourceSection: z.string().min(3),
  googleSays: z.string().min(15),
  limitations: z.string().optional(),
  enabled: z.boolean(),
  weight: z.number().nonnegative().optional(),
  lastVerifiedAt: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
});

const ruleFileSchema = z.object({ category: z.enum(RULE_CATEGORIES), lastVerifiedAt: z.string(), rules: z.array(ruleSchema).min(1) });

const scoringSchema = z.object({
  version: z.string(),
  method: z.string(),
  severityWeights: z.record(z.number().nonnegative()),
  statusCredit: z.object({ passed: z.number(), warning: z.number(), failed: z.number() }),
  seoCategoryWeights: z.record(z.number().nonnegative()),
  fullTrustCoverage: z.number().min(0.1).max(1),
  minCoverageForOverall: z.number().min(0).max(1),
  minEvaluatedRulesForScore: z.number().int().min(1),
  caps: z.array(z.object({ scope: z.enum(['seo', 'aio']), ruleId: z.string(), whenStatus: z.array(z.string()), maxScore: z.number().min(0).max(100), reason: z.string() })),
  ratings: z.array(z.object({ min: z.number(), label: z.string() })).min(1),
  thresholds: z.record(z.number()),
});

const manifestSchema = z.object({
  schemaVersion: z.string(),
  version: z.string().regex(/^\d+\.\d+\.\d+$/),
  updatedAt: z.string(),
  ruleFiles: z.array(z.string()).min(1),
  scoringConfigFile: z.string(),
  structuredDataFile: z.string(),
});

const sdSchema = z.object({
  generatedAt: z.string(),
  features: z.array(
    z.object({
      id: z.string(),
      url: z
        .string()
        .url()
        .regex(/^https:\/\/developers\.google\.com\/search\//),
      title: z.string(),
      googleLastUpdated: z.string().nullable(),
      primaryTypes: z.array(z.string()),
      sections: z.array(
        z.object({
          types: z.array(z.string()).min(1),
          heading: z.string(),
          required: z.array(z.object({ name: z.string(), conditional: z.boolean().optional() })),
          requiredOneOf: z.array(z.array(z.string()).min(2)),
          requiredMode: z.enum(['all', 'any']),
          recommended: z.array(z.object({ name: z.string() })),
          limited: z.boolean(),
        }),
      ),
    }),
  ),
});

export class KnowledgeBaseError extends Error {}

const readJson = (file: string): unknown => {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    throw new KnowledgeBaseError(`Cannot read ${file}: ${(err as Error).message}`);
  }
};

/**
 * Loads and validates the knowledge base. Throws KnowledgeBaseError on any inconsistency (unknown source, duplicate id,
 * rule in the wrong file, bad scoring config) so a broken rule file can never silently change audit results.
 */
export function loadKnowledgeBase(dir: string = DEFAULT_KB_DIR): KnowledgeBase {
  const manifest = manifestSchema.parse(readJson(path.join(dir, 'knowledge-base.json')));
  const sourceFile = readJson(path.join(dir, 'sources.json')) as { sources?: unknown };
  const sources = new Map<string, KbSource>();
  for (const s of z.array(sourceSchema).parse(sourceFile.sources)) {
    if (sources.has(s.id)) throw new KnowledgeBaseError(`Duplicate source id ${s.id}`);
    sources.set(s.id, s);
  }

  const rules: KbRule[] = [];
  const seen = new Set<string>();
  for (const f of manifest.ruleFiles) {
    const file = ruleFileSchema.parse(readJson(path.join(dir, f)));
    for (const r of file.rules) {
      if (seen.has(r.id)) throw new KnowledgeBaseError(`Duplicate rule id ${r.id}`);
      seen.add(r.id);
      if (r.category !== file.category) throw new KnowledgeBaseError(`Rule ${r.id} has category ${r.category} but lives in the ${file.category} file`);
      if (!sources.has(r.sourceId)) throw new KnowledgeBaseError(`Rule ${r.id} cites unknown source "${r.sourceId}" (every rule needs an official source in sources.json)`);
      if (r.severity === 'informational' && (r.scoring.seo || r.scoring.aio)) throw new KnowledgeBaseError(`Rule ${r.id} is informational and must not be scored`);
      rules.push({ ...r, lastVerifiedAt: r.lastVerifiedAt ?? file.lastVerifiedAt } as KbRule);
    }
  }

  const scoring = scoringSchema.parse(readJson(path.join(dir, manifest.scoringConfigFile))) as unknown as ScoringConfig;
  for (const cap of scoring.caps) if (!seen.has(cap.ruleId)) throw new KnowledgeBaseError(`Scoring cap refers to unknown rule ${cap.ruleId}`);

  // Google's own property tables (scripts/ingest-structured-data.ts). Sections whose heading is not a type name (a bare property such as
  // "name" or "datePublished") cannot be attributed to a type reliably and are not used.
  const sd = sdSchema.parse(readJson(path.join(dir, manifest.structuredDataFile)));
  for (const f of sd.features) f.sections = f.sections.filter((s) => /^[A-Z]/.test(s.heading));
  return { schemaVersion: manifest.schemaVersion, version: manifest.version, updatedAt: manifest.updatedAt, sources, rules, scoring, structuredData: sd };
}

let cached: KnowledgeBase | undefined;
/** The process-wide knowledge base (loaded once). */
export function getKnowledgeBase(): KnowledgeBase {
  cached ??= loadKnowledgeBase();
  return cached;
}
export const resetKnowledgeBaseCache = () => {
  cached = undefined;
};

export function sourceRef(kb: KnowledgeBase, rule: KbRule) {
  const s = kb.sources.get(rule.sourceId)!;
  return { id: s.id, title: s.title, url: s.url, section: rule.sourceSection };
}
