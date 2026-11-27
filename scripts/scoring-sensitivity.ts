/**
 * Scoring sensitivity check. The scores are a pure function of stored rule results, so every saved report can be re-scored
 * under alternative scoring configurations without re-fetching anything. This shows whether the ORDER of pages is robust to the
 * weights chosen in docs/seo/scoring-config.json, and how much each design choice moves the numbers.
 *
 *   npx tsx scripts/scoring-sensitivity.ts <reports-dir>
 */
import fs from 'node:fs';
import path from 'node:path';
import { getKnowledgeBase } from '../src/modules/seo-auditor/knowledge';
import { computeScores } from '../src/modules/seo-auditor/scoring/engine';
import type { KnowledgeBase, SeoAuditReport } from '../src/modules/seo-auditor/types';

const kb = getKnowledgeBase();

function variant(name: string, mutate: (k: KnowledgeBase) => void): { name: string; kb: KnowledgeBase } {
  const k = structuredClone({ ...kb, sources: undefined }) as unknown as KnowledgeBase;
  k.sources = kb.sources;
  mutate(k);
  return { name, kb: k };
}

const variants = [
  variant('baseline', () => undefined),
  variant('warning=0.25', (k) => void (k.scoring.statusCredit.warning = 0.25)),
  variant('warning=0.75', (k) => void (k.scoring.statusCredit.warning = 0.75)),
  variant('no gate pts', (k) => {
    // eligibility prerequisites earn no points (they still cap)
    for (const id of ['TECH-001', 'TECH-003', 'TECH-004']) k.rules.find((r) => r.id === id)!.weight = 0;
  }),
  variant('equal cat wts', (k) => {
    for (const c of Object.keys(k.scoring.seoCategoryWeights)) (k.scoring.seoCategoryWeights as Record<string, number>)[c] = 100 / 6;
  }),
  variant('flat severity', (k) => void (k.scoring.severityWeights = { critical: 2, high: 2, medium: 2, low: 2, informational: 0 })),
  variant('full trust 1.0', (k) => void (k.scoring.fullTrustCoverage = 1)),
];

function rank(xs: number[]): number[] {
  const idx = xs.map((v, i) => [v, i] as const).sort((a, b) => a[0] - b[0]);
  const r = new Array<number>(xs.length);
  idx.forEach(([, i], pos) => (r[i] = pos));
  return r;
}
function spearman(a: number[], b: number[]): number {
  const ra = rank(a);
  const rb = rank(b);
  const n = a.length;
  const d2 = ra.reduce((s, x, i) => s + (x - rb[i]!) ** 2, 0);
  return 1 - (6 * d2) / (n * (n * n - 1));
}

const dir = path.resolve(process.argv[2] ?? 'tmp/audits');
const reports = fs
  .readdirSync(dir)
  .filter((f) => f.endsWith('.json') && f !== 'summary.json')
  .sort()
  .map((f) => ({ file: f, r: JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')) as SeoAuditReport }))
  .filter((x) => x.r.ruleResults);

const rows = reports.map(({ file, r }) => ({ file: file.replace('.json', ''), scores: variants.map((v) => computeScores(v.kb, r.ruleResults).overall.score) }));

console.log(`| report | ${variants.map((v) => v.name).join(' | ')} |`);
console.log(`|---|${variants.map(() => '---').join('|')}|`);
for (const row of rows) console.log(`| ${row.file} | ${row.scores.map((s) => (s === null ? 'n/a' : s.toFixed(1))).join(' | ')} |`);

const scored = rows.filter((r) => r.scores.every((s) => s !== null));
console.log(`\nSpearman rank correlation with baseline over ${scored.length} scored reports:`);
const base = scored.map((r) => r.scores[0] as number);
variants.slice(1).forEach((v, i) => {
  const alt = scored.map((r) => r.scores[i + 1] as number);
  const maxShift = Math.max(...scored.map((_, j) => Math.abs(alt[j]! - base[j]!)));
  console.log(`  ${v.name.padEnd(16)} rho=${spearman(base, alt).toFixed(3)}   max change ${maxShift.toFixed(1)} points`);
});
