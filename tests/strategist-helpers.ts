import { evaluateRules } from '../src/modules/seo-auditor/evaluators/engine';
import { getKnowledgeBase } from '../src/modules/seo-auditor/knowledge';
import { buildReport } from '../src/modules/seo-auditor/report/builder';
import { computeScores } from '../src/modules/seo-auditor/scoring/engine';
import type { SeoAuditReport } from '../src/modules/seo-auditor/types';
import type { PageInput } from '../src/modules/seo-improvement-strategist/engine/util';
import { baseInput, makeScan, type MakeScanOpts } from './auditor-helpers';

/** A real Agent 1 report (the same builder the service uses) for an HTML fixture, without any network access. */
export function reportFor(html: string, url: string, scan: MakeScanOpts = {}, input: Parameters<typeof baseInput>[0] = {}): SeoAuditReport {
  const kb = getKnowledgeBase();
  const s = makeScan(html, { ...scan, url });
  const inp = baseInput({ url, ...input });
  const { results, disabled } = evaluateRules(kb, inp, s, null) as { results: SeoAuditReport['ruleResults']; disabled?: string[] };
  const scores = computeScores(kb, results);
  return buildReport({ auditId: `a${Math.abs(hash(url)).toString(16).padStart(24, '0').slice(0, 24)}`, input: inp, scan: s, kb, results, scores, ai: { requested: false, ran: false, provider: null, model: null, synthetic: false, inputTokens: 0, outputTokens: 0, estimatedCostUsd: null, note: null }, disabledRules: disabled ?? [], auditedAt: new Date('2026-11-18T00:00:00Z') });
}

const hash = (s: string) => [...s].reduce((h, c) => (h * 31 + c.charCodeAt(0)) | 0, 7);

export const pageFor = (html: string, url: string, scan: MakeScanOpts = {}, input: Parameters<typeof baseInput>[0] = {}): PageInput => {
  const report = reportFor(html, url, scan, input);
  return { auditId: report.auditId, url, report };
};

/** Natural-sounding sentences so section and quote logic sees real prose, not filler tokens. */
export const prose = (n: number, topic = 'the topic') =>
  Array.from({ length: n }, (_, i) => `Sentence ${i + 1} explains one practical detail about ${topic} in plain words so the reader can act on it.`).join(' ');

export const doc = (o: { title?: string | null; description?: string | null; h1?: string | null; body: string; head?: string; canonical?: string }) =>
  `<!doctype html><html lang="en"><head><meta charset="utf-8">${o.title === null ? '' : `<title>${o.title ?? 'Page'}</title>`}${o.description === null ? '' : `<meta name="description" content="${o.description ?? 'A useful description of what this page covers for visitors who want details.'}">`}<meta name="viewport" content="width=device-width, initial-scale=1">${o.canonical ? `<link rel="canonical" href="${o.canonical}">` : ''}${o.head ?? ''}</head><body><main>${o.h1 === null ? '' : `<h1>${o.h1 ?? 'Page heading'}</h1>`}${o.body}</main></body></html>`;
