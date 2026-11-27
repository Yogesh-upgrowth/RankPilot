import type {
  AuditIssue,
  CategoryId,
  CategoryScore,
  CheckResult,
  ExtractedPage,
  Recommendation,
  SeoAuditResult,
  Severity,
  SiteContext,
} from '../types';
import { SCHEMA_VERSION } from '../types';
import { scoreContent, scoreHeadings, scoreImages, scoreLinks, scoreStructuredData, scoreTechnical, scoreTitleMeta } from './categories';
import { mergeScoringConfig, type DeepPartial, type ScoringConfig } from './scoringConfig';

const CATEGORIES: { id: CategoryId; label: string; fn: typeof scoreTitleMeta }[] = [
  { id: 'titleMeta', label: 'Title & Meta Description', fn: scoreTitleMeta },
  { id: 'headings', label: 'Heading Structure', fn: scoreHeadings },
  { id: 'content', label: 'Content Quality & Relevance', fn: scoreContent },
  { id: 'links', label: 'Internal & External Links', fn: scoreLinks },
  { id: 'images', label: 'Image Optimization', fn: scoreImages },
  { id: 'technical', label: 'Technical SEO', fn: scoreTechnical },
  { id: 'structuredData', label: 'Structured Data', fn: scoreStructuredData },
];

const SEVERITY_ORDER: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3, info: 4 };
const round1 = (n: number) => Math.round(n * 10) / 10;

/**
 * Deterministic, rule-based on-page scoring. Same input + same config => same output.
 *
 * Category score = weight * (points earned / points possible) over *evaluated* checks. Checks that cannot be
 * evaluated (not_evaluated) are excluded rather than rewarded or punished. A category with no evaluable checks
 * (e.g. a page with no images) is marked not applicable and its weight is removed from the denominator of the total,
 * so the total is always 0-100 and never inflated by missing data.
 *
 * This is NOT Google's ranking score and makes no claim about rankings.
 */
export function scorePage(page: ExtractedPage, site: SiteContext = {}, overrides?: DeepPartial<ScoringConfig>): SeoAuditResult {
  const cfg = mergeScoringConfig(overrides);
  const categories: CategoryScore[] = [];
  const allChecks: CheckResult[] = [];

  for (const cat of CATEGORIES) {
    const checks = cat.fn({ page, site, cfg });
    const possible = checks.reduce((s, c) => s + c.pointsPossible, 0);
    const earned = checks.reduce((s, c) => s + c.pointsAwarded, 0);
    const max = cfg.weights[cat.id];
    categories.push({
      category: cat.id,
      label: cat.label,
      maxPoints: max,
      applicable: possible > 0,
      score: possible > 0 ? round1((max * earned) / possible) : 0,
      checks,
    });
    allChecks.push(...checks);
  }

  const applicable = categories.filter((c) => c.applicable);
  const denom = applicable.reduce((s, c) => s + c.maxPoints, 0);
  const numer = applicable.reduce((s, c) => s + c.score, 0);
  const totalScore = denom > 0 ? Math.round((numer / denom) * 100) : 0;

  const problems = allChecks
    .filter((c) => c.status === 'fail' || c.status === 'warn' || c.status === 'review')
    .sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);

  const issues: AuditIssue[] = problems.map((c) => ({
    checkId: c.id,
    category: c.category,
    severity: c.severity,
    message: c.title,
    evidence: c.evidence,
  }));
  const recommendations: Recommendation[] = problems
    .filter((c) => c.recommendation)
    .map((c) => ({ checkId: c.id, severity: c.severity, action: c.recommendation! }));

  const unreadable = site.extraction && site.extraction.status !== 'good';
  const reliability = unreadable
    ? {
        reliable: false,
        reasons: [
          `Extraction ${site.extraction!.status} (${site.extraction!.reasons.join(', ') || 'unknown'}). The score reflects the HTML that was received, not necessarily the page users see.`,
          ...(site.extraction!.reasons.some((r) => r === 'js_dependent' || r === 'empty_body')
            ? ['The page appears to render its content with JavaScript. Check that the Playwright fallback (ENABLE_PLAYWRIGHT_FALLBACK, on by default) has a working Chrome/Chromium/Edge, or enable Firecrawl, then re-run.']
            : []),
        ],
      }
    : { reliable: true, reasons: [] };

  return {
    schemaVersion: SCHEMA_VERSION,
    scoreType: 'rankpilot_on_page_v1',
    totalScore,
    categories,
    checks: allChecks,
    issues,
    recommendations,
    offPage: { available: false, reason: 'No off-page provider configured (Module 1 does not call paid backlink APIs)' },
    semanticAnalysis: { available: false, reason: 'AI semantic relevance analysis is not part of Module 1' },
    reliability,
    auditedAt: new Date().toISOString(),
  };
}
