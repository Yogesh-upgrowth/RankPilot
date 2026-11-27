import type { SearchIntent } from '../../content-generation/types';
import type { IntentEvaluation } from '../types';
import type { ValidationInput } from '../types/context';
import type { Collector } from '../utils/collector';
import type { ParsedDoc } from '../utils/doc';

type Scored = 'informational' | 'commercial' | 'transactional' | 'local' | 'navigational';
const SCORED: Scored[] = ['informational', 'commercial', 'transactional', 'local', 'navigational'];

const CTA = /\b(buy now|order now|add to (?:cart|basket)|shop now|get (?:a |your )?(?:free )?(?:quote|estimate|demo|started|trial)|book (?:a |your |an )?\w*|schedule (?:a |your )?\w*|sign up|subscribe|start (?:your )?(?:free )?trial|request (?:a )?\w+|contact us|call us|download|checkout|try it free)\b/gi;
const HARD_SELL = /\b(buy now|order now|act now|limited time|hurry|don'?t miss|sign up today|only \d+ left)\b/gi;
const SIGNALS: Record<Scored, RegExp[]> = {
  informational: [/\bwhat (?:is|are)\b/gi, /\bhow (?:to|do|does|can)\b/gi, /\bwhy\b/gi, /\bguide\b/gi, /\bstep[- ]by[- ]step\b/gi, /\bfor example\b/gi, /\btips?\b/gi, /\bdefinition\b/gi, /\blearn\b/gi, /\bexplain/gi, /\bunderstand/gi, /\bbasics\b/gi],
  commercial: [/\bbest\b/gi, /\bvs\.?\b/gi, /\bcompar(?:e|ison|ing)\b/gi, /\bpros and cons\b/gi, /\balternatives?\b/gi, /\breviews?\b/gi, /\bwhich (?:one )?(?:is|should)\b/gi, /\bfeatures?\b/gi, /\bworth it\b/gi, /\bcriteria\b/gi, /\bchoose\b/gi, /\btop \d+\b/gi],
  transactional: [/\bbuy\b/gi, /\border\b/gi, /\bprice[sd]?\b/gi, /\bpricing\b/gi, /\bshipping\b/gi, /\bin stock\b/gi, /\bdiscount\b/gi, /\bcheckout\b/gi, /\badd to cart\b/gi, /\bfree (?:trial|quote|shipping)\b/gi, /\bwarranty\b/gi, /\breturns?\b/gi],
  local: [/\bnear me\b/gi, /\bnearby\b/gi, /\bopening hours\b/gi, /\bdirections\b/gi, /\bour (?:store|office|location|showroom)\b/gi, /\bservice area\b/gi, /\bvisit us\b/gi, /\bphone\b/gi, /\baddress\b/gi, /\bserving\b/gi],
  navigational: [/\blog ?in\b/gi, /\bsign in\b/gi, /\bofficial (?:site|website)\b/gi, /\bmy account\b/gi, /\bdashboard\b/gi, /\bcontact (?:us|page)\b/gi],
};

const count = (text: string, res: RegExp[]) => res.reduce((n, re) => n + (text.match(re)?.length ?? 0), 0);

const COMPATIBLE_TYPES: Record<string, string[]> = {
  informational: ['blog_article', 'guide', 'how_to_guide', 'faq_page', 'case_study', 'comparison_article'],
  commercial: ['comparison_article', 'blog_article', 'guide', 'landing_page', 'service_page', 'product_page', 'category_page', 'case_study'],
  transactional: ['product_page', 'landing_page', 'service_page', 'category_page'],
  local: ['service_page', 'landing_page', 'category_page', 'faq_page'],
};

const FIX: Record<string, string[]> = {
  informational: ['Open with a direct answer or definition, then explain with steps, examples and an FAQ.', 'Keep calls to action soft (read more, related guides) instead of hard-sell language.'],
  commercial: ['Add comparison criteria, pros and cons, and who each option suits, using only facts you can support.', 'End with a clear but low-pressure next step.'],
  transactional: ['Make the next step obvious (buy, book, request a quote) and add the supplied details people need to decide: price, shipping, returns, guarantees.', 'Do not state prices or guarantees that are not in the supplied facts.'],
  local: ['Add location-specific details from the supplied facts: service area, address, hours, contact details.', 'Do not invent locations or opening hours.'],
};

/** Deterministic intent evaluation from content signals. A heuristic; the optional AI check adds a semantic opinion. */
export function evaluateIntent(input: ValidationInput, doc: ParsedDoc): { evaluation: IntentEvaluation | null; skipReason: string | null; ctaCount: number; hardSell: number } {
  const c = input.content;
  const expected = c.targeting.searchIntent as SearchIntent;
  const text = `${c.title}\n${c.sections.map((s) => s.heading).join('\n')}\n${doc.plainText}`;
  const words = Math.max(1, doc.words);
  const ctaCount = text.match(CTA)?.length ?? 0;
  const hardSell = text.match(HARD_SELL)?.length ?? 0;

  const raw: Record<Scored, number> = { informational: 0, commercial: 0, transactional: 0, local: 0, navigational: 0 };
  for (const k of SCORED) raw[k] = count(text, SIGNALS[k]);
  // structural signals
  const qHeadings = c.sections.filter((s) => /^(what|how|why|when|which|can|do|does|is|are)\b/i.test(s.heading)).length;
  raw.informational += qHeadings * 2 + c.faqs.length * 0.5;
  if (/^\s*\d+\.\s+/m.test(doc.fullText)) raw.informational += 2;
  if (/\|\s*-{3,}/.test(doc.fullText)) raw.commercial += 3;
  raw.transactional += ctaCount * 1.5;
  raw.commercial += ctaCount * 0.5;
  if (/[$€£₹]\s?\d/.test(text)) raw.transactional += 2;

  const per1000 = Object.fromEntries(SCORED.map((k) => [k, (raw[k] * 1000) / words])) as Record<Scored, number>;
  const ranked = [...SCORED].sort((a, b) => per1000[b] - per1000[a]);
  const top = ranked[0];
  const second = ranked[1];
  const total = SCORED.reduce((n, k) => n + raw[k], 0);
  const signalStrength = Math.min(1, total / 12);
  const detected: string = total < 3 ? 'uncertain' : top;
  const gap = per1000[top] > 0 ? (per1000[top] - per1000[second]) / per1000[top] : 0;
  const confidence = Math.round(Math.min(0.95, 0.25 + 0.5 * gap * signalStrength + 0.2 * signalStrength) * 100) / 100;

  if (expected === 'uncertain' || !expected) return { evaluation: null, skipReason: 'Module 2 reports the search intent as uncertain, so there is nothing to compare against.', ctaCount, hardSell };
  if (expected === 'navigational') return { evaluation: null, skipReason: 'Navigational intent cannot be judged reliably from page structure; needs human review.', ctaCount, hardSell };

  const exp = expected as Scored;
  let matchScore: number | null = null;
  if (detected === 'uncertain') matchScore = null;
  else if (per1000[top] === 0) matchScore = null;
  else {
    matchScore = Math.round(Math.min(100, (100 * per1000[exp]) / per1000[top]));
    const pair = new Set([exp, detected]);
    if (pair.has('commercial') && pair.has('transactional')) matchScore = Math.max(matchScore, 70);
    if (pair.has('informational') && pair.has('commercial')) matchScore = Math.max(matchScore, 45);
  }
  const evidence = [
    `Signals per 1,000 words: ${SCORED.map((k) => `${k} ${per1000[k].toFixed(1)}`).join(', ')}.`,
    `${qHeadings} question-style heading(s), ${c.faqs.length} FAQ(s), ${ctaCount} call-to-action phrase(s).`,
    ...(matchScore === null ? ['Too few intent signals to classify the content reliably.'] : []),
  ];
  return {
    evaluation: { expected, detected, matchScore, confidence, evidence, recommendations: matchScore !== null && matchScore < 100 && FIX[exp] ? FIX[exp] : [], method: 'rules' },
    skipReason: null,
    ctaCount,
    hardSell,
  };
}

export function analyzeIntent(input: ValidationInput, doc: ParsedDoc, col: Collector) {
  const c = input.content;
  const { evaluation, skipReason, ctaCount, hardSell } = evaluateIntent(input, doc);
  if (!evaluation) {
    col.skip('intent.alignment', skipReason ?? 'Intent unavailable.');
    col.skip('intent.cta', skipReason ?? 'Intent unavailable.');
    col.skip('intent.format', skipReason ?? 'Intent unavailable.');
    return;
  }
  col.extras.intent = evaluation;
  const min = col.cfg<number>('intent.alignment', 'minMatchScore');
  if (evaluation.matchScore === null) col.skip('intent.alignment', 'Too few intent signals in the content to classify it reliably.');
  else if (evaluation.matchScore >= min) col.record('intent.alignment', evaluation.matchScore / 100, `Expected ${evaluation.expected}, detected ${evaluation.detected} (match ${evaluation.matchScore}).`);
  else
    col.record('intent.alignment', evaluation.matchScore / 100, `Expected ${evaluation.expected}, detected ${evaluation.detected} (match ${evaluation.matchScore}).`, [
      { title: 'Content may not match the search intent', description: `Module 2 expects ${evaluation.expected} intent but the content reads as ${evaluation.detected}.`, severity: evaluation.matchScore < 35 ? 'high' : 'medium', location: { field: 'content' }, recommendation: evaluation.recommendations.join(' ') || 'Rework the format and CTA to suit the intended searcher.', evidence: { expectedIntent: evaluation.expected, detectedIntent: evaluation.detected, matchScore: evaluation.matchScore, confidence: evaluation.confidence, signals: evaluation.evidence }, requiresHumanReview: evaluation.confidence < 0.5 },
    ]);

  // ---- CTA fit
  const exp = evaluation.expected;
  if (exp === 'informational') {
    const heavy = hardSell >= 2 || ctaCount >= Math.max(4, doc.words / 250);
    col.record('intent.cta', heavy ? 0.4 : 1, heavy ? 'Heavy sales language for informational intent.' : 'CTA level suits informational intent.', heavy ? [{ title: 'Hard-sell language in informational content', description: `${hardSell} hard-sell phrase(s) and ${ctaCount} calls to action in a piece meant to inform.`, severity: 'medium', location: { field: 'content' }, recommendation: 'Soften the calls to action (related guides, newsletter) and lead with helpful content.', evidence: { hardSellPhrases: hardSell, callsToAction: ctaCount, words: doc.words } }] : []);
  } else if (exp === 'commercial' || exp === 'transactional' || exp === 'local') {
    if (ctaCount === 0) col.fail('intent.cta', 'No call to action.', [{ title: 'No clear call to action', description: `The content targets ${exp} intent but offers the reader no next step.`, severity: exp === 'transactional' ? 'high' : 'medium', location: { field: 'conclusion' }, recommendation: input.brief?.ctaRecommendation ? `Add a CTA in line with the brief: ${input.brief.ctaRecommendation}` : 'Add a clear next step (contact, quote, buy, book) near the end and where it is relevant.', evidence: { expectedIntent: exp, callsToAction: 0 } }]);
    else col.pass('intent.cta', `${ctaCount} call(s) to action found.`);
  } else col.skip('intent.cta', 'No CTA expectation for this intent.');

  // ---- format
  const ok = COMPATIBLE_TYPES[exp];
  if (!ok) col.skip('intent.format', 'No content-type expectation for this intent.');
  else if (ok.includes(c.contentType)) col.pass('intent.format', `${c.contentType} suits ${exp} intent.`);
  else col.record('intent.format', 0.3, `${c.contentType} is unusual for ${exp} intent.`, [{ title: 'Content type may not suit the intent', description: `A ${c.contentType.replace(/_/g, ' ')} is an unusual format for ${exp} queries.`, severity: 'medium', location: { field: 'content' }, recommendation: `Consider one of: ${ok.map((t) => t.replace(/_/g, ' ')).join(', ')}, or confirm the intent in the research.`, evidence: { contentType: c.contentType, expectedIntent: exp, typicalTypes: ok }, requiresHumanReview: true }]);
}
