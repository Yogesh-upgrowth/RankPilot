import type { AuditInput, RankingDriver, RankingReadiness, RuleResult } from '../types';

interface DriverDef {
  id: string;
  name: string;
  /** what this driver is, in terms of ranking and indexing */
  why: string;
  ruleIds: string[];
  /** what is needed for the audit to assess it when it could not (null when the checks need nothing more) */
  whatItTakes: string | null;
}

/**
 * The things that decide whether a page is indexed and where it ranks, and which of them this audit can see. The headline score is
 * computed from the rule checks only, so it says nothing about the drivers that have no rules (competitors, authority, Search Console).
 * Listing them is how the report avoids implying that a high score means a high ranking.
 */
const DRIVERS: DriverDef[] = [
  { id: 'indexability', name: 'Crawlability and indexability', why: 'A page that cannot be crawled or is excluded from the index cannot rank at all.', ruleIds: ['TECH-001', 'TECH-003', 'TECH-004', 'TECH-005', 'TECH-006', 'TECH-007', 'TECH-008', 'TECH-011', 'TECH-010'], whatItTakes: null },
  { id: 'on_page', name: 'On-page signals and URL', why: 'Titles, descriptions, headings and URLs tell Google what the page is about and shape the result shown.', ruleIds: ['ONP-001', 'ONP-002', 'ONP-003', 'ONP-004', 'ONP-005', 'ONP-006', 'ONP-007', 'ONP-008', 'ONP-010', 'ONP-012'], whatItTakes: null },
  { id: 'structured_data', name: 'Structured data', why: 'Valid markup makes a page eligible for rich results and helps Google understand it.', ruleIds: ['SD-001', 'SD-002', 'SD-003', 'SD-004', 'SD-005'], whatItTakes: null },
  { id: 'links', name: 'Internal and outbound links', why: 'Links are how Google discovers pages and understands their importance within the site.', ruleIds: ['LNK-001', 'LNK-002', 'LNK-003', 'LNK-004', 'LNK-005'], whatItTakes: null },
  { id: 'page_experience', name: 'Page experience (Core Web Vitals)', why: 'Speed and stability affect user experience and are used by Google\'s ranking systems.', ruleIds: ['TECH-012'], whatItTakes: 'Set PAGESPEED_API_KEY (a free Google Cloud key) so real Core Web Vitals can be measured; without it the free quota is often exhausted.' },
  { id: 'content_quality', name: 'Content quality, originality and expertise', why: 'Helpful, original, expert content is what Google\'s ranking systems reward most.', ruleIds: ['CQ-007', 'CQ-008', 'CQ-009', 'CQ-011', 'CQ-012'], whatItTakes: 'Enable the AI-assisted review (an AI provider key and aiAssist on the audit). Without it, originality, helpfulness and expertise are not judged.' },
  { id: 'search_intent', name: 'Search intent and keyword targeting', why: 'A page ranks for a query only when it answers what searchers want.', ruleIds: ['SI-001', 'SI-002', 'SI-003', 'SI-004'], whatItTakes: 'Provide a target keyword and content type with the audit; the intent checks need them.' },
  { id: 'competitors', name: 'Competitor comparison', why: 'Ranking is relative: a page needs to cover the topic better than the pages currently ranking.', ruleIds: [], whatItTakes: 'Not part of a single audit. Run the competitor analysis (the /analyze page does it after the audit, or POST /api/v1/competitor-benchmarks): it compares the page with the top Google results (needs DataForSEO credentials) and any competitor pages you name.' },
  { id: 'authority', name: 'Backlinks and site authority', why: 'Links from other sites are a major ranking input and cannot be seen from the page itself.', ruleIds: [], whatItTakes: 'Needs a backlink data provider. Not built yet.' },
  { id: 'search_console', name: 'Real indexing status, queries and positions', why: 'Only Google knows whether a page is indexed, which canonical it chose, and where it ranks.', ruleIds: [], whatItTakes: 'Not part of a single audit. Connect Google Search Console on the /analyze page (read-only access to a property you own) to see real queries, clicks and positions, and URL Inspection results.' },
];

export function buildRankingReadiness(results: RuleResult[], input: Pick<AuditInput, 'targetKeyword'>): RankingReadiness {
  const byId = new Map(results.map((r) => [r.ruleId, r]));
  const drivers: RankingDriver[] = DRIVERS.map((d) => {
    const rs = d.ruleIds.map((id) => byId.get(id)).filter((r): r is RuleResult => !!r);
    const evaluated = rs.filter((r) => ['passed', 'warning', 'failed'].includes(r.status));
    const unverified = rs.filter((r) => r.status === 'not_verifiable');
    const status: RankingDriver['status'] = !d.ruleIds.length || !evaluated.length ? 'not_assessed' : unverified.length ? 'partly_assessed' : 'assessed';
    const issues = evaluated.filter((r) => r.status !== 'passed').length;
    let takes = status === 'assessed' ? null : d.whatItTakes;
    if (d.id === 'search_intent' && input.targetKeyword) takes = status === 'assessed' ? null : 'The intent checks that remain need the AI-assisted review (an AI provider key).';
    return { id: d.id, name: d.name, why: d.why, status, checksEvaluated: evaluated.length, checksUnverified: unverified.length, issuesFound: issues, whatItTakes: takes };
  });
  const assessed = drivers.filter((d) => d.status === 'assessed').length;
  const partly = drivers.filter((d) => d.status === 'partly_assessed').length;
  const not = drivers.filter((d) => d.status === 'not_assessed');
  const gaps = [...drivers.filter((d) => d.status === 'partly_assessed'), ...not].map((d) => d.name.toLowerCase());
  return {
    assessedCount: assessed,
    partlyAssessedCount: partly,
    totalCount: drivers.length,
    summary: `The headline score measures technical and on-page health from checks that could be verified. It fully covers ${assessed} of ${drivers.length} ranking drivers${partly ? ` and partly covers ${partly}` : ''}. Not assessed: ${gaps.length ? gaps.join('; ') : 'none'}. Those decide where a page ranks, so a high score does not mean a high ranking.`,
    drivers,
  };
}
