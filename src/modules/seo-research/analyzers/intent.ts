import type { IntentClassification, SearchIntent, SerpResearchResult } from '../types';
import { normalizeKeyword } from '../utils/keywordNormalizer';
import { classifyResultFormat } from './serpAnalyzer';

/**
 * Layered intent classification:
 *   1. rules      - cheap, deterministic, only fires on explicit wording ("buy", "near me", "what is", "vs" ...)
 *   2. SERP       - what Google actually ranks (format voting), when SERP data exists
 *   3. LLM (opt.) - pluggable via IntentLlmClassifier; not required and not implemented here
 *
 * Rules are heuristics, not ground truth: a bare product keyword ("running shoes") has no explicit signal and is
 * reported as `uncertain` instead of being forced into a category.
 */
export interface IntentLlmClassifier {
  classify(keyword: string, context: { serpTitles?: string[] }): Promise<IntentClassification | null>;
}

interface Rule {
  intent: Exclude<SearchIntent, 'uncertain'>;
  re: RegExp;
  weight: number;
  label: string;
}

const RULES: Rule[] = [
  // local
  { intent: 'local', re: /\b(near me|nearby|near my|closest|open now|around me)\b/, weight: 0.92, label: '"near me"-style phrase' },
  { intent: 'local', re: /\b(store|shop|restaurant|clinic|dentist|plumber|electrician|mechanic|salon|gym|hotel|pharmacy|repair)s? (in|near|around) \S+/, weight: 0.8, label: 'local business + place' },
  // navigational
  { intent: 'navigational', re: /\b(official (site|website|page|store)|login|log in|sign in|signin|homepage|home page|contact (us|number|details)|customer (service|support|care)|careers?)\b/, weight: 0.85, label: 'navigational phrase (official site / login / contact)' },
  // transactional
  { intent: 'transactional', re: /\b(buy|purchase|order|shop for|coupon|promo code|discount code|for sale|free trial|sign up|subscribe|download|get a quote|hire|book(ing)? (a|an)?)\b/, weight: 0.9, label: 'purchase action word' },
  { intent: 'transactional', re: /\b(price|prices|pricing|cost|cheap|cheapest|deal|deals|discount|sale|affordable)\b/, weight: 0.6, label: 'price-oriented word' },
  // commercial investigation
  { intent: 'commercial', re: /\b(best|top \d*|top-rated|top rated|review|reviews|rated|ranking|rankings|compare|comparison|vs|versus|alternatives?|better than|worth it|recommended|pros and cons)\b/, weight: 0.85, label: 'comparison / evaluation word' },
  // informational
  { intent: 'informational', re: /^(what|what's|whats|why|how|when|where|who|which|can|could|does|do|did|is|are|should|will|ways to)\b/, weight: 0.88, label: 'question word' },
  { intent: 'informational', re: /\b(guide|tutorial|tips|ideas|examples?|meaning|definition|explained|learn|checklist|template|steps|how to|vs\.? difference|difference between)\b/, weight: 0.75, label: 'learning/how-to word' },
];

export interface RuleContext {
  /** Brand tokens (site + competitors); a keyword containing one is treated as navigational. */
  brandTerms?: string[];
}

export function classifyByRules(keyword: string, ctx: RuleContext = {}): IntentClassification {
  const k = normalizeKeyword(keyword);
  const scores = new Map<SearchIntent, { weight: number; labels: string[] }>();
  const add = (intent: SearchIntent, weight: number, label: string) => {
    const cur = scores.get(intent);
    if (!cur) scores.set(intent, { weight, labels: [label] });
    else {
      cur.weight = Math.max(cur.weight, weight) + 0.03; // a second independent signal nudges confidence up slightly
      cur.labels.push(label);
    }
  };

  for (const r of RULES) if (r.re.test(k)) add(r.intent, r.weight, r.label);
  const brand = (ctx.brandTerms ?? []).map(normalizeKeyword).find((b) => b.length >= 3 && new RegExp(`(^|\\s)${b.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\s|$)`).test(k));
  if (brand) add('navigational', 0.65, `contains brand "${brand}" (brand + product terms can also be commercial)`);

  if (scores.size === 0) {
    return { intent: 'uncertain', confidence: 0.3, method: 'none', explanation: 'No explicit intent wording found (no question/purchase/comparison/local/brand signal).', evidence: [] };
  }
  const ranked = [...scores.entries()].sort((a, b) => b[1].weight - a[1].weight);
  const [topIntent, top] = ranked[0];
  const second = ranked[1]?.[1];
  // Specific action intents beat weak price words; a tie between different intents lowers confidence.
  let confidence = Math.min(0.95, top.weight);
  let explanation = `Matched ${top.labels.join(', ')}.`;
  if (second && top.weight - second.weight < 0.15) {
    confidence = Math.max(0.4, confidence - 0.25);
    explanation += ` Also matched ${ranked[1][0]} (${second.labels.join(', ')}), so confidence is reduced.`;
  }
  if (confidence < 0.5) return { intent: 'uncertain', confidence: round2(confidence), method: 'rules', explanation: `${explanation} Signals conflict; marked uncertain.`, evidence: top.labels };
  return { intent: topIntent, confidence: round2(confidence), method: 'rules', explanation, evidence: top.labels };
}

const round2 = (n: number) => Math.round(n * 100) / 100;

const FORMAT_TO_INTENT: Record<string, SearchIntent | null> = {
  listicle_review: 'commercial',
  product_category: 'transactional',
  guide: 'informational',
  forum_ugc: 'informational',
  video: 'informational',
  other: null,
};

/** Votes SERP result formats (position-weighted) into an intent. Returns null when there is too little to say. */
export function classifyBySerp(serp: SerpResearchResult, ctx: RuleContext = {}): IntentClassification | null {
  const votes = new Map<SearchIntent, number>();
  let total = 0;
  const evidence: string[] = [];
  for (const r of serp.results.slice(0, 10)) {
    const fmt = classifyResultFormat(r.title, r.url, r.snippet);
    const intent = FORMAT_TO_INTENT[fmt];
    if (!intent) continue;
    const w = 1 / Math.sqrt(r.position);
    votes.set(intent, (votes.get(intent) ?? 0) + w);
    total += w;
  }
  const features = serp.serpFeatures.map((f) => f.toLowerCase());
  if (features.some((f) => f.includes('local_pack') || f === 'map' || f.includes('maps'))) {
    votes.set('local', (votes.get('local') ?? 0) + 1.5);
    total += 1.5;
    evidence.push('SERP shows a local pack/map');
  }
  if (features.some((f) => f.includes('shopping') || f.includes('popular_products') || f.includes('product'))) {
    votes.set('transactional', (votes.get('transactional') ?? 0) + 1.2);
    total += 1.2;
    evidence.push('SERP shows shopping/product results');
  }
  const brand = (ctx.brandTerms ?? []).map(normalizeKeyword).find((b) => b.length >= 3 && serp.results.slice(0, 3).filter((r) => r.domain.includes(b)).length >= 2);
  if (brand) {
    votes.set('navigational', (votes.get('navigational') ?? 0) + 2);
    total += 2;
    evidence.push(`top results dominated by ${brand}`);
  }
  if (serp.results.length < 3 || total === 0) return null;
  const ranked = [...votes.entries()].sort((a, b) => b[1] - a[1]);
  const [intent, v] = ranked[0];
  const share = v / total;
  const counts = ranked.map(([i, x]) => `${i} ${Math.round((x / total) * 100)}%`).join(', ');
  evidence.push(`result format vote: ${counts}`);
  if (share < 0.45) return { intent: 'uncertain', confidence: round2(share), method: 'serp', explanation: `SERP formats are mixed (${counts}); no dominant intent.`, evidence };
  return { intent, confidence: round2(Math.min(0.9, 0.35 + share * 0.6)), method: 'serp', explanation: `Top results are predominantly ${intent}-type pages (${counts}).`, evidence };
}

/** Combines the rule result with SERP evidence; disagreement lowers confidence instead of silently picking one. */
export function combineIntent(rules: IntentClassification, serp: IntentClassification | null): IntentClassification {
  if (!serp) return rules;
  if (rules.intent === 'uncertain') return serp.intent === 'uncertain' ? { ...rules, method: 'rules+serp', explanation: `${rules.explanation} ${serp.explanation}`, evidence: serp.evidence } : serp;
  if (serp.intent === 'uncertain') return rules;
  if (rules.intent === serp.intent) {
    return { intent: rules.intent, confidence: round2(Math.min(0.97, Math.max(rules.confidence, serp.confidence) + 0.08)), method: 'rules+serp', explanation: `Rules and SERP agree on ${rules.intent}. ${rules.explanation} ${serp.explanation}`, evidence: [...rules.evidence, ...serp.evidence] };
  }
  const winner = rules.confidence >= 0.8 && rules.confidence >= serp.confidence ? rules : serp;
  const loser = winner === rules ? serp : rules;
  const confidence = round2(Math.max(0.35, winner.confidence - 0.2));
  if (confidence < 0.5) {
    return { intent: 'uncertain', confidence, method: 'rules+serp', explanation: `Rules suggest ${rules.intent} but the SERP suggests ${serp.intent}; evidence conflicts.`, evidence: [...rules.evidence, ...serp.evidence] };
  }
  return { intent: winner.intent, confidence, method: 'rules+serp', explanation: `${winner.explanation} (Conflicting signal: ${loser.intent}.)`, evidence: [...winner.evidence, ...loser.evidence] };
}
