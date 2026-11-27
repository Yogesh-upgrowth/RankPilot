import { contentTerms, normWords, termCoverage } from '../../content-generation/utils/text';
import type { ClaimFinding, ClaimVerdict, IssueLocation } from '../types';
import type { ValidationInput } from '../types/context';
import { clip, type Collector } from '../utils/collector';
import { splitSentences, type ParsedDoc } from '../utils/doc';

type ClaimType = ClaimFinding['type'];

const DETECTORS: { type: ClaimType; re: RegExp }[] = [
  { type: 'testimonial', re: /[“"][^”"\n]{20,}[”"]\s*[—–-]\s*[A-Z][\w.'-]+(?:\s[A-Z][\w.'-]+)?|\b(?:our (?:customers|clients) (?:say|said|tell us)|testimonial)\b/ },
  { type: 'case_study', re: /\b(?:case study|we helped [A-Z][\w&.-]+|helped (?:a|one|our) (?:client|customer|company|brand|business) (?:to )?(?:increase|reduce|grow|achieve|save|double|triple))\b/i },
  { type: 'certification', re: /\b(?:ISO\s?\d{3,5}|certified|accredited|FDA[- ]approved|CE[- ]marked|GDPR[- ]compliant|SOC\s?2|HIPAA[- ]compliant|award[- ]winning|winner of|ranked #?\d+|rated \d(?:\.\d)?\s?\/\s?5|best[- ]selling|as seen (?:on|in)|trusted by (?:over )?\d)/i },
  { type: 'research', re: /\b(?:studies show|research (?:shows|has shown|suggests|indicates)|according to (?:a |the )?(?:study|survey|report|research)|scientists? (?:say|found)|experts agree|clinically proven|scientifically proven)\b/i },
  { type: 'statistic', re: /\b\d{1,3}(?:\.\d+)?\s?%|\b\d+(?:[.,]\d+)?\s?(?:x|times) (?:more|less|faster|higher|lower|better)\b|\b\d+ (?:out of|in) \d+\b|\b\d{1,3}(?:,\d{3})+\s+(?:users|customers|businesses|companies|people|clients|downloads|reviews)\b|\b\d+(?:\.\d+)?\s?(?:million|billion)\b/i },
  { type: 'price', re: /(?:[$€£₹]\s?\d[\d,.]*|\b\d[\d,.]*\s?(?:usd|eur|gbp|inr|dollars?|euros?|rupees?)\b)/i },
  { type: 'product_spec', re: /\b\d+(?:[.,]\d+)?\s?(?:mah|gb|tb|mb|mp|hz|ghz|mm|cm|kg|lbs?|oz|inch(?:es)?|watts?|kw|rpm|mph|btu|psi|dpi|fps|litres?|liters?|ml)\b|\b\d+[- ](?:year|month|day) (?:warranty|guarantee)\b/i },
  { type: 'performance', re: /\b(?:guaranteed|#1|number one|the (?:best|fastest|cheapest|safest|most reliable)\b|unbeatable|industry[- ]leading|world[- ]class|100% (?:safe|effective|accurate|natural)|never fails|risk[- ]free|results in \d+ days)\b/i },
  { type: 'medical_legal_financial', re: /\b(?:cures?|treats?|diagnos\w+|clinical(?:ly)?|symptoms?|dosage|prescription|side effects?|medication|disease|cancer|diabetes|legal advice|lawsuit|liab(?:le|ility)|legally required|guaranteed returns?|investment advice|crypto(?:currency)?|stocks?|mortgage|loan)\b/i },
];

const RULE_FOR: Record<ClaimType, string> = {
  statistic: 'facts.statistics',
  research: 'facts.statistics',
  testimonial: 'facts.testimonials',
  case_study: 'facts.testimonials',
  certification: 'facts.certifications',
  price: 'facts.prices_specs',
  product_spec: 'facts.prices_specs',
  performance: 'facts.performance',
  medical_legal_financial: 'facts.ymyl',
  flagged_by_generator: 'facts.claims_to_verify',
};

const nums = (s: string): string[] => [...(s.match(/\d+(?:[.,]\d+)*/g) ?? [])].map((n) => n.replace(/,/g, ''));
const keyTerms = (s: string) => [...new Set(contentTerms(s).filter((t) => !/^\d+$/.test(t)))];

/** Splits a corpus into candidate "fact" lines. */
const lines = (text: string) => splitSentences(text).filter((l) => l.length > 8);

export interface Support {
  verdict: ClaimVerdict;
  support: string | null;
}

/** Compares one claim sentence with the owner's supplied facts and, separately, with the project's own crawled pages. */
export function assessClaim(sentence: string, facts: string[], siteText: string): Support {
  const n = nums(sentence);
  const terms = keyTerms(sentence);
  // 1) supplied facts (the strongest source: the user wrote or approved them)
  for (const f of facts) {
    const fn = nums(f);
    const shared = terms.filter((t) => normWords(f).includes(t));
    if (shared.length >= 3 && n.some((x) => !fn.includes(x)) && fn.some((x) => !n.includes(x))) return { verdict: 'contradictory', support: f };
  }
  const factHit = facts.find((f) => termCoverage(f, sentence) >= 0.5 && n.every((x) => nums(f).includes(x)));
  if (factHit && (n.length > 0 || termCoverage(factHit, sentence) >= 0.7)) return { verdict: 'supported_by_supplied_material', support: factHit };
  // 2) the website's own crawled text: first-party material, a weaker form of support
  if (siteText) {
    const hit = lines(siteText).find((l) => termCoverage(l, sentence) >= 0.6 && n.length > 0 && n.every((x) => nums(l).includes(x)));
    if (hit) return { verdict: 'verified', support: clip(hit, 200) };
  }
  return { verdict: 'unverified', support: null };
}

const sevFor = (type: ClaimType): 'critical' | 'high' | 'medium' | 'low' => (type === 'testimonial' || type === 'case_study' || type === 'certification' ? 'critical' : type === 'performance' ? 'medium' : 'high');

export function analyzeGrounding(input: ValidationInput, doc: ParsedDoc, col: Collector) {
  const c = input.content;
  const facts = input.brief?.facts ?? [];
  const candidates: { text: string; location: IssueLocation }[] = [];
  candidates.push({ text: c.title, location: { field: 'title' } }, { text: c.seoTitle, location: { field: 'seoTitle' } }, { text: c.metaDescription, location: { field: 'metaDescription' } });
  for (const s of doc.sentences.slice(0, 1500)) candidates.push({ text: s.text, location: { ...s.segment.location } });
  const specs = (c.extras as { specifications?: { name?: string; value?: string }[] }).specifications;
  if (Array.isArray(specs)) for (const sp of specs.slice(0, 40)) candidates.push({ text: `${sp?.name ?? ''}: ${sp?.value ?? ''}`, location: { field: 'extras' } });
  const usable = candidates.filter((x) => x.text && x.text.trim());

  const findings: ClaimFinding[] = [];
  for (const cand of usable) {
    const types = DETECTORS.filter((d) => d.re.test(cand.text)).map((d) => d.type);
    if (types.length === 0) continue;
    const a = assessClaim(cand.text, facts, input.siteText);
    // The most specific type wins for reporting; every claim is reported once.
    const type = types[0];
    const ymyl = types.includes('medical_legal_financial');
    const verdict: ClaimVerdict = ymyl && a.verdict !== 'contradictory' ? 'requires_human_review' : a.verdict;
    findings.push({ type: ymyl && types.length === 1 ? 'medical_legal_financial' : type, text: clip(cand.text, 240), verdict, support: a.support, location: { ...cand.location, excerpt: clip(cand.text, 160) } });
  }
  // claims the generator itself flagged
  for (const claim of c.claimsToVerify) {
    const a = assessClaim(claim, facts, input.siteText);
    const resolved = a.verdict === 'supported_by_supplied_material' || a.verdict === 'verified';
    findings.push({ type: 'flagged_by_generator', text: clip(claim, 240), verdict: resolved ? a.verdict : 'requires_human_review', support: a.support, location: { field: 'content' } });
  }
  col.extras.claims = findings.slice(0, 200);

  const noFacts = facts.length === 0;
  const handled = new Map<string, ClaimFinding[]>();
  for (const f of findings) {
    const rules = f.verdict === 'contradictory' ? ['facts.contradictory'] : [RULE_FOR[f.type]];
    for (const r of rules) handled.set(r, [...(handled.get(r) ?? []), f]);
  }
  const ruleIds = ['facts.statistics', 'facts.testimonials', 'facts.certifications', 'facts.prices_specs', 'facts.performance', 'facts.ymyl', 'facts.contradictory', 'facts.claims_to_verify'];
  for (const ruleId of ruleIds) {
    if (!col.rule(ruleId)) continue;
    const mine = handled.get(ruleId) ?? [];
    if (mine.length === 0) {
      if (ruleId === 'facts.claims_to_verify' && c.claimsToVerify.length === 0) col.pass(ruleId, 'The generator flagged no claims.');
      else col.pass(ruleId, 'No claims of this kind found.');
      continue;
    }
    const supported = mine.filter((f) => f.verdict === 'supported_by_supplied_material' || f.verdict === 'verified');
    const open = mine.filter((f) => !supported.includes(f));
    if (open.length === 0) {
      col.pass(ruleId, `${mine.length} claim(s), all supported by supplied or first-party material.`);
      continue;
    }
    const grouped = ruleId === 'facts.ymyl' || ruleId === 'facts.claims_to_verify';
    const base = (f: ClaimFinding) => ({ evidence: { claim: f.text, verdict: f.verdict, support: f.support, suppliedFacts: facts.length }, location: f.location });
    const issues = grouped
      ? [{ title: ruleId === 'facts.ymyl' ? 'Medical, legal or financial statements need expert review' : 'Claims flagged by the writer are still unresolved', description: ruleId === 'facts.ymyl' ? `${open.length} statement(s) touch health, legal or financial topics. A factuality check cannot guarantee accuracy here.` : `${open.length} claim(s) were marked "to verify" at generation time and nothing supplied resolves them.`, severity: sevFor(open[0].type) === 'critical' ? ('high' as const) : sevFor(open[0].type), location: open[0].location, recommendation: ruleId === 'facts.ymyl' ? 'Have a qualified person review these statements, add sources, and add appropriate disclaimers.' : 'Verify each claim against a real source, then keep, correct or remove it.', evidence: { claims: open.slice(0, 8).map((f) => ({ claim: f.text, verdict: f.verdict })) }, requiresHumanReview: true }]
      : open.slice(0, 8).map((f) => ({
          ...base(f),
          title: f.verdict === 'contradictory' ? 'Claim contradicts the supplied facts' : `Unsupported ${f.type.replace(/_/g, ' ')}`,
          description: f.verdict === 'contradictory' ? 'A number in this statement conflicts with a fact supplied for this content.' : noFacts ? 'No facts were supplied with the brief, so nothing can support this claim.' : 'Nothing in the supplied facts or the crawled site supports this claim.',
          severity: ruleId === 'facts.contradictory' ? ('critical' as const) : sevFor(f.type),
          recommendation: f.verdict === 'contradictory' ? 'Correct the statement to match the supplied fact or update the fact if it is outdated.' : 'Supply a source or fact that supports it, or remove or soften the statement. Do not publish invented figures, quotes, credentials or prices.',
          requiresHumanReview: true,
        }));
    col.record(ruleId, 1 - open.length / mine.length, `${open.length} of ${mine.length} claim(s) unsupported.`, issues);
  }
}
