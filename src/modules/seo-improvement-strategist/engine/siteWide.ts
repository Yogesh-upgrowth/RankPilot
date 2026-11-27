import { EFFORT } from '../../seo-auditor/report/builder';
import type { SiteSummary } from '../../seo-auditor/types/site';
import type { RecCategory } from '../types';
import { BLOCKER_RULES } from './auditInterpreter';
import { clip, oneLine, type Draft, type PageInput } from './util';
import { altProblemImages, imageKey } from './visuals';

/** Category for rules that a specialist generator owns, used when the same rule repeats across pages and becomes one site-wide item. */
const SPECIALIST_CATEGORY: Record<string, RecCategory> = {
  'ONP-001': 'metadata_improvement', 'ONP-002': 'metadata_improvement', 'ONP-003': 'metadata_improvement', 'ONP-004': 'metadata_improvement', 'ONP-005': 'metadata_improvement', 'ONP-006': 'metadata_improvement',
  'ONP-007': 'heading_improvement', 'ONP-008': 'heading_improvement', 'ONP-009': 'image_alt_text', 'AIO-005': 'image_addition',
  'CQ-001': 'content_addition', 'CQ-003': 'content_removal', 'CQ-005': 'freshness_update', 'CQ-013': 'freshness_update', 'LNK-001': 'internal_linking', 'LNK-002': 'internal_linking',
};
const DEVELOPER_PREFIX = /^(TECH|SD)-/;

/** A rule must repeat on at least this many pages, and on this share of the audited pages, to become one site-wide item. */
export const REPEAT_MIN_PAGES = 3;
export const REPEAT_MIN_SHARE = 0.4;

const originOf = (pages: PageInput[]) => {
  try {
    return `${new URL(pages[0]!.url).origin}/`;
  } catch {
    return pages[0]!.url;
  }
};

export interface SiteWide {
  drafts: Draft[];
  /** rule ids now covered by a site-wide item: the per-page items that rest only on these rules are dropped */
  coveredRules: Set<string>;
  /** image files (see imageKey) whose alt-text problem is reported once site-wide: per-page alt items that only concern these are dropped */
  sharedImageKeys: Set<string>;
}

/**
 * One recommendation per site-wide cause instead of one per page. Two sources: a rule that fails or warns on many audited
 * pages (a template-level problem) and the cross-page findings of the site audit (duplicate titles, near-duplicate text, shared
 * canonicals). Whether to merge similar pages is never decided here: the item asks for the intent of each page to be compared first.
 */
