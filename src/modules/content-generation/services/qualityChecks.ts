import { getTemplate } from '../templates';
import { QUALITY_CHECK_VERSION, type BrandVoiceProfile, type ContentBodySnapshot, type ContentType, type InternalLinkSuggestion, type QualityIssue, type QualityReport } from '../types';
import { bodyText, bodyWordCount, checkKeywordUsage } from '../utils/keywordChecker';
import { countPhrase, jaccard, normalizeUrl, normWords, phraseIn, termCoverage, wordCount } from '../utils/text';
import { unverifiedLinks } from './internalLinking';

export interface QualityInput {
  content: ContentBodySnapshot;
  contentType: ContentType;
  primaryKeyword: string;
  secondaryKeywords: string[];
  questions: string[];
  briefHeadings: string[];
  briefWordRange: { min: number; max: number } | null;
  facts: string[];
  internalLinks: InternalLinkSuggestion[];
  /** Normalised URLs of the Module 1 crawl for the project. */
  knownUrls: Set<string>;
  voice: BrandVoiceProfile | null;
  synthetic: boolean;
}

const PENALTY: Record<QualityIssue['severity'], number> = { critical: 25, high: 12, medium: 6, low: 3, info: 0 };
const MD_LINK = /\[[^\]]*\]\(([^)\s]+)[^)]*\)/g;
const PERCENT = /\b\d{1,3}(?:\.\d+)?\s?%/g;
const CLAIM_PHRASES = /\b(studies show|research shows|research has shown|according to (?:a |the )?(?:study|survey|report)|clinically proven|scientifically proven|guaranteed|#1 |number one|best-selling|award[- ]winning|as seen (?:on|in))\b/gi;
const TESTIMONIAL = /[“"][^”"\n]{20,}[”"]\s*[—–-]\s*[A-Z][\w.'-]+(?:\s[A-Z][\w.'-]+)?/g;
const PRICE = /(?:[$€£₹]\s?\d[\d,.]*|\b\d[\d,.]*\s?(?:usd|eur|gbp|inr|dollars?)\b)/gi;
const PLACEHOLDER = /(lorem ipsum|\[insert[^\]]*\]|\bTODO\b|\bTBD\b|\[your [^\]]*\])/i;

const factsText = (facts: string[]) => normWords(facts.join(' ')).join(' ');
const inFacts = (facts: string[], snippet: string) => {
  const ft = ` ${factsText(facts)} `;
  const s = normWords(snippet).join(' ');
  return s.length > 0 && ft.includes(` ${s} `);
};
const hasRole = (sections: ContentBodySnapshot['sections'], role: string) => {
  const words = role.replace(/_/g, ' ');
  return sections.some((s) => (s.role ?? '').toLowerCase() === role || s.heading.toLowerCase().includes(words) || s.heading.toLowerCase().includes(words.replace(/s$/, '')));
};

