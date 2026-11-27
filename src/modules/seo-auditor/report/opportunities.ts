import type { ImprovementOpportunity, RuleResult } from '../types';

const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/**
 * A page's to-do list beyond its failed and warned checks. Built only from evidence already in the audit; it never changes a score.
 * - optional: improvements Google calls optional (recommended structured-data properties, informational checks) and a depth hint for short pages
 * - needs_data: what a clean page still needs to rank, which this audit cannot supply (a target query, Search Console)
 */
export function buildPageOpportunities(results: RuleResult[], ctx: { wordCount: number; hasKeyword: boolean; indexable: boolean }): ImprovementOpportunity[] {
  const out: ImprovementOpportunity[] = [];
  const by = new Map(results.map((r) => [r.ruleId, r]));

  const sd5 = by.get('SD-005');
  if (sd5 && sd5.status === 'passed' && /optional/i.test(sd5.reason)) {
    out.push({
      id: 'optional-structured-data',
      title: 'Add optional structured-data properties where they are accurate',
      why: "Google lists these as recommended: they are not required, but complete and accurate markup helps Google understand the page and can improve how it appears.",
      action: 'Add only properties you can fill truthfully (for example contact email or founding date on an Organization). Skip any you cannot support.',
      impact: 'low',
      kind: 'optional',
      evidence: clip(sd5.reason, 220),
      ruleIds: ['SD-005'],
    });
  }

  for (const r of results) {
    if (r.severity !== 'informational' || r.status !== 'warning') continue;
    out.push({ id: `info-${r.ruleId}`, title: r.ruleName, why: 'An optional best practice from Google documentation.', action: r.recommendation ?? 'See the finding for details.', impact: 'low', kind: 'optional', evidence: clip(r.reason, 220), ruleIds: [r.ruleId] });
  }

  const cq1 = by.get('CQ-001');
  if (ctx.wordCount > 0 && ctx.wordCount < 300 && cq1 && cq1.status === 'passed') {
    out.push({
      id: 'content-depth',
      title: 'Check whether the page covers its topic as fully as the pages that rank',
      why: 'Google sets no ideal length, but a short page rarely answers a query as completely as the pages already ranking for it.',
      action: 'Search the page\'s target query, note what the top results cover that this page does not (details, examples, FAQs, data), and add what is missing.',
      impact: 'medium',
      kind: 'optional',
      evidence: `The main content is about ${ctx.wordCount} words.`,
      ruleIds: ['CQ-001'],
    });
  }

  if (!ctx.hasKeyword) {
    out.push({
      id: 'target-query',
      title: 'Choose one target search query for this page',
      why: 'A page ranks for a query only when it answers what searchers want. Without a target query the search-intent checks cannot run and are not scored.',
      action: 'Decide the main query (what a searcher would type), then audit again with it so title, headings and content can be checked against it.',
      impact: 'high',
      kind: 'needs_data',
      evidence: 'No target keyword was supplied with this audit.',
      ruleIds: ['SI-001', 'SI-002', 'SI-003', 'SI-004'],
    });
  }

  out.push({
    id: 'search-console',
    title: ctx.indexable ? 'Connect Search Console to confirm the page is indexed and see how it performs' : 'Confirm in Search Console why the page is not indexed',
    why: 'Only Google knows whether a page is indexed, which canonical it chose, and which queries it appears for and at what position. A clean score cannot tell you this.',
    action: 'Run URL Inspection on this URL in Search Console and read the Page indexing and Performance reports. Direct Search Console data is not connected to RankPilot yet.',
    impact: 'high',
    kind: 'needs_data',
    evidence: 'Search Console data is not part of this audit.',
    ruleIds: [],
  });

  const order = { high: 0, medium: 1, low: 2 } as const;
  return out.sort((a, b) => order[a.impact] - order[b.impact]);
}
