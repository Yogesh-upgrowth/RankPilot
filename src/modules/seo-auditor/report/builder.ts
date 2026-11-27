import { config } from '../../../config';
import { METHODOLOGY, ruleWeight, type ScoreSet } from '../scoring/engine';
import { buildRankingReadiness } from './rankingDrivers';
import { buildPageOpportunities } from './opportunities';
import {
  REPORT_SCHEMA_VERSION,
  type AiUsageSummary,
  type AuditInput,
  type ExtractedSnapshot,
  type Finding,
  type KnowledgeBase,
  type Recommendation,
  type RuleResult,
  type ScanEvidence,
  type SeoAuditReport,
  type Severity,
} from '../types';

const SEVERITY_ORDER: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3, informational: 4 };
const bySeverity = (a: RuleResult, b: RuleResult) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || a.ruleId.localeCompare(b.ruleId);

/** Estimated effort to act on a finding. A rough, documented guide for ordering recommendations, not a measurement. */
export const EFFORT: Record<string, 'low' | 'medium' | 'high'> = {
  'TECH-001': 'high', 'TECH-002': 'medium', 'TECH-003': 'low', 'TECH-004': 'low', 'TECH-005': 'high', 'TECH-006': 'low', 'TECH-007': 'low', 'TECH-008': 'low',
  'TECH-010': 'high', 'TECH-011': 'medium', 'TECH-012': 'high', 'TECH-014': 'low', 'TECH-015': 'medium', 'TECH-016': 'low', 'TECH-032': 'high', 'TECH-017': 'medium', 'TECH-018': 'medium', 'TECH-019': 'low', 'TECH-020': 'high', 'TECH-021': 'low', 'TECH-022': 'low', 'TECH-023': 'medium', 'TECH-024': 'medium', 'TECH-025': 'medium', 'ONP-012': 'medium', 'LNK-006': 'high', 'LNK-007': 'medium', 'LNK-008': 'low', 'CQ-013': 'low', 'TECH-026': 'medium', 'TECH-027': 'low', 'TECH-028': 'medium', 'TECH-029': 'low', 'SD-009': 'medium', 'ONP-013': 'low', 'TECH-030': 'medium', 'TECH-031': 'low',
  'ONP-001': 'low', 'ONP-002': 'low', 'ONP-003': 'low', 'ONP-004': 'low', 'ONP-005': 'low', 'ONP-006': 'low', 'ONP-007': 'low', 'ONP-008': 'medium', 'ONP-009': 'medium', 'ONP-010': 'medium', 'ONP-011': 'low',
  'CQ-001': 'high', 'CQ-002': 'medium', 'CQ-003': 'low', 'CQ-004': 'low', 'CQ-005': 'low', 'CQ-006': 'medium', 'CQ-007': 'medium', 'CQ-008': 'high', 'CQ-009': 'high', 'CQ-010': 'medium',
  'SI-001': 'low', 'SI-002': 'low', 'SI-003': 'medium', 'SI-004': 'high',
  'LNK-001': 'medium', 'LNK-002': 'medium', 'LNK-003': 'medium', 'LNK-004': 'low', 'LNK-005': 'low',
  'SD-002': 'low', 'SD-003': 'low', 'SD-004': 'low', 'SD-005': 'low', 'SD-006': 'medium',
  'AIO-001': 'low', 'AIO-002': 'high', 'AIO-003': 'low', 'AIO-004': 'medium',
  'SPM-001': 'medium', 'SPM-002': 'low', 'SPM-003': 'low',
};
const EFFORT_COST = { low: 1, medium: 1.5, high: 2.5 };

export const toFinding = (r: RuleResult): Finding => ({
  ruleId: r.ruleId,
  ruleName: r.ruleName,
  category: r.category,
  status: r.status,
  severity: r.severity,
  problem: r.status === 'passed' ? r.ruleName : r.reason,
  evidence: r.evidence,
  explanation: r.reason,
  recommendedAction: r.recommendation,
  source: r.source,
  confidence: r.confidence,
  validationMethod: r.validationMethod,
  affects: { seo: r.scoring.seo, aio: r.scoring.aio },
});

