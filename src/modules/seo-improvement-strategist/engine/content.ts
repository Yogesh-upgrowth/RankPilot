import type { SeoAuditReport } from '../../seo-auditor/types';
import { clip, norm, oneLine, pageText, type Draft, type PageInput } from './util';

export interface Section {
  heading: string;
  level: number;
  words: number;
  /** offsets of the heading and of the end of its section in the page text */
  start: number;
  end: number;
}

const wc = (s: string) => s.split(/\s+/).filter(Boolean).length;

/**
 * Splits the main text at its headings, in order, by finding each heading's text in the page text. Only headings that can be
 * located are used, and nothing is returned unless at least two were found, because a guess about where a section ends would
 * produce false findings.
 */
export function sectionsOf(r: SeoAuditReport): Section[] {
  const text = pageText(r);
  const lower = text.toLowerCase();
  const found: { heading: string; level: number; at: number }[] = [];
  let cursor = 0;
  for (const h of r.extracted.headings.items) {
    const t = oneLine(h.text);
    if (!t) continue;
    const at = lower.indexOf(t.toLowerCase(), cursor);
    if (at < 0) continue;
    found.push({ heading: t, level: h.level, at });
    cursor = at + t.length;
  }
  if (found.length < 2) return [];
  return found.map((f, i) => {
    const end = found[i + 1]?.at ?? text.length;
    return { heading: f.heading, level: f.level, words: wc(text.slice(f.at + f.heading.length, end)), start: f.at, end };
  });
}

/** Headings that name a topic area without saying what the section answers. */
const GENERIC_HEADING = /^(introduction|overview|details|information|more( info)?|description|about|summary|conclusion|content|section \d+|how it works|features|benefits|other|misc(ellaneous)?)$/i;
const THIN_SECTION_WORDS = 35;

/**
 * Content and heading recommendations that rest on the page's own structure: a section that names a topic but says almost
 * nothing, a heading too generic to tell the reader what follows, a long page with no subheadings, and an overall thin page.
 * None of them asks for more words for their own sake.
 */
