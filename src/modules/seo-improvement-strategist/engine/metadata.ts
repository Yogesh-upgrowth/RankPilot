import { EFFORT } from '../../seo-auditor/report/builder';
import type { RuleResult } from '../../seo-auditor/types';
import { clip, oneLine, pageText, sentences, type Draft, type PageInput } from './util';

const bad = (r: RuleResult | undefined): r is RuleResult => !!r && (r.status === 'failed' || r.status === 'warning') && !r.synthetic;
const worst = (rs: RuleResult[]) => (['critical', 'high', 'medium', 'low', 'informational'] as const).find((s) => rs.some((r) => r.severity === s)) ?? 'low';

/** The part of a title before a brand separator ("Topic | Brand", "Topic - Brand"), when that part alone is a sensible length. */
function beforeSeparator(title: string): string | null {
  const m = /^(.{12,60}?)\s+[|–—-]\s+.+$/.exec(title);
  return m ? m[1]!.trim() : null;
}

/**
 * Metadata recommendations. A proposed title or description is only ever built from text already on the page (its main heading or
 * opening sentence) and is labelled as a draft with its basis; where the page gives nothing to build from, no proposal is made and
 * the recommendation says what the text must do instead. No keyword is introduced that the page or the user did not supply.
 */
export function metadataRecommendations(p: PageInput): Draft[] {
  const r = p.report;
  const by = new Map(r.ruleResults.map((x) => [x.ruleId, x]));
  const title = r.extracted.seo.title ?? null;
  const desc = r.extracted.seo.metaDescription ?? null;
  const h1 = r.extracted.headings.items.find((h) => h.level === 1)?.text?.trim() ?? null;
  const opening = sentences(pageText(r)).slice(0, 2).join(' ');
  const out: Draft[] = [];

  // ---- title
  const t = ['ONP-001', 'ONP-002', 'ONP-003', 'ONP-004'].map((id) => by.get(id)).filter(bad);
  if (t.length) {
    let proposed: string | null = null;
    let basis: string | null = null;
    if (!title && h1) {
      proposed = clip(h1, 60);
      basis = "drafted from the page's own main heading";
    } else if (title) {
      const short = beforeSeparator(title);
      if (title.length > 60 && short) {
        proposed = short;
        basis = 'the current title shortened at its brand separator';
      } else if (by.get('ONP-004') && bad(by.get('ONP-004')) && h1 && h1.length <= 60) {
        proposed = h1;
        basis = "the page's own main heading, which describes the content the title does not";
      }
    }
    out.push({
      pageUrl: p.url,
      title: !title ? 'Add a title that states what this page covers' : 'Rewrite the title so it describes this page accurately and concisely',
      category: 'metadata_improvement',
      issue: oneLine(t.map((x) => x.reason).join(' ')).slice(0, 690),
      evidence: { sourceRuleIds: t.map((x) => x.ruleId), observed: `Current title: ${title ? `"${clip(title, 140)}" (${title.length} characters)` : 'none'}. Main heading: ${h1 ? `"${clip(h1, 100)}"` : 'none'}.`, affectedSection: '<title>', quotes: title ? [clip(title, 200)] : [] },
      whyItMatters: "The title is the main text Google and searchers use to understand and choose the page; Google's guidance asks for a descriptive, concise title unique to each page.",
      recommendedAction: proposed ? 'Replace the title with a version that leads with what the page is about. A draft is given; edit it to match your own wording.' : 'Write a title that names the page subject first, in under about 60 characters, without repeating words. No draft is offered because the page gives nothing reliable to build one from.',
      guidance: { currentValue: title, proposedValue: proposed, proposalBasis: basis, requiredPoints: ['Lead with the page subject.', 'Keep it unique among your pages.', 'Do not repeat the same word to add keywords.'] },
      impact: t.some((x) => x.ruleId === 'ONP-001') ? 'high' : 'medium',
      effort: 'low',
      confidence: proposed ? 0.7 : 0.85,
      developerAction: false,
      affectedComponent: '<title>',
      severity: worst(t),
      ruleStatus: t.some((x) => x.status === 'failed') ? 'failed' : 'warning',
      verification: { howToVerify: 'Re-run the audit: ONP-001..ONP-004 should pass, and the rendered page should show the new <title>.', reauditRules: t.map((x) => x.ruleId), expectedTextPresent: proposed ? [proposed] : [] },
    });
  }

  // ---- meta description
  const d = ['ONP-005', 'ONP-006'].map((id) => by.get(id)).filter(bad);
  if (d.length) {
    const proposed = opening ? clip(opening, 155) : null;
    out.push({
      pageUrl: p.url,
      title: !desc ? 'Add a meta description that summarises this page' : 'Rewrite the meta description so it summarises this page',
      category: 'metadata_improvement',
      issue: oneLine(d.map((x) => x.reason).join(' ')).slice(0, 690),
      evidence: { sourceRuleIds: d.map((x) => x.ruleId), observed: `Current description: ${desc ? `"${clip(desc, 200)}" (${desc.length} characters)` : 'none'}.`, affectedSection: '<meta name="description">', quotes: desc ? [clip(desc, 200)] : [] },
      whyItMatters: "Google may use the meta description as the snippet under the title; a description that accurately summarises the page helps searchers decide to visit. Google may still write its own snippet.",
      recommendedAction: proposed ? "Add a one- or two-sentence description of what a visitor will find. A draft taken from the page's opening is given; improve it by hand." : 'Write one or two sentences stating what a visitor will find on the page.',
      guidance: { currentValue: desc, proposedValue: proposed, proposalBasis: proposed ? "drafted from the page's opening sentences" : null, requiredPoints: ['Describe this page, not the whole site.', 'Make it different from every other page.'] },
      impact: 'medium',
      effort: 'low',
      confidence: 0.75,
      developerAction: false,
      affectedComponent: '<meta name="description">',
      severity: worst(d),
      ruleStatus: d.some((x) => x.status === 'failed') ? 'failed' : 'warning',
      verification: { howToVerify: 'Re-run the audit: ONP-005 and ONP-006 should pass.', reauditRules: d.map((x) => x.ruleId) },
    });
  }

  // ---- main heading
  const h = by.get('ONP-007');
  if (bad(h)) {
    out.push({
      pageUrl: p.url,
      title: !h1 ? 'Add one clear main heading (H1)' : 'Make the main heading (H1) clear and singular',
      category: 'heading_improvement',
      issue: clip(h.reason, 690),
      evidence: { sourceRuleIds: ['ONP-007'], observed: `H1 count: ${r.extracted.headings.counts.h1}. ${h1 ? `First H1: "${clip(h1, 120)}".` : 'No H1 text found.'}`, affectedSection: '<h1>', quotes: h1 ? [clip(h1, 200)] : [] },
      whyItMatters: 'A single clear main heading tells visitors and Google what the page is about.',
      recommendedAction: h.recommendation ?? 'Use one H1 that states the page subject.',
      guidance: { currentValue: h1, proposedValue: !h1 && title ? beforeSeparator(title) ?? clip(title, 70) : null, proposalBasis: !h1 && title ? "drafted from the page's own title" : null, requiredPoints: ['One H1 per page, matching the main subject.'] },
      impact: 'medium',
      effort: EFFORT['ONP-007'] ?? 'low',
      confidence: 0.85,
      developerAction: false,
      affectedComponent: '<h1>',
      severity: h.severity,
      ruleStatus: h.status === 'failed' ? 'failed' : 'warning',
      verification: { howToVerify: 'Re-run the audit: ONP-007 should pass.', reauditRules: ['ONP-007'] },
    });
  }
  return out;
}