function buildRecommendations(kb: KnowledgeBase, results: RuleResult[]): Recommendation[] {
  const credit = kb.scoring.statusCredit;
  const items = results
    .filter((r) => (r.status === 'failed' || r.status === 'warning') && r.recommendation && r.severity !== 'informational')
    .map((r) => {
      const w = ruleWeight(kb, r.ruleId, kb.scoring.severityWeights);
      const effort = EFFORT[r.ruleId] ?? 'medium';
      const impact = w * (1 - credit[r.status as 'failed' | 'warning']) * (r.scoring.seo || r.scoring.aio ? 1 : 0.5);
      const priority = (impact * Math.max(r.confidence, 0.3)) / EFFORT_COST[effort];
      return { r, effort, impact, priority };
    })
    .sort((a, b) => b.priority - a.priority || bySeverity(a.r, b.r));
  return items.map(({ r, effort, impact, priority }, i) => ({
    rank: i + 1,
    ruleId: r.ruleId,
    title: r.ruleName,
    action: r.recommendation!,
    severity: r.severity,
    scoreImpact: Math.round(impact * 100) / 100,
    confidence: r.confidence,
    effort,
    priorityScore: Math.round(priority * 100) / 100,
    source: r.source,
    appliedAutomatically: false as const,
  }));
}

function buildSnapshot(scan: ScanEvidence): ExtractedSnapshot {
  const max = config.audit.evidenceMaxTextChars;
  const page = scan.page;
  const text = page.content.article.text || '';
  const links = page.links.items;
  const images = page.images;
  const jsonLdText = JSON.stringify(page.structuredData.jsonLd);
  const jsonLdTruncated = jsonLdText.length > 20000;
  return {
    seo: page.seo,
    headings: { items: page.headings.items.slice(0, 150), counts: page.headings.counts },
    mainContent: { method: page.content.article.method, wordCount: page.content.article.wordCount, paragraphCount: page.content.article.paragraphCount, text: text.slice(0, max), textTruncated: text.length > max, byline: page.content.article.byline },
    links: { total: links.length, internal: page.links.internalCount, external: page.links.externalCount, items: links.slice(0, 200).map((l) => ({ href: l.href, anchorText: l.anchorText.slice(0, 120), isInternal: l.isInternal, rel: l.rel })), itemsTruncated: links.length > 200 },
    images: { total: images.length, withoutAltAttribute: images.filter((i) => !i.hasAltAttribute).length, items: images.slice(0, 150).map((i) => ({ src: i.src, alt: i.alt, hasAltAttribute: i.hasAltAttribute, width: i.width, height: i.height, loading: i.loading })), itemsTruncated: images.length > 150 },
    structuredData: {
      jsonLdBlocks: page.structuredData.jsonLd.length,
      jsonLdParseErrors: page.structuredData.jsonLdParseErrors,
      schemaTypes: page.structuredData.schemaTypes,
      microdataTypes: scan.extras.microdataTypes,
      rdfaTypes: scan.extras.rdfaTypes,
      jsonLd: jsonLdTruncated ? [] : page.structuredData.jsonLd,
      jsonLdTruncated,
      openGraph: page.structuredData.openGraph,
      twitterCard: page.structuredData.twitterCard,
    },
    author: scan.extras.author,
    datePublished: scan.extras.datePublished,
    dateModified: scan.extras.dateModified,
    robotsTxt: scan.robotsTxt,
    sitemap: scan.sitemap,
    linkCheck: scan.linkCheck,
    pageSpeed: scan.pageSpeed,
    redirectChain: scan.redirectChain,
  };
}

export interface BuildReportArgs {
  auditId: string;
  input: AuditInput;
  scan: ScanEvidence;
  kb: KnowledgeBase;
  results: RuleResult[];
  scores: ScoreSet;
  ai: AiUsageSummary;
  disabledRules: string[];
  auditedAt: Date;
}

