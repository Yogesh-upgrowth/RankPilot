import { clip, oneLine, pageText, sentences, type Draft, type PageInput } from './util';

const FORWARD = /\b(will (?:be )?(?:launch|release|open|start|begin|come|arrive|happen|take place)\w*|upcoming|expected|planned|scheduled|due|coming soon|launching|to be (?:released|launched))\b[^.]{0,60}?\b(?:in|by|on|during|for|before|until)?\s*(?:[A-Z][a-z]+\s+)?(20[0-3]\d)\b/;
const AS_OF = /\b(as of|updated|latest|current(?:ly)?|new(?:est)?|this year|right now|today)\b[^.]{0,50}?\b(20[0-3]\d)\b/i;
const PRICE = /(?:₹|\$|€|£|\bRs\.?\s?|\bINR\s?|\bUSD\s?)\s?\d[\d,]*(?:\.\d+)?/;

const yearsAgo = (iso: string | null, now: number): number | null => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isNaN(t) ? null : (now - t) / (365.25 * 86400000);
};

const sentenceWith = (text: string, needle: string) => sentences(text).find((s) => s.includes(needle)) ?? needle;

/**
 * Freshness recommendations, kept in three clearly different classes: statements the page itself shows to be out of date (a future
 * event given a year that has passed), statements that may be out of date and need checking against a current source, and a
 * missing visible date, which on its own does not mean the content is old. Nothing here knows what is currently true: every finding
 * that depends on current facts is marked as needing research.
 */
