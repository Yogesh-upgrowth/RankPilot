import type { PageMetrics } from '../../search-console/engine/opportunities';
import type { SiteTermStats } from '../../seo-improvement-strategist/engine/searchAware';
import type { Draft, PageInput } from '../../seo-improvement-strategist/engine/util';
import { parseQuery, refinementCount } from '../../site-model/engine/queryParser';
import { peerOf, scorePageQuality, type QualityFinding } from './quality';

const MARKET_SCHEMA = /product|offer|realestatelisting|residence|apartment|house|place|accommodation|singlefamilyresidence/i;

/** A page about a market (a place, a project, a configuration, listings): one whose visitors compare figures. */
export function isMarketPage(p: PageInput): boolean {
  const ex = p.report.extracted;
  let path = '';
  try {
    path = decodeURIComponent(new URL(p.url).pathname).replace(/[/_-]+/g, ' ');
  } catch {
    /* keep empty */
  }
  const f = parseQuery(`${ex.seo.title ?? ''} ${ex.headings.items.find((h) => h.level === 1)?.text ?? ''} ${path}`).facets;
  return refinementCount(f) > 0 || Boolean(f.transaction) || ex.structuredData.schemaTypes.some((t) => MARKET_SCHEMA.test(t));
}

/**
 * Page quality findings as plan recommendations, for what the other engines do not already cover (alt text, dates,
 * internal-link suggestions, headings and query gaps have their own engines): templated wording, stock phrases,
 * pages without concrete data, reused stock images, figures without a source, and forbidden RERA claims.
 * These are content changes: they go to the change pack for a person, never into an automatic pull request.
 */

const MAP: Record<string, { category: Draft['category']; impact: Draft['impact']; effort: Draft['effort'] }> = {
  'templated-wording': { category: 'content_rewrite', impact: 'high', effort: 'medium' },
  'stock-phrases': { category: 'content_rewrite', impact: 'medium', effort: 'low' },
  'few-facts': { category: 'content_update', impact: 'high', effort: 'medium' },
  'reused-images': { category: 'image_replacement', impact: 'low', effort: 'medium' },
  'no-sources': { category: 'external_reference', impact: 'medium', effort: 'low' },
  'forbidden-claims': { category: 'content_update', impact: 'high', effort: 'low' },
};

const SEVERITY: Record<QualityFinding['severity'], Draft['severity']> = { high: 'high', medium: 'medium', low: 'low' };

export function qualityRecommendations(p: PageInput, peers: PageInput[], gsc?: PageMetrics | null, site?: SiteTermStats): Draft[] {
  const q = scorePageQuality({ url: p.url, report: p.report, peers: peers.filter((x) => x.url !== p.url).map((x) => peerOf(x.url, x.report)), gsc, site });
  const out: Draft[] = [];
  const market = isMarketPage(p);
  for (const f of q.findings) {
    const m = MAP[f.id];
    if (!m || f.severity === 'low') continue;
    // "add figures" is advice for pages whose visitors compare figures, not for an explainer or a definition
    if (f.id === 'few-facts' && !market) continue;
    out.push({
      pageUrl: p.url,
      title: f.title,
      category: m.category,
      issue: f.detail,
      evidence: { sourceRuleIds: [], observed: `Page quality ${q.score}/100 (${q.grade}); ${q.dimensions.find((d) => d.id === f.dimension)?.label}: ${q.dimensions.find((d) => d.id === f.dimension)?.score}/100.`, affectedSection: 'main content', quotes: [] },
      whyItMatters: f.dimension === 'originality'
        ? 'Google indexes few pages that say what other pages already say. A page earns attention by stating what only it can.'
        : f.dimension === 'specificity'
          ? 'Buyers compare figures; a page that gives them (with their source and date) is the one they keep and return to.'
          : f.dimension === 'trust'
            ? 'Wrong or unsourced figures and registration claims cost trust, and a RERA status claim can mislead a buyer.'
            : 'Images of the page\'s own subject help visitors and image search; repeated stock images help neither.',
      recommendedAction: f.action,
      guidance: { currentValue: null, proposedValue: null, proposalBasis: null, requiredPoints: [f.action, 'Use facts from the site\'s own data or an official source; never invent figures.'] },
      impact: m.impact,
      effort: m.effort,
      confidence: 0.6,
      developerAction: false,
      origin: 'deterministic',
      scope: 'page',
      severity: SEVERITY[f.severity],
      ruleStatus: 'opportunity',
      verification: { howToVerify: 'Re-run the audit: the page quality score shows whether the finding is gone.', expectedTextPresent: [] },
    });
  }
  return out;
}