/** All measurable checks. Pure and deterministic: same input, same report. Not an originality or ranking judgement. */
export function runQualityChecks(input: QualityInput, now = new Date()): QualityReport {
  const { content: c } = input;
  const t = getTemplate(input.contentType);
  const issues: QualityIssue[] = [];
  let checks = 0;
  const check = (ok: boolean, issue: QualityIssue) => {
    checks += 1;
    if (!ok) issues.push(issue);
  };
  const text = bodyText(c);

  // ---- structure
  check(c.title.trim().length > 0, { checkId: 'h1-present', severity: 'critical', message: 'The document has no H1 title' });
  const firstLevel = c.sections[0]?.level;
  check(c.sections.length > 0 && firstLevel === 2, { checkId: 'heading-hierarchy', severity: 'high', message: c.sections.length === 0 ? 'The document has no sections' : 'Sections must start at H2 (the H1 is the title); the first section is not an H2', evidence: c.sections[0]?.heading });
  const badLevels = c.sections.filter((s) => s.level !== 2 && s.level !== 3);
  check(badLevels.length === 0, { checkId: 'heading-levels', severity: 'high', message: 'Sections must be H2 or H3', evidence: badLevels.map((s) => s.heading).join(' | ') });
  const empty = c.sections.filter((s) => wordCount(s.content) < 3 || s.heading.trim() === '');
  for (const s of empty) issues.push({ checkId: 'empty-section', severity: 'high', message: `Section "${s.heading || '(no heading)'}" is empty or has no heading`, sectionId: s.id });
  checks += 1;
  check(c.introduction.trim().length > 0, { checkId: 'intro-present', severity: t.family === 'article' ? 'high' : 'medium', message: 'The introduction is empty' });
  if (t.requiresConclusion) check(c.conclusion.trim().length > 0, { checkId: 'conclusion-present', severity: 'medium', message: 'The conclusion is empty' });
  check(c.sections.length >= t.minSections, { checkId: 'min-sections', severity: 'medium', message: `A ${t.label.toLowerCase()} normally has at least ${t.minSections} sections; this has ${c.sections.length}` });
  for (const role of t.requiredRoles) check(hasRole(c.sections, role), { checkId: 'required-section', severity: 'high', message: `The ${t.label.toLowerCase()} template requires a "${role.replace(/_/g, ' ')}" section` });

  // ---- metadata
  check(c.seoTitle.trim().length > 0 && c.metaDescription.trim().length > 0, { checkId: 'metadata-present', severity: 'high', message: 'SEO title and/or meta description is missing' });
  check(c.slug.trim().length > 0, { checkId: 'slug-present', severity: 'medium', message: 'The URL slug is missing' });
  check(c.seoTitle.length === 0 || (c.seoTitle.length >= 30 && c.seoTitle.length <= 65), { checkId: 'seo-title-length', severity: 'low', message: `SEO title is ${c.seoTitle.length} characters; about 30-65 usually displays fully (guideline, not a rule)` });
  check(c.metaDescription.length === 0 || (c.metaDescription.length >= 70 && c.metaDescription.length <= 165), { checkId: 'meta-description-length', severity: 'low', message: `Meta description is ${c.metaDescription.length} characters; about 70-165 usually displays fully (guideline, not a rule)` });

  // ---- keywords (descriptive, no density target)
  const usage = checkKeywordUsage(c, input.primaryKeyword, input.secondaryKeywords, input.questions);
  const p = usage.primary;
  check(p.occurrences > 0, { checkId: 'primary-keyword-used', severity: 'high', message: `The primary keyword "${input.primaryKeyword}" never appears in the content` });
  check(p.inTitle || p.occurrences === 0, { checkId: 'primary-keyword-title', severity: 'medium', message: 'The primary keyword is not in the title/H1 (use it only if it reads naturally)' });
  check(p.inIntroduction || p.occurrences === 0, { checkId: 'primary-keyword-intro', severity: 'low', message: 'The primary keyword is not in the introduction' });
  check(p.inSeoTitle || p.inMetaDescription || c.seoTitle === '', { checkId: 'primary-keyword-metadata', severity: 'low', message: 'The primary keyword is in neither the SEO title nor the meta description' });
  const uncoveredSecondary = usage.secondary.filter((s) => !s.covered);
  check(usage.secondary.length === 0 || uncoveredSecondary.length / usage.secondary.length <= 0.5, { checkId: 'secondary-topics', severity: 'medium', message: `${uncoveredSecondary.length}/${usage.secondary.length} secondary topics are not covered`, evidence: uncoveredSecondary.map((s) => s.keyword).join(', ') });
  const per100 = bodyWordCount(c) > 0 ? (p.occurrences / bodyWordCount(c)) * 100 : 0;
  check(per100 <= 4, { checkId: 'keyword-repetition', severity: 'low', message: `The primary keyword appears ${p.occurrences} times (${per100.toFixed(1)} per 100 words); this may read as repetitive` });

  // ---- brief coverage
  const headingsText = c.sections.map((s) => s.heading);
  const missingBrief = input.briefHeadings.filter((h) => !headingsText.some((g) => termCoverage(g, h) >= 0.6) && termCoverage(text, h) < 0.8);
  check(missingBrief.length === 0, { checkId: 'brief-sections', severity: 'medium', message: `${missingBrief.length} section(s) required by the brief are not addressed`, evidence: missingBrief.join(' | ') });
  const unanswered = usage.questionsCovered.filter((q) => !q.covered);
  check(unanswered.length === 0, { checkId: 'questions-covered', severity: 'low', message: `${unanswered.length} question(s) from the brief/research are not answered`, evidence: unanswered.map((q) => q.question).join(' | ') });
  const wc = bodyWordCount(c);
  if (input.briefWordRange) {
    check(wc >= input.briefWordRange.min * 0.6, { checkId: 'word-count-low', severity: 'medium', message: `The content is ${wc} words, well under the brief's ${input.briefWordRange.min}-${input.briefWordRange.max} range` });
    check(wc <= input.briefWordRange.max * 1.5, { checkId: 'word-count-high', severity: 'low', message: `The content is ${wc} words, well over the brief's range` });
  }

  // ---- repetition
  const paras = [...c.sections.map((s) => s.content), c.introduction, c.conclusion].flatMap((s) => s.split(/\n{2,}/)).map((s) => s.trim()).filter((s) => wordCount(s) >= 8);
  const norm = paras.map((s) => normWords(s));
  let dup: string | null = null;
  for (let i = 0; i < norm.length && !dup; i++) for (let j = i + 1; j < norm.length; j++) if (norm[i].join(' ') === norm[j].join(' ') || jaccard(norm[i], norm[j]) >= 0.9) { dup = paras[i].slice(0, 80); break; }
  check(dup === null, { checkId: 'repeated-paragraphs', severity: 'medium', message: 'Near-identical paragraphs were found', evidence: dup ?? undefined });

  // ---- links
  const bad = unverifiedLinks(input.internalLinks, input.knownUrls);
  check(bad.length === 0, { checkId: 'internal-links-valid', severity: 'high', message: `${bad.length} internal link suggestion(s) point to a URL that is not in the crawled project`, evidence: bad.map((l) => l.destinationUrl).join(', ') });
  const approved = new Set(input.internalLinks.map((l) => normalizeUrl(l.destinationUrl)));
  const bodyLinks = [...text.matchAll(MD_LINK)].map((m) => m[1]);
  const stray = bodyLinks.filter((u) => !approved.has(normalizeUrl(u)) && !input.knownUrls.has(normalizeUrl(u)));
  check(stray.length === 0, { checkId: 'unapproved-links', severity: 'medium', message: `${stray.length} link(s) in the text were not supplied or verified`, evidence: stray.slice(0, 5).join(', ') });

  // ---- unsupported claims
  const signals = [...text.matchAll(PERCENT)].map((m) => m[0]).filter((s) => !inFacts(input.facts, s)).concat([...text.matchAll(CLAIM_PHRASES)].map((m) => m[0]).filter((s) => !inFacts(input.facts, s)));
  check(signals.length === 0, { checkId: 'claim-signals', severity: 'medium', message: 'The text contains statistics or strong claims that are not backed by the supplied facts; verify or remove them', evidence: [...new Set(signals)].slice(0, 6).join(', ') });
  const testimonials = [...text.matchAll(TESTIMONIAL)].map((m) => m[0]).filter((s) => !inFacts(input.facts, s));
  check(testimonials.length === 0, { checkId: 'possible-testimonial', severity: 'high', message: 'The text contains an attributed quote that looks like a testimonial and is not in the supplied facts', evidence: testimonials[0]?.slice(0, 100) });
  check(!PLACEHOLDER.test(text), { checkId: 'placeholder-text', severity: 'high', message: 'The text contains placeholder markers (lorem ipsum, [insert...], TODO)' });
  check(!/<\/?[a-z][^>]*>/i.test(text + c.title + c.seoTitle + c.metaDescription), { checkId: 'no-html', severity: 'high', message: 'The content contains HTML markup; only plain text/markdown is allowed' });

  // ---- product / factual integrity
  if (t.family === 'product') {
    const specs = Array.isArray(c.extras.specifications) ? (c.extras.specifications as { name?: unknown; value?: unknown }[]) : [];
    const unsupported = specs.filter((s) => typeof s.value !== 'string' || !inFacts(input.facts, s.value));
    check(unsupported.length === 0, { checkId: 'specs-supported', severity: 'critical', message: `${unsupported.length} specification value(s) are not stated in the supplied product facts`, evidence: unsupported.map((s) => `${String(s.name)}: ${String(s.value)}`).join(' | ') });
    const prices = [...text.matchAll(PRICE)].map((m) => m[0]).filter((s) => !inFacts(input.facts, s));
    check(prices.length === 0, { checkId: 'price-supported', severity: 'high', message: 'Prices appear in the text that are not in the supplied facts', evidence: prices.slice(0, 4).join(', ') });
  }

  // ---- brand voice
  if (input.voice?.wordsToAvoid.length) {
    const used = input.voice.wordsToAvoid.filter((w) => phraseIn(text, w) || countPhrase(c.title + c.seoTitle + c.metaDescription, w) > 0);
    check(used.length === 0, { checkId: 'brand-avoid-words', severity: 'medium', message: 'The text uses words the brand voice says to avoid', evidence: used.join(', ') });
  }

  // ---- informational
  if (c.claimsToVerify.length > 0) issues.push({ checkId: 'claims-to-verify', severity: 'info', message: `${c.claimsToVerify.length} item(s) are flagged for human verification before publishing`, evidence: c.claimsToVerify.slice(0, 3).join(' | ') });
  const notes = ['Automated checks cover measurable requirements only. They do not prove the content is original, plagiarism-free, accurate or that it will rank.'];
  if (input.synthetic) {
    issues.push({ checkId: 'synthetic-content', severity: 'info', message: 'Generated by the mock provider: synthetic placeholder text, not suitable for publication' });
    notes.push('Mock provider output is deterministic placeholder text.');
  }

  const score = Math.max(0, 100 - issues.reduce((a, i) => a + PENALTY[i.severity], 0));
  const blocking = issues.some((i) => i.severity === 'critical' || i.severity === 'high');
  const warnings = issues.some((i) => i.severity === 'medium' || i.severity === 'low');
  return {
    version: QUALITY_CHECK_VERSION,
    status: blocking ? 'failed' : warnings || input.synthetic ? 'passed_with_warnings' : 'passed',
    score,
    issues,
    checksRun: checks,
    keywordUsage: usage,
    aiReview: null,
    notes,
    checkedAt: now.toISOString(),
  };
}
