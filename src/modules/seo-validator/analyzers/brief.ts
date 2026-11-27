import { normalizeUrl, normWords, termCoverage, wordCount } from '../../content-generation/utils/text';
import type { BriefRequirement, RequirementStatus } from '../types';
import type { ValidationInput } from '../types/context';
import type { Collector } from '../utils/collector';
import type { ParsedDoc } from '../utils/doc';

const norm = (s: string) => normWords(s).join(' ');

const grade = (cov: number, full: number, partial: number): RequirementStatus => (cov >= full ? 'covered' : cov >= partial ? 'partial' : 'missing');
const creditOf = (reqs: BriefRequirement[]) => (reqs.length ? reqs.reduce((n, r) => n + (r.status === 'covered' ? 1 : r.status === 'partial' ? 0.5 : 0), 0) / reqs.length : 1);

export function analyzeBrief(input: ValidationInput, doc: ParsedDoc, col: Collector) {
  const b = input.brief;
  const c = input.content;
  const ids = ['brief.approval_state', 'brief.targeting_match', 'brief.required_sections', 'brief.outline_order', 'brief.subtopics', 'brief.questions', 'brief.ctas', 'brief.internal_links', 'brief.word_count'];
  if (!b) {
    for (const id of ids) col.skip(id, 'The approved brief could not be loaded.');
    return;
  }
  const reqs: BriefRequirement[] = [];
  const headingTexts = c.sections.map((s) => s.heading);
  const allHeadings = [c.title, ...headingTexts, ...c.faqs.map((f) => f.question)];
  const searchable = `${c.title}\n${headingTexts.join('\n')}\n${doc.plainText}`;

  // ---- approval state
  const briefOk = b.status === 'approved';
  const outlineOk = b.outlineStatus === 'approved';
  reqs.push({ type: 'approval', requirement: 'Brief approved by a human', status: briefOk ? 'covered' : 'missing', evidence: `brief status: ${b.status}` });
  reqs.push({ type: 'approval', requirement: 'Outline approved by a human', status: outlineOk ? 'covered' : 'missing', evidence: `outline status: ${b.outlineStatus}` });
  col.record('brief.approval_state', (Number(briefOk) + Number(outlineOk)) / 2, `brief ${b.status}, outline ${b.outlineStatus}.`, briefOk && outlineOk ? [] : [{ title: 'Validated against an unapproved brief or outline', description: `The brief is "${b.status}" and the outline is "${b.outlineStatus}". Compliance with an unapproved plan is only indicative.`, severity: 'medium', location: { field: 'content' }, recommendation: 'Have a human approve the brief and outline, then re-run the validation.', evidence: { briefStatus: b.status, outlineStatus: b.outlineStatus }, requiresHumanReview: true }]);

  // ---- targeting
  {
    const mism: string[] = [];
    const t: BriefRequirement[] = [];
    const add = (type: BriefRequirement['type'], label: string, ok: boolean, evidence: string) => {
      t.push({ type, requirement: label, status: ok ? 'covered' : 'missing', evidence });
      if (!ok) mism.push(label);
    };
    add('keyword', `Primary keyword "${b.primaryKeyword}"`, norm(c.targeting.primaryKeyword) === norm(b.primaryKeyword), `content targets "${c.targeting.primaryKeyword}"`);
    add('targeting', `Search intent "${b.searchIntent}"`, c.targeting.searchIntent === b.searchIntent, `content targets "${c.targeting.searchIntent}"`);
    add('content_type', `Content type "${b.contentType}"`, c.contentType === b.contentType, `content type is "${c.contentType}"`);
    const missingSecondary = b.secondaryKeywords.filter((k) => !c.targeting.secondaryKeywords.some((s) => norm(s) === norm(k)));
    if (b.secondaryKeywords.length) add('keyword', 'Secondary keywords carried over from the brief', missingSecondary.length === 0, missingSecondary.length ? `not targeted: ${missingSecondary.slice(0, 5).join(', ')}` : 'all carried over');
    if (b.targetAudience && c.targeting.targetAudience) add('targeting', `Target audience "${b.targetAudience}"`, norm(b.targetAudience) === norm(c.targeting.targetAudience), `content audience "${c.targeting.targetAudience}"`);
    reqs.push(...t);
    col.record('brief.targeting_match', creditOf(t), mism.length ? `${mism.length} mismatch(es).` : 'Targeting matches the brief.', mism.length ? [{ title: 'Content targeting differs from the brief', description: `Differences from the approved brief: ${mism.join('; ')}.`, severity: 'high', location: { field: 'content' }, recommendation: 'Align the targeting with the brief, or update and re-approve the brief if the change was intended.', evidence: { differences: t.filter((x) => x.status !== 'covered').map((x) => ({ requirement: x.requirement, found: x.evidence })) } }] : []);
  }

  // ---- required sections
  if (b.requiredSections.length === 0) col.skip('brief.required_sections', 'The brief lists no required sections.');
  else {
    const full = col.cfg<number>('brief.required_sections', 'fullMatch');
    const partial = col.cfg<number>('brief.required_sections', 'partialMatch');
    const rs: BriefRequirement[] = b.requiredSections.map((req) => {
      const best = allHeadings.reduce((m, h) => Math.max(m, termCoverage(h, req.heading), termCoverage(req.heading, h) * 0.9), 0);
      let status = grade(best, full, partial);
      let evidence = best > 0 ? `closest heading match ${Math.round(best * 100)}%` : null;
      if (status === 'missing' && termCoverage(doc.plainText, req.heading) >= 0.8) {
        status = 'partial';
        evidence = 'topic is mentioned in the text but has no matching heading';
      }
      return { type: 'required_section' as const, requirement: req.heading, status, evidence };
    });
    reqs.push(...rs);
    const missing = rs.filter((r) => r.status === 'missing');
    const part = rs.filter((r) => r.status === 'partial');
    col.record('brief.required_sections', creditOf(rs), `${rs.filter((r) => r.status === 'covered').length} covered, ${part.length} partial, ${missing.length} missing of ${rs.length}.`, [
      ...missing.slice(0, 10).map((r) => ({ title: `Required section missing: ${r.requirement}`, description: 'No heading or text in the content covers this required section from the brief.', severity: 'high' as const, location: { field: 'section' as const, heading: r.requirement }, recommendation: `Add a section on "${r.requirement}" as the brief requires.`, evidence: { requiredSection: r.requirement, currentHeadings: headingTexts.slice(0, 10) } })),
      ...part.slice(0, 8).map((r) => ({ title: `Required section only partly covered: ${r.requirement}`, description: r.evidence ?? 'The match is weak.', severity: 'medium' as const, location: { field: 'section' as const, heading: r.requirement }, recommendation: `Give "${r.requirement}" its own clearly named heading and make sure the section fully covers it.`, evidence: { requiredSection: r.requirement, match: r.evidence } })),
    ]);
  }

  // ---- outline order
  if (b.outlineHeadings.length < 3) col.skip('brief.outline_order', 'No approved outline with at least three headings.');
  else {
    const idx = b.outlineHeadings.map((oh) => headingTexts.findIndex((h) => termCoverage(h, oh) >= 0.7 || termCoverage(oh, h) >= 0.7)).filter((i) => i >= 0);
    if (idx.length < 3) col.skip('brief.outline_order', 'Fewer than three outline headings could be matched to content headings.');
    else {
      let inversions = 0;
      for (let i = 1; i < idx.length; i++) if (idx[i] < idx[i - 1]) inversions += 1;
      col.record('brief.outline_order', 1 - inversions / (idx.length - 1), inversions ? `${inversions} out-of-order step(s).` : 'Sections follow the outline order.', inversions ? [{ title: 'Sections are in a different order than the outline', description: `${inversions} of ${idx.length - 1} section transitions differ from the approved outline.`, severity: 'low', location: { field: 'content' }, recommendation: 'Restore the outline order unless the change was deliberate.', evidence: { outline: b.outlineHeadings.slice(0, 10), contentHeadings: headingTexts.slice(0, 10) } }] : []);
    }
  }

  // ---- subtopics
  const subs = [...new Set([...b.subtopics, ...b.expectedInformation])].filter(Boolean);
  if (subs.length === 0) col.skip('brief.subtopics', 'The brief lists no subtopics.');
  else {
    const full = col.cfg<number>('brief.subtopics', 'fullMatch');
    const partial = col.cfg<number>('brief.subtopics', 'partialMatch');
    const st: BriefRequirement[] = subs.map((s) => {
      const cov = termCoverage(searchable, s);
      return { type: 'subtopic' as const, requirement: s, status: grade(cov, full, partial), evidence: `${Math.round(cov * 100)}% of its terms appear` };
    });
    reqs.push(...st);
    const missing = st.filter((r) => r.status === 'missing');
    const part = st.filter((r) => r.status === 'partial');
    col.record('brief.subtopics', creditOf(st), `${st.filter((r) => r.status === 'covered').length} covered, ${part.length} partial, ${missing.length} missing of ${st.length}.`, missing.length || part.length ? [{ title: 'Brief subtopics not fully covered', description: `${missing.length} subtopic(s) are missing and ${part.length} only partly covered.`, severity: missing.length > st.length / 2 ? 'high' : 'medium', location: { field: 'content' }, recommendation: 'Cover the missing subtopics in a section, an example or an FAQ.', evidence: { missing: missing.map((r) => r.requirement).slice(0, 12), partial: part.map((r) => r.requirement).slice(0, 12) } }] : []);
  }

  // ---- questions
  if (b.questionsToAnswer.length === 0) col.skip('brief.questions', 'The brief lists no questions to answer.');
  else {
    const full = col.cfg<number>('brief.questions', 'fullMatch');
    const partial = col.cfg<number>('brief.questions', 'partialMatch');
    const qs: BriefRequirement[] = b.questionsToAnswer.map((q) => {
      const direct = Math.max(0, ...c.faqs.map((f) => termCoverage(f.question, q)), ...headingTexts.map((h) => termCoverage(h, q)));
      const body = termCoverage(doc.plainText, q);
      const cov = Math.max(direct, body * 0.8);
      return { type: 'question' as const, requirement: q, status: grade(cov, full, partial), evidence: direct >= full ? 'answered in an FAQ or heading' : `${Math.round(body * 100)}% of its terms appear in the text` };
    });
    reqs.push(...qs);
    const missing = qs.filter((r) => r.status === 'missing');
    const part = qs.filter((r) => r.status === 'partial');
    col.record('brief.questions', creditOf(qs), `${qs.filter((r) => r.status === 'covered').length} answered, ${part.length} partial, ${missing.length} missing of ${qs.length}.`, missing.length || part.length ? [{ title: 'Questions from the brief are not all answered', description: `${missing.length} question(s) are unanswered and ${part.length} only partly addressed. Matching is term-based, so confirm manually.`, severity: missing.length > qs.length / 2 ? 'high' : 'medium', location: { field: 'faq' }, recommendation: 'Answer each question directly, in an FAQ or under a heading that states it.', evidence: { unanswered: missing.map((r) => r.requirement).slice(0, 12), partial: part.map((r) => r.requirement).slice(0, 12) }, requiresHumanReview: true }] : []);
  }

  // ---- CTAs
  const ctaWanted = [...b.ctas, ...(b.ctaRecommendation ? [b.ctaRecommendation] : [])].filter(Boolean);
  if (ctaWanted.length === 0) col.skip('brief.ctas', 'The brief asks for no specific CTA.');
  else {
    const tail = `${c.conclusion}\n${c.sections.slice(-2).map((s) => s.content).join('\n')}`;
    const cs: BriefRequirement[] = ctaWanted.map((cta) => {
      const cov = Math.max(termCoverage(tail, cta), termCoverage(doc.plainText, cta) * 0.85);
      return { type: 'cta' as const, requirement: cta, status: grade(cov, 0.6, 0.35), evidence: `${Math.round(cov * 100)}% of its terms appear` };
    });
    reqs.push(...cs);
    const missing = cs.filter((r) => r.status === 'missing');
    col.record('brief.ctas', creditOf(cs), `${cs.length - missing.length} of ${cs.length} CTA requirement(s) reflected.`, missing.length ? [{ title: 'Requested call to action not found', description: 'The CTA the brief asks for does not appear in the content.', severity: 'low', location: { field: 'conclusion' }, recommendation: 'Add the requested CTA near the end of the content.', evidence: { requested: missing.map((r) => r.requirement).slice(0, 5) } }] : []);
  }

  // ---- internal links from the brief
  if (b.internalLinks.length === 0) col.skip('brief.internal_links', 'The brief recommends no internal links.');
  else {
    const have = new Set([...c.internalLinks.map((l) => normalizeUrl(l.destinationUrl)), ...doc.links.map((l) => normalizeUrl(l.url))]);
    const ls: BriefRequirement[] = b.internalLinks.map((l) => ({ type: 'internal_link' as const, requirement: `${l.anchorText} → ${l.destinationUrl}`, status: have.has(normalizeUrl(l.destinationUrl)) ? 'covered' as const : 'missing' as const, evidence: null }));
    reqs.push(...ls);
    const missing = ls.filter((r) => r.status === 'missing');
    col.record('brief.internal_links', creditOf(ls), `${ls.length - missing.length} of ${ls.length} recommended link(s) used.`, missing.length ? [{ title: 'Recommended internal links not used', description: `${missing.length} internal link(s) the brief recommends are not in the content.`, severity: 'low', location: { field: 'links' }, recommendation: 'Add the recommended links where they help the reader.', evidence: { missing: missing.map((r) => r.requirement).slice(0, 8) } }] : []);
  }

  // ---- word count (informational)
  if (!b.wordCountRange) col.skip('brief.word_count', 'The brief gives no word-count range.');
  else {
    const tol = col.cfg<number>('brief.word_count', 'tolerance');
    const words = wordCount(doc.plainText);
    const { min, max } = b.wordCountRange;
    const status: RequirementStatus = words >= min * (1 - tol) && words <= max * (1 + tol) ? 'covered' : 'partial';
    reqs.push({ type: 'word_count', requirement: `${min}-${max} words`, status, evidence: `${words} words` });
    col.record('brief.word_count', status === 'covered' ? 1 : 0.5, `${words} words against a brief range of ${min}-${max}.`, status === 'covered' ? [] : [{ title: words < min ? 'Shorter than the brief range' : 'Longer than the brief range', description: `The content has ${words} words; the brief expects ${min}-${max}. Length itself is not a quality measure, but a large gap often means missing or padded sections.`, severity: 'low', location: { field: 'content' }, recommendation: words < min ? 'Check whether required sections are thin or missing.' : 'Check for padding or repetition.', evidence: { words, range: b.wordCountRange, tolerance: tol } }]);
  }

  col.extras.briefRequirements = reqs;
}