export function siteWideRecommendations(pages: PageInput[], summary: SiteSummary | null): SiteWide {
  const drafts: Draft[] = [];
  const covered = new Set<string>();
  const sharedImageKeys = new Set<string>();
  if (pages.length < 2) return { drafts, coveredRules: covered, sharedImageKeys };
  const root = originOf(pages);
  const n = pages.length;

  // ---- one rule, many pages
  const tally = new Map<string, { urls: string[]; reasons: string[]; failed: boolean; sample: PageInput['report']['ruleResults'][number] }>();
  for (const pg of pages) {
    for (const r of pg.report.ruleResults) {
      if (r.synthetic || (r.status !== 'failed' && r.status !== 'warning') || r.severity === 'informational') continue;
      const e = tally.get(r.ruleId) ?? { urls: [], reasons: [], failed: false, sample: r };
      e.urls.push(pg.url);
      if (e.reasons.length < 3) e.reasons.push(`${pg.url}: ${clip(oneLine(r.reason), 110)}`);
      if (r.status === 'failed') e.failed = true;
      tally.set(r.ruleId, e);
    }
  }
  for (const [ruleId, e] of tally) {
    if (e.urls.length < REPEAT_MIN_PAGES || e.urls.length / n < REPEAT_MIN_SHARE) continue;
    covered.add(ruleId);
    const r = e.sample;
    const category: RecCategory = SPECIALIST_CATEGORY[ruleId] ?? (r.category === 'structured_data' ? 'structured_data' : r.category === 'technical_seo' ? 'technical_seo' : r.category === 'aio_readiness' ? 'aio_improvement' : r.category === 'internal_linking' ? 'internal_linking' : 'content_update');
    drafts.push({
      scope: 'site',
      pageUrl: root,
      affectedUrls: e.urls,
      title: `Fix "${r.ruleName}" once for all ${e.urls.length} pages that share it`,
      category,
      issue: `${e.urls.length} of ${n} audited pages ${e.failed ? 'fail' : 'are warned on'} "${r.ruleName}", which points to a shared template or habit and not ${e.urls.length} separate mistakes.`,
      evidence: { sourceRuleIds: [ruleId], observed: e.reasons.join(' | '), affectedSection: null, quotes: [] },
      whyItMatters: `Google's documentation (${r.source.title}) sets this expectation; fixing the shared cause fixes every affected page at once.`,
      recommendedAction: `${r.recommendation ?? 'Resolve the finding.'} Make the change in the shared template or content process where possible, then re-audit the listed pages.`,
      guidance: { requiredPoints: ['Find where the pages share this (template, CMS field, writing habit).', 'Fix it there, not page by page.'] },
      impact: 'high',
      effort: EFFORT[ruleId] ?? 'medium',
      confidence: 0.85,
      developerAction: DEVELOPER_PREFIX.test(ruleId),
      affectedComponent: typeof r.evidence?.location === 'string' ? r.evidence.location : null,
      severity: r.severity,
      ruleStatus: e.failed ? 'failed' : 'warning',
      pages: e.urls.length,
      blocksIndexing: e.failed && BLOCKER_RULES.has(ruleId),
      verification: { howToVerify: `Re-run the site audit: ${ruleId} should pass on all ${e.urls.length} listed pages.`, reauditRules: [ruleId] },
    });
  }

  // ---- one shared image (for example the site logo in the template) with the same alt problem on many pages
  if (!covered.has('ONP-009')) {
    const byImage = new Map<string, { urls: Set<string>; src: string; noAlt: boolean }>();
    for (const pg of pages) {
      for (const img of altProblemImages(pg.report)) {
        const key = imageKey(img.src, pg.url);
        const e = byImage.get(key) ?? { urls: new Set<string>(), src: img.src, noAlt: !img.hasAltAttribute };
        e.urls.add(pg.url);
        byImage.set(key, e);
      }
    }
    for (const [key, e] of byImage) {
      if (e.urls.size < REPEAT_MIN_PAGES) continue;
      sharedImageKeys.add(key);
      const name = clip(key.split('/').pop() || key, 60);
      const urls = [...e.urls];
      drafts.push({
        scope: 'site',
        pageUrl: root,
        affectedUrls: urls,
        title: `Fix the alt text of the shared image "${name}" once (it is on ${urls.length} pages)`,
        category: 'image_alt_text',
        issue: `The image ${clip(key, 120)} appears on ${urls.length} of ${n} audited pages and ${e.noAlt ? 'has no alt attribute' : 'has alt text that describes nothing'} each time, which points to one template element and not ${urls.length} separate mistakes.`,
        evidence: { sourceRuleIds: ['ONP-009'], observed: `Same image on ${urls.length} pages: ${clip(key, 140)}`, affectedSection: 'Images', quotes: [] },
        whyItMatters: 'Google uses alt text to understand an image and screen readers read it aloud; a repeated image with no useful alt repeats the gap on every page.',
        recommendedAction: 'Write the alt text once where the image is placed (the shared header, footer or template), or use alt="" if it is purely decorative. Then re-audit the listed pages.',
        guidance: { requiredPoints: ['Change it in the shared template, not page by page.', 'For a logo, the alt text is usually the site or brand name.'] },
        impact: 'medium',
        effort: 'low',
        confidence: 0.85,
        developerAction: false,
        affectedComponent: 'shared template image',
        severity: 'medium',
        ruleStatus: e.noAlt ? 'failed' : 'warning',
        pages: urls.length,
        verification: { howToVerify: `Re-run the site audit: this image should have descriptive alt text on all ${urls.length} listed pages.`, reauditRules: ['ONP-009'] },
      });
    }
  }

  // ---- cross-page findings
  for (const c of summary?.crossPage ?? []) {
    if (c.id === 'near_duplicate_content') {
      drafts.push({
        scope: 'site',
        pageUrl: root,
        affectedUrls: c.urls,
        title: `Decide what each of these ${c.urls.length} near-identical pages is for`,
        category: 'content_rewrite',
        issue: c.explanation,
        evidence: { sourceRuleIds: [], observed: c.value, affectedSection: null, quotes: [] },
        whyItMatters: 'Google groups pages with largely the same content and shows one of them, so the others may not be indexed or may not rank.',
        recommendedAction: 'For each pair, write down the search intent it serves. If the intents differ, rewrite so each page has substantially its own content (details specific to that page, its own examples and questions). If the intent is the same, consolidate into the stronger page and redirect the other with a server-side 301. Do not merge pages only because their topics are similar.',
        guidance: { requiredPoints: ['State each page’s intent first.', 'Differentiate with page-specific facts, not by swapping a name in a template.', 'If consolidating, redirect with a 301 and update internal links.'] },
        impact: 'high',
        effort: 'high',
        confidence: 0.75,
        developerAction: false,
        severity: 'high',
        ruleStatus: 'opportunity',
        pages: c.urls.length,
        verification: { howToVerify: 'Re-run the site audit: the near-duplicate finding should no longer list these pages.' },
      });
    } else if (c.id === 'shared_canonical') {
      drafts.push({
        scope: 'site',
        pageUrl: root,
        affectedUrls: c.urls,
        title: `Give ${c.urls.length} pages their own canonical URL`,
        category: 'technical_seo',
        issue: c.explanation,
        evidence: { sourceRuleIds: ['TECH-008'], observed: c.value, affectedSection: '<link rel="canonical">', quotes: [] },
        whyItMatters: 'A canonical tells Google which URL is the preferred copy. Pages that all declare one canonical are treated as copies of it and are not indexed on their own.',
        recommendedAction: 'Set each page’s canonical to its own URL unless it genuinely duplicates another page.',
        guidance: { requiredPoints: ['Check the template that outputs the canonical link.'] },
        impact: 'high',
        effort: 'low',
        confidence: 0.85,
        developerAction: true,
        affectedComponent: 'canonical link in the shared page template',
        severity: 'high',
        ruleStatus: 'failed',
        pages: c.urls.length,
        verification: { howToVerify: 'Re-run the site audit: no shared-canonical finding should remain.', reauditRules: ['TECH-008'] },
      });
    } else if (c.id === 'duplicate_title' || c.id === 'duplicate_meta_description' || c.id === 'duplicate_h1') {
      const label = c.id === 'duplicate_title' ? 'title' : c.id === 'duplicate_meta_description' ? 'meta description' : 'main heading';
      drafts.push({
        scope: 'site',
        pageUrl: root,
        affectedUrls: c.urls,
        title: `Write a different ${label} for each of ${c.urls.length} pages that share one`,
        category: c.id === 'duplicate_h1' ? 'heading_improvement' : 'metadata_improvement',
        issue: c.explanation,
        evidence: { sourceRuleIds: c.id === 'duplicate_title' ? ['ONP-002'] : c.id === 'duplicate_meta_description' ? ['ONP-006'] : ['ONP-007'], observed: `Shared ${label}: "${clip(c.value, 140)}"`, affectedSection: null, quotes: [clip(c.value, 140)] },
        whyItMatters: `A ${label} that repeats across pages does not tell Google or searchers what is different about each page.`,
        recommendedAction: `Rewrite the ${label} of each listed page so it states what is specific to that page. If it comes from a template, change the template to include the page's own subject.`,
        guidance: { currentValue: clip(c.value, 140), requiredPoints: ['Lead with the page-specific subject.'] },
        impact: 'medium',
        effort: 'medium',
        confidence: 0.9,
        developerAction: false,
        severity: c.id === 'duplicate_title' ? 'medium' : 'low',
        ruleStatus: 'warning',
        pages: c.urls.length,
        verification: { howToVerify: `Re-run the site audit: the duplicate ${label} finding should no longer list these pages.` },
      });
    }
  }

  // ---- pages nothing else in the sample links to
  const weak = summary?.opportunities?.find((o) => o.id === 'weakly-linked');
  if (weak?.urls?.length) {
    drafts.push({
      scope: 'site',
      pageUrl: root,
      affectedUrls: weak.urls,
      title: `Link to ${weak.urls.length} page${weak.urls.length === 1 ? '' : 's'} that no other audited page links to`,
      category: 'internal_linking',
      issue: weak.evidence,
      evidence: { sourceRuleIds: ['LNK-001'], observed: weak.evidence, affectedSection: null, quotes: [] },
      whyItMatters: weak.why,
      recommendedAction: weak.action,
      guidance: { requiredPoints: ['Link from a relevant hub or related page, with descriptive anchor text.'] },
      impact: 'medium',
      effort: 'low',
      confidence: 0.6,
      developerAction: false,
      severity: 'low',
      ruleStatus: 'opportunity',
      pages: weak.urls.length,
      verification: { howToVerify: 'Each listed page should be linked from at least one other page of the site.' },
    });
  }
  return { drafts, coveredRules: covered, sharedImageKeys };
}