export function freshnessRecommendations(p: PageInput, now = Date.now()): Draft[] {
  const r = p.report;
  const out: Draft[] = [];
  const text = pageText(r);
  const year = new Date(now).getUTCFullYear();
  const modified = r.extracted.dateModified ?? r.extracted.datePublished ?? null;
  const age = yearsAgo(modified, now);
  const by = new Map(r.ruleResults.map((x) => [x.ruleId, x]));

  // ---- demonstrably outdated: the page's own wording is contradicted by the calendar
  const fwd = FORWARD.exec(text);
  if (fwd && Number(fwd[2]) < year) {
    const quote = clip(oneLine(sentenceWith(text, fwd[0].slice(0, 40))), 280);
    out.push({
      pageUrl: p.url,
      title: `Update the statement about ${fwd[2]}, which is now in the past`,
      category: 'freshness_update',
      issue: `The page describes something as upcoming or planned for ${fwd[2]}, but ${fwd[2]} has already passed.`,
      evidence: { sourceRuleIds: [], observed: `Forward-looking wording tied to the year ${fwd[2]} (the current year is ${year}).`, affectedSection: null, quotes: [clip(oneLine(fwd[0]), 140)] },
      whyItMatters: 'A reader who sees a past date described as upcoming loses trust in the rest of the page.',
      recommendedAction: 'Check what actually happened and rewrite the sentence in the past tense, or replace it with the current plan.',
      guidance: { outdated: { existingStatement: quote, whyVerify: `It speaks of ${fwd[2]} as still to come.`, sourceNeeded: 'The organisation’s own announcement or an official page confirming the outcome.', updateDirection: 'State what happened, or what the current plan is, with the date.', freshnessClass: 'demonstrably_outdated' }, requiredPoints: ['Confirm the facts before rewriting.'] },
      impact: 'medium',
      effort: 'low',
      confidence: 0.8,
      developerAction: false,
      requiresResearch: true,
      researchNeeded: `What happened with the ${fwd[2]} event or plan described in the page.`,
      severity: 'medium',
      ruleStatus: 'opportunity',
      verification: { howToVerify: `The page should no longer describe ${fwd[2]} as upcoming.`, expectedTextPresent: [] },
    });
  }

  // ---- may be outdated: a time-sensitive claim anchored to an older year
  const asOf = AS_OF.exec(text);
  if (asOf && Number(asOf[2]) <= year - 2) {
    const quote = clip(oneLine(sentenceWith(text, asOf[0].slice(0, 40))), 280);
    out.push({
      pageUrl: p.url,
      title: `Check whether the ${asOf[2]} information is still current`,
      category: 'freshness_update',
      issue: `The page presents something as current or latest but anchors it to ${asOf[2]}, which is ${year - Number(asOf[2])} years ago.`,
      evidence: { sourceRuleIds: [], observed: `Wording such as "${clip(oneLine(asOf[0]), 70)}" refers to ${asOf[2]}.`, affectedSection: null, quotes: [clip(oneLine(asOf[0]), 140)] },
      whyItMatters: 'Information labelled as current can be wrong after a few years, and readers and search systems prefer accurate, up-to-date pages. This may still be correct: it needs checking, not assuming.',
      recommendedAction: `Verify the statement against a current official source. If it changed, update it and the year; if it is still correct, make the year or "last checked" date explicit.`,
      guidance: { outdated: { existingStatement: quote, whyVerify: `It is tied to ${asOf[2]} but presented as current.`, sourceNeeded: 'An official or primary source dated this year.', updateDirection: 'Replace the figure or claim with the current one and cite the source.', freshnessClass: 'possibly_outdated' }, requiredPoints: ['Cite the source and its date.'] },
      impact: 'medium',
      effort: 'medium',
      confidence: 0.55,
      developerAction: false,
      requiresResearch: true,
      researchNeeded: `Current version of the claim stated for ${asOf[2]}.`,
      severity: 'medium',
      ruleStatus: 'opportunity',
      verification: { howToVerify: 'The statement should cite a current source or a date within the last year.' },
    });
  }

  // ---- prices on a page last changed long ago (or never dated)
  const price = PRICE.exec(text);
  if (price && (age === null ? false : age >= 1.5)) {
    out.push({
      pageUrl: p.url,
      title: 'Confirm the prices on this page are still correct',
      category: 'freshness_update',
      issue: `The page quotes prices (for example "${clip(oneLine(price[0]), 30)}") and its last stated update was about ${Math.round(age!)} year${Math.round(age!) === 1 ? '' : 's'} ago.`,
      evidence: { sourceRuleIds: [], observed: `Price wording found; last modified or published date on the page: ${modified}.`, affectedSection: null, quotes: [clip(sentenceWith(text, price[0]), 200)] },
      whyItMatters: 'Prices change. A wrong price is a direct harm to a reader and weakens trust in the page.',
      recommendedAction: 'Check each price against the current price list, update any that changed, and show the date they were last checked.',
      guidance: { outdated: { existingStatement: clip(sentenceWith(text, price[0]), 280), whyVerify: 'Prices go stale and the page has not been updated recently.', sourceNeeded: 'The current official price list or product page.', updateDirection: 'Replace changed prices and add a "last checked" date.', freshnessClass: 'possibly_outdated' }, requiredPoints: [] },
      impact: 'medium',
      effort: 'low',
      confidence: 0.5,
      developerAction: false,
      requiresResearch: true,
      researchNeeded: 'Current prices from the official source.',
      severity: 'low',
      ruleStatus: 'opportunity',
      verification: { howToVerify: 'Each price should match the official source, with a visible check date.' },
    });
  }

  // ---- no visible date (not the same as outdated)
  const date = by.get('CQ-005');
  if (date && (date.status === 'warning' || date.status === 'failed') && !date.synthetic) {
    out.push({
      pageUrl: p.url,
      title: 'Show when this article was published or last updated',
      category: 'freshness_update',
      issue: clip(date.reason, 690),
      evidence: { sourceRuleIds: ['CQ-005'], observed: clip(date.reason, 880), affectedSection: null, quotes: [] },
      whyItMatters: "Google recommends showing a date for content where it matters. A missing date does not mean the content is outdated: it only means a reader cannot tell.",
      recommendedAction: date.recommendation ?? 'Show the publication date and, if you revise the page, the last-updated date, and mark them up consistently.',
      guidance: { outdated: null, requiredPoints: ['Only show a date that is true.', 'Update the date only when the content really changed.'] },
      impact: 'low',
      effort: 'low',
      confidence: 0.8,
      developerAction: true,
      severity: date.severity,
      ruleStatus: date.status === 'failed' ? 'failed' : 'warning',
      verification: { howToVerify: 'Re-run the audit: CQ-005 should pass.', reauditRules: ['CQ-005'] },
    });
  }

  // ---- inconsistent or future dates (the audit's own finding)
  const bad = by.get('CQ-013');
  if (bad && (bad.status === 'warning' || bad.status === 'failed') && !bad.synthetic) {
    out.push({
      pageUrl: p.url,
      title: 'Correct the conflicting or future-dated dates',
      category: 'freshness_update',
      issue: clip(bad.reason, 690),
      evidence: { sourceRuleIds: ['CQ-013'], observed: clip(bad.reason, 880), affectedSection: null, quotes: [] },
      whyItMatters: 'Dates that disagree or lie in the future make the page look unreliable and can confuse search systems.',
      recommendedAction: bad.recommendation ?? 'Make the visible date and the structured-data dates agree and make sure none is in the future.',
      guidance: { requiredPoints: [] },
      impact: 'medium',
      effort: 'low',
      confidence: 0.85,
      developerAction: true,
      severity: bad.severity,
      ruleStatus: bad.status === 'failed' ? 'failed' : 'warning',
      verification: { howToVerify: 'Re-run the audit: CQ-013 should pass.', reauditRules: ['CQ-013'] },
    });
  }
  return out;
}