export function buildReport(a: BuildReportArgs): SeoAuditReport {
  const { scan, results, scores, kb } = a;
  const sorted = [...results].sort(bySeverity);
  const failed = sorted.filter((r) => r.status === 'failed');
  const warnings = sorted.filter((r) => r.status === 'warning');
  const issue = (r: RuleResult) => r.status === 'failed' || r.status === 'warning';
  const technicalCats = new Set(['technical_seo', 'structured_data', 'internal_linking']);
  const contentCats = new Set(['on_page_seo', 'content_quality', 'search_intent']);

  const limitations: string[] = [
    ...scan.scannerLimitations,
    'Scores are RankPilot\'s internal assessment built from Google\'s published guidance. They are not Google ranking scores and do not predict ranking positions.',
    `${scores.coverage.needsManualReview} check${scores.coverage.needsManualReview === 1 ? '' : 's'} need human judgement (listed under unverifiable checks) and are not scored.`,
  ];
  if (scores.coverage.dataUnavailable) limitations.push(`${scores.coverage.dataUnavailable} check${scores.coverage.dataUnavailable === 1 ? '' : 's'} could be verified but lacked the data or were not requested (for example AI review, PageSpeed data, a target keyword).`);
  if (scan.linkCheck.enabled && scan.linkCheck.notChecked) limitations.push(`Only ${scan.linkCheck.checked.length} of ${scan.linkCheck.uniqueDestinations} unique link destinations were checked (limit ${config.audit.linkCheckMax}).`);
  if (a.disabledRules.length) limitations.push(`Disabled rules were not evaluated: ${a.disabledRules.join(', ')}.`);
  if (!a.input.options.aiAssist) limitations.push('AI-assisted editorial checks (originality, helpfulness, writing quality, intent match) were not requested.');
  else if (a.ai.synthetic) limitations.push('The AI review used the mock provider; its output is synthetic and was not used as evidence.');

  return {
    schemaVersion: REPORT_SCHEMA_VERSION,
    auditId: a.auditId,
    overview: {
      submittedUrl: scan.requestedUrl,
      finalUrl: scan.finalUrl,
      auditedAt: a.auditedAt.toISOString(),
      pageTitle: scan.page.seo.title,
      httpStatus: scan.statusCode,
      knowledgeBaseVersion: kb.version,
      scoringVersion: kb.scoring.version,
      overallSeoScore: scores.overall.score,
      overallRating: scores.overall.rating,
      scoreLabel: 'Technical and on-page health, from the checks that could be verified. It is not a ranking prediction: see rankingReadiness for the ranking drivers that were not assessed.',
      aioReadinessScore: scores.aio.score,
      aioRating: scores.aio.rating,
      coveragePct: scores.coverage.coveragePct,
      reviewCoveragePct: scores.coverage.reviewCoveragePct,
      inputs: { targetKeyword: a.input.targetKeyword ?? null, targetAudience: a.input.targetAudience ?? null, contentType: a.input.contentType ?? null, options: a.input.options },
      notAFlag: 'Internal RankPilot assessment, not a Google ranking score.',
      limitations,
    },
    scores: {
      methodology: METHODOLOGY,
      overall: scores.overall,
      aio: scores.aio,
      categories: scores.categories,
      weights: { ...kb.scoring.seoCategoryWeights, severity_critical: kb.scoring.severityWeights.critical, severity_high: kb.scoring.severityWeights.high, severity_medium: kb.scoring.severityWeights.medium, severity_low: kb.scoring.severityWeights.low },
      caveat: 'Scores are reproducible for the same evidence, rule set and scoring version. They summarise checks; the individual findings are the substance of the audit.',
    },
    coverage: scores.coverage,
    rankingReadiness: buildRankingReadiness(results, a.input),
    improvementOpportunities: buildPageOpportunities(results, { wordCount: scan.page.content.article.wordCount, hasKeyword: !!a.input.targetKeyword, indexable: !results.some((r) => ['TECH-001', 'TECH-003', 'TECH-004'].includes(r.ruleId) && r.status === 'failed') }),
    criticalFindings: failed.filter((r) => r.severity === 'critical' || r.severity === 'high').map(toFinding),
    passedChecks: sorted.filter((r) => r.status === 'passed').map(toFinding),
    warnings: warnings.map(toFinding),
    failedChecks: failed.map(toFinding),
    unverifiableChecks: sorted.filter((r) => r.status === 'not_verifiable').map(toFinding),
    technicalFindings: sorted.filter((r) => issue(r) && technicalCats.has(r.category)).map(toFinding),
    contentFindings: sorted.filter((r) => issue(r) && contentCats.has(r.category)).map(toFinding),
    aioFindings: sorted.filter((r) => (r.category === 'aio_readiness' || r.scoring.aio) && r.status !== 'not_applicable').map(toFinding),
    recommendations: buildRecommendations(kb, results),
    ruleResults: results,
    extracted: buildSnapshot(scan),
    technicalObservations: {
      httpStatus: scan.statusCode,
      requestedUrl: scan.requestedUrl,
      httpFinalUrl: scan.httpFinalUrl,
      renderedFinalUrl: scan.finalUrl,
      clientSideRedirectTo: scan.clientSideRedirectTo,
      redirectChain: scan.redirectChain,
      contentType: scan.contentType,
      htmlBytes: scan.attempts[0]?.htmlBytes ?? scan.page.technical.htmlBytes,
      language: scan.language,
      charset: scan.page.seo.charset,
      viewport: scan.page.seo.viewport,
      canonical: scan.page.seo.canonical,
      robotsMeta: scan.page.seo.robots.raw,
      xRobotsTag: scan.xRobotsTag,
      hreflang: scan.page.seo.hreflang.length,
      headingCounts: scan.page.headings.counts,
      structuredDataTypes: [...new Set([...scan.page.structuredData.schemaTypes, ...scan.extras.microdataTypes, ...scan.extras.rdfaTypes])],
      robotsTxt: scan.robotsTxt.status,
      sitemapFound: scan.sitemap.found,
      jsDependent: scan.jsDependent,
      renderedWithBrowser: scan.renderedWithBrowser,
      extractionStatus: scan.extractionStatus,
      extractionReasons: scan.qualityReasons,
      adMarkers: scan.extras.adMarkers,
    },
    ai: a.ai,
    scanner: { provider: scan.provider, renderedWithBrowser: scan.renderedWithBrowser, jsDependent: scan.jsDependent, providerTrail: scan.providerTrail, timingsMs: scan.timings, limitations: scan.scannerLimitations },
  };
}