export function contentRecommendations(p: PageInput): Draft[] {
  const r = p.report;
  const out: Draft[] = [];
  const by = new Map(r.ruleResults.map((x) => [x.ruleId, x]));
  const words = r.extracted.mainContent.wordCount;
  const sections = sectionsOf(r);
  const h2plus = r.extracted.headings.items.filter((h) => h.level >= 2);

  // ---- sections that name a topic but do not explain it
  const thinSections = sections.filter((s) => s.level >= 2 && s.words < THIN_SECTION_WORDS && s.words >= 0 && !/^(faq|references?|related|share|comments?)/i.test(s.heading));
  if (words >= 150 && thinSections.length === 1) {
    const s = thinSections[0]!;
    out.push({
      pageUrl: p.url,
      title: `Explain the section "${clip(s.heading, 70)}": it has only ${s.words} words`,
      category: 'content_addition',
      issue: `The section headed "${clip(s.heading, 100)}" has only ${s.words} words of text beneath it in the extracted page text, so a reader who came for that topic may not be given an answer.`,
      evidence: { sourceRuleIds: [], observed: `Words between this heading and the next: ${s.words}. The page has ${words} words in total. Text inside cards, tabs, buttons or images may not be part of the extracted text, so check the live page before acting.`, affectedSection: clip(s.heading, 120), quotes: [clip(s.heading, 120)] },
      whyItMatters: "Google's guidance asks for content that is helpful and complete for its purpose; a heading with nothing under it signals a topic that is mentioned but not explained.",
      recommendedAction: `Either explain "${clip(s.heading, 70)}" properly (what it is, how it applies to this page's subject, an example) or remove the heading if the topic does not belong.`,
      guidance: { suggestedHeading: s.heading, suggestedPosition: `Under the existing heading "${clip(s.heading, 90)}"`, existingContext: clip(s.heading, 120), requiredPoints: ['State the answer a reader would look for under this heading.', 'Give one concrete example or figure you can substantiate.', 'Do not add filler to reach a length.'] },
      impact: 'medium',
      effort: 'medium',
      confidence: 0.6,
      developerAction: false,
      affectedComponent: clip(s.heading, 120),
      severity: 'medium',
      ruleStatus: 'opportunity',
      verification: { howToVerify: `The section "${clip(s.heading, 60)}" should contain a substantive explanation, or the heading should no longer exist.`, expectedTextPresent: [] },
    });
  } else if (words >= 150 && thinSections.length >= 6) {
    // this many near-empty headings usually means a layout of cards, tabs or icons whose text is not in the extracted text, not
    // that many explanations are missing, so the honest recommendation is to check the page, not to write six paragraphs
    const shown = thinSections.slice(0, 6);
    out.push({
      pageUrl: p.url,
      title: `Check ${thinSections.length} headings that have almost no text beneath them`,
      category: 'content_update',
      issue: `${thinSections.length} headings have fewer than ${THIN_SECTION_WORDS} words beneath them in the extracted page text (for example ${shown.slice(0, 3).map((x) => `"${clip(x.heading, 36)}"`).join(', ')}). On a page laid out as cards, tabs or icon rows this is normal; if the text is missing from the HTML, it is a real gap.`,
      evidence: { sourceRuleIds: [], observed: `Words under each heading: ${shown.map((x) => `"${clip(x.heading, 36)}" ${x.words}`).join('; ')}${thinSections.length > shown.length ? '; …' : ''}. The page has ${words} words in total.`, affectedSection: clip(shown[0]!.heading, 120), quotes: shown.slice(0, 4).map((x) => clip(x.heading, 120)) },
      whyItMatters: 'Text that is not in the HTML (inside images, or added by script) may not be read by search systems, and a heading with nothing under it says a topic was raised and not explained.',
      recommendedAction: 'Open the live page and look at these headings. If each has its text (in a card or tab), no change is needed. If text is missing, or is only in an image or loaded by script, put it in the page HTML.',
      guidance: { requiredPoints: ['Confirm on the live page whether the text exists.', 'Only write new content where a topic really is unexplained.'] },
      impact: 'low',
      effort: 'low',
      confidence: 0.4,
      developerAction: false,
      affectedComponent: 'section content',
      severity: 'low',
      ruleStatus: 'opportunity',
      verification: { howToVerify: 'A reviewer confirms each listed heading has its text in the page HTML, or removes the heading.', expectedTextPresent: [] },
    });
  } else if (words >= 150 && thinSections.length > 1) {
    // several thin sections on one page are one editorial task, not one item per heading
    const shown = thinSections.slice(0, 6);
    out.push({
      pageUrl: p.url,
      title: `Explain ${thinSections.length} sections that have almost no text under their headings`,
      category: 'content_addition',
      issue: `${thinSections.length} sections name a topic but have fewer than ${THIN_SECTION_WORDS} words beneath them in the extracted page text: ${shown.slice(0, 4).map((x) => `"${clip(x.heading, 40)}" (${x.words})`).join(', ')}${thinSections.length > 4 ? ', …' : ''}.`,
      evidence: { sourceRuleIds: [], observed: `Words under each heading: ${shown.map((x) => `"${clip(x.heading, 40)}" ${x.words}`).join('; ')}. The page has ${words} words in total. Text inside cards, tabs, buttons or images may not be part of the extracted text, so check the live page before acting.`, affectedSection: clip(shown[0]!.heading, 120), quotes: shown.slice(0, 4).map((x) => clip(x.heading, 120)) },
      whyItMatters: "Google's guidance asks for content that is helpful and complete for its purpose; headings with nothing under them signal topics that are mentioned but not explained.",
      recommendedAction: 'For each listed heading, either explain it (what it is, how it applies to this page, one example) or remove the heading if the topic does not belong. If the text sits in cards or components, check that it is also in the HTML.',
      guidance: { suggestedPosition: 'Under each listed heading', requiredPoints: shown.map((x) => `"${clip(x.heading, 60)}": ${x.words} words now; state the answer a reader would look for.`), existingContext: clip(shown[0]!.heading, 120) },
      impact: 'medium',
      effort: 'medium',
      confidence: 0.6,
      developerAction: false,
      affectedComponent: 'section content',
      severity: 'medium',
      ruleStatus: 'opportunity',
      verification: { howToVerify: 'Each listed heading should have a substantive explanation beneath it, or no longer exist.', expectedTextPresent: [] },
    });
  }

  // ---- generic headings
  const generic = r.extracted.headings.items.filter((h) => h.level >= 2 && GENERIC_HEADING.test(oneLine(h.text)));
  if (generic.length) {
    const g = generic[0]!;
    out.push({
      pageUrl: p.url,
      title: `Rename generic heading${generic.length > 1 ? 's' : ''} so ${generic.length > 1 ? 'they say' : 'it says'} what the section answers`,
      category: 'heading_improvement',
      issue: `${generic.length} heading${generic.length > 1 ? 's are' : ' is'} too general to tell the reader what follows: ${generic.slice(0, 4).map((h) => `"${clip(h.text, 40)}"`).join(', ')}.`,
      evidence: { sourceRuleIds: by.get('ONP-008') ? ['ONP-008'] : [], observed: `Generic headings found: ${generic.map((h) => `H${h.level} "${clip(h.text, 50)}"`).slice(0, 6).join('; ')}.`, affectedSection: clip(g.text, 120), quotes: generic.slice(0, 3).map((h) => clip(h.text, 100)) },
      whyItMatters: 'Headings are how readers and search systems scan a page for the part that answers their question. A heading like "Overview" gives neither of them that.',
      recommendedAction: 'Rewrite each such heading as a short statement of the question the section answers or the subject it covers, using the page\'s own terms.',
      guidance: { currentValue: g.text, requiredPoints: ['Name the specific subject of the section.', 'Keep the heading hierarchy (H2 under H1, H3 under H2).'] },
      impact: 'low',
      effort: 'low',
      confidence: 0.8,
      developerAction: false,
      affectedComponent: 'headings',
      severity: 'low',
      ruleStatus: 'opportunity',
      verification: { howToVerify: 'No H2 or H3 on the page should be a bare label such as "Overview" or "Details".', reauditRules: ['ONP-008'] },
    });
  }

  // ---- long page with no structure
  if (words >= 700 && h2plus.length <= 1) {
    out.push({
      pageUrl: p.url,
      title: `Break ${words} words of text into sections with subheadings`,
      category: 'heading_improvement',
      issue: `The page has ${words} words of main content but ${h2plus.length === 0 ? 'no subheadings' : 'one subheading'}, so a reader cannot scan it for the part they need.`,
      evidence: { sourceRuleIds: by.get('ONP-008') ? ['ONP-008'] : [], observed: `${words} words; H2 count ${r.extracted.headings.counts.h2}; H3 count ${r.extracted.headings.counts.h3}.`, affectedSection: 'Main content', quotes: [] },
      whyItMatters: 'Google recommends organising content into readable sections; long undivided text is hard to scan for people and for systems extracting a relevant passage.',
      recommendedAction: 'Group the text by topic and add a descriptive H2 above each group (and H3 below it where a topic has parts).',
      guidance: { requiredPoints: ['One H2 per distinct question or subtopic.', 'Do not duplicate the H1 as an H2.'] },
      impact: 'medium',
      effort: 'medium',
      confidence: 0.85,
      developerAction: false,
      severity: 'medium',
      ruleStatus: 'opportunity',
      verification: { howToVerify: 'The page should show several descriptive subheadings.', reauditRules: ['ONP-008'] },
    });
  }

  // ---- overall thin page (the audit's own finding, made specific)
  const thin = by.get('CQ-001');
  if (thin && (thin.status === 'failed' || thin.status === 'warning') && !thin.synthetic) {
    const names = r.extracted.headings.items.filter((h) => h.level >= 2).slice(0, 6).map((h) => `"${clip(h.text, 40)}"`);
    out.push({
      pageUrl: p.url,
      title: `Give this page the information its visitor needs (currently ${words} words)`,
      category: 'content_addition',
      issue: clip(thin.reason, 690),
      evidence: { sourceRuleIds: ['CQ-001'], observed: `${words} words of main content. Sections present: ${names.length ? names.join(', ') : 'none (no subheadings)'}.`, affectedSection: 'Main content', quotes: [] },
      whyItMatters: 'Google sets no minimum length, but a page with very little text rarely answers a query better than pages that do. The aim is to answer the visitor, not to reach a word count.',
      recommendedAction: 'List the questions a visitor to this exact page would have, check which the page already answers, and add a short, specific section for each that it does not. Use real details you can substantiate.',
      guidance: { requiredPoints: ['Name the visitor and the question this page exists to answer.', 'Add facts, steps, prices or examples specific to this page.', 'Do not pad; stop when the questions are answered.'] },
      impact: 'high',
      effort: 'high',
      confidence: 0.8,
      developerAction: false,
      severity: thin.severity,
      ruleStatus: thin.status === 'failed' ? 'failed' : 'warning',
      verification: { howToVerify: 'Re-run the audit: CQ-001 should pass, and a reviewer should confirm the page answers its visitor’s main questions.', reauditRules: ['CQ-001'] },
    });
  }

  // ---- repetition
  const rep = by.get('CQ-003');
  if (rep && (rep.status === 'failed' || rep.status === 'warning') && !rep.synthetic) {
    out.push({
      pageUrl: p.url,
      title: 'Remove or merge repeated passages in the main content',
      category: 'content_removal',
      issue: clip(rep.reason, 690),
      evidence: { sourceRuleIds: ['CQ-003'], observed: clip(rep.reason, 880), affectedSection: 'Main content', quotes: [] },
      whyItMatters: 'Repeated text adds length without adding information and makes the page read as padded.',
      recommendedAction: rep.recommendation ?? 'Keep the clearest version of each repeated passage and delete or reword the others.',
      guidance: { requiredPoints: ['Keep one version of each point.'] },
      impact: 'medium',
      effort: 'low',
      confidence: Math.min(0.9, rep.confidence || 0.75),
      developerAction: false,
      severity: rep.severity,
      ruleStatus: rep.status === 'failed' ? 'failed' : 'warning',
      verification: { howToVerify: 'Re-run the audit: CQ-003 should pass.', reauditRules: ['CQ-003'] },
    });
  }

  // ---- headings flagged by the audit that no rule above already explains
  const nav = by.get('ONP-008');
  if (nav && (nav.status === 'failed' || nav.status === 'warning') && !nav.synthetic && !out.some((o) => o.category === 'heading_improvement')) {
    out.push({
      pageUrl: p.url,
      title: 'Fix the heading structure the audit flagged',
      category: 'heading_improvement',
      issue: clip(nav.reason, 690),
      evidence: { sourceRuleIds: ['ONP-008'], observed: clip(nav.reason, 880), affectedSection: 'headings', quotes: [] },
      whyItMatters: 'A logical heading hierarchy lets readers and search systems follow how the page is organised.',
      recommendedAction: nav.recommendation ?? 'Use headings in order (H1, then H2, then H3) and make each describe its section.',
      guidance: { requiredPoints: ['No skipped levels.', 'No empty or duplicated headings.'] },
      impact: 'low',
      effort: 'low',
      confidence: 0.85,
      developerAction: false,
      severity: nav.severity,
      ruleStatus: nav.status === 'failed' ? 'failed' : 'warning',
      verification: { howToVerify: 'Re-run the audit: ONP-008 should pass.', reauditRules: ['ONP-008'] },
    });
  }
  return out;
}

export const sectionTitles = (r: SeoAuditReport) => sectionsOf(r).map((s) => norm(s.heading));