/** A readable Markdown rendering of the report (same data as the JSON). */
export function reportToMarkdown(r: SeoAuditReport): string {
  const o = r.overview;
  const L: string[] = [];
  const f = (x: Finding) => `- **${x.ruleId} ${x.ruleName}** _(${x.severity}, ${x.status}, ${x.validationMethod}, confidence ${x.confidence})_\n  - ${x.explanation}\n  - Evidence: \`${JSON.stringify(x.evidence.observed ?? null).slice(0, 300)}\`${x.recommendedAction ? `\n  - Recommended: ${x.recommendedAction}` : ''}\n  - Source: [${x.source.title}](${x.source.url}) — ${x.source.section}`;
  L.push(`# SEO & AIO audit: ${o.pageTitle ?? o.finalUrl}`);
  L.push(`Submitted: ${o.submittedUrl}  \nFinal URL: ${o.finalUrl}  \nAudited: ${o.auditedAt}  \nHTTP status: ${o.httpStatus}  \nKnowledge base ${o.knowledgeBaseVersion}, scoring ${o.scoringVersion}`);
  L.push(`\n> ${o.notAFlag}`);
  L.push(`\n## Scores\n- **Technical and on-page health (overall SEO score):** ${o.overallSeoScore ?? 'not available'}${o.overallRating ? ` (${o.overallRating})` : ''}\n- **AIO readiness:** ${o.aioReadinessScore ?? 'not available'}${o.aioRating ? ` (${o.aioRating})` : ''}\n- **Coverage:** ${o.coveragePct ?? 'n/a'}% of verifiable checks evaluated (${o.reviewCoveragePct ?? 'n/a'}% of all applicable checks)`);
  L.push('\n| Category | Score | Weight used | Coverage | Confidence |\n|---|---|---|---|---|');
  for (const c of r.scores.categories) L.push(`| ${c.label} | ${c.score ?? '—'} | ${c.effectiveWeight}/${c.baseWeight} | ${c.coverage === null ? '—' : `${Math.round(c.coverage * 100)}%`} | ${c.confidence} |`);
  if (r.scores.overall.capsApplied.length) L.push(`\n**Cap applied:** ${r.scores.overall.note}`);
  L.push(`\n## Ranking drivers: what this audit could and could not see\n${r.rankingReadiness.summary}\n\n${r.rankingReadiness.drivers.map((d) => `- **${d.name}**: ${d.status.replace(/_/g, ' ')}${d.issuesFound ? `, ${d.issuesFound} issue${d.issuesFound === 1 ? '' : 's'}` : ''}${d.whatItTakes ? ` - ${d.whatItTakes}` : ''}`).join('\n')}`);
  L.push(`\n## What to do next (beyond the failed and warned checks)\n${r.improvementOpportunities.map((x) => `- **${x.title}** (${x.impact} impact, ${x.kind.replace('_', ' ')}): ${x.action} ${x.why}`).join('\n') || 'None.'}`);
  L.push(`\n## Critical findings\n${r.criticalFindings.length ? r.criticalFindings.map(f).join('\n') : 'None.'}`);
  L.push(`\n## Warnings and opportunities\n${r.warnings.length ? r.warnings.map(f).join('\n') : 'None.'}`);
  L.push(`\n## Passed checks\n${r.passedChecks.map((x) => `- ${x.ruleId} ${x.ruleName}`).join('\n') || 'None.'}`);
  L.push(`\n## Unverifiable checks\n${r.unverifiableChecks.map((x) => `- **${x.ruleId} ${x.ruleName}**: ${x.explanation}`).join('\n') || 'None.'}`);
  L.push(`\n## Recommendations (not applied automatically)\n${r.recommendations.map((x) => `${x.rank}. **${x.title}** (${x.severity}, effort ${x.effort}) — ${x.action}`).join('\n') || 'None.'}`);
  L.push(`\n## Limitations\n${o.limitations.map((x) => `- ${x}`).join('\n')}`);
  return L.join('\n');
}
