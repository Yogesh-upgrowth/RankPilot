import { contentTerms, countPhrase, normWords, phraseIn, termCoverage } from '../../content-generation/utils/text';
import type { ValidationInput } from '../types/context';
import { clip, type Collector } from '../utils/collector';
import type { ParsedDoc } from '../utils/doc';

const norm = (s: string) => normWords(s).join(' ');

export function analyzeKeywords(input: ValidationInput, doc: ParsedDoc, col: Collector) {
  const c = input.content;
  const kw = c.targeting.primaryKeyword.trim();
  const secondary = c.targeting.secondaryKeywords.filter((s) => s.trim());
  const headingsText = c.sections.map((s) => s.heading).join('\n');

  if (!kw) {
    for (const id of ['kw.primary_placement', 'kw.stuffing', 'kw.relevance', 'kw.cannibalization', 'kw.research_presence']) col.skip(id, 'The content has no primary keyword.');
  } else {
    const terms = [...new Set(contentTerms(kw))];
    const variantCov = col.cfg<number>('kw.primary_placement', 'variantCoverage') ?? 1;
    /** exact phrase = 'exact'; all terms present in any order = 'variant' (counts as natural wording); otherwise 'absent'. */
    const where = (text: string): 'exact' | 'variant' | 'absent' => (phraseIn(text, kw) ? 'exact' : terms.length >= 2 && termCoverage(text, kw) >= variantCov ? 'variant' : 'absent');
    const slugText = c.slug.replace(/-/g, ' ');

    // ---- kw.primary_placement
    const loc = {
      h1: where(c.title),
      seoTitle: where(c.seoTitle),
      introduction: where(c.introduction),
      headings: where(headingsText),
      metaDescription: where(c.metaDescription),
      slug: c.slug ? where(slugText) : ('absent' as const),
    };
    const parts: [keyof typeof loc, number][] = [['h1', 0.25], ['seoTitle', 0.2], ['introduction', 0.2], ['metaDescription', 0.15], ['headings', 0.1], ['slug', 0.1]];
    const evaluable = parts.filter(([k]) => !(k === 'slug' && (!c.slug || c.purpose === 'improve_existing')));
    const totalW = evaluable.reduce((n, [, w]) => n + w, 0);
    const got = evaluable.reduce((n, [k, w]) => n + (loc[k] === 'exact' ? w : loc[k] === 'variant' ? w * 0.9 : 0), 0);
    const spec = (field: 'title' | 'seoTitle' | 'introduction' | 'metaDescription' | 'section' | 'slug', title: string, severity: 'high' | 'medium' | 'low', recommendation: string, evidence: Record<string, unknown>) => ({ title, description: `The target keyword "${kw}" (or a natural variant) was not found in this location.`, severity, location: { field }, recommendation, evidence: { targetKeyword: kw, ...evidence } });
    const issues = [];
    if (loc.h1 === 'absent') issues.push(spec('title', 'Primary keyword missing from H1', 'high', 'Consider naturally incorporating the target topic into the H1.', { currentH1: c.title }));
    if (loc.seoTitle === 'absent' && c.seoTitle) issues.push(spec('seoTitle', 'Primary keyword missing from SEO title', 'high', 'Lead the title tag with the target topic where it reads naturally.', { currentSeoTitle: c.seoTitle }));
    if (loc.introduction === 'absent') issues.push(spec('introduction', 'Primary keyword missing from the introduction', 'medium', 'Mention the topic in the first paragraph so readers and search engines see it early.', { introductionExcerpt: clip(c.introduction, 140) }));
    if (loc.metaDescription === 'absent' && c.metaDescription) issues.push(spec('metaDescription', 'Primary keyword missing from the meta description', 'medium', 'Work the topic into the description in a natural sentence.', { currentMetaDescription: clip(c.metaDescription) }));
    if (loc.headings === 'absent' && c.sections.length) issues.push(spec('section', 'Primary keyword missing from all section headings', 'low', 'Use the topic (or a close variant) in at least one H2 where it fits the section.', { headings: c.sections.map((s) => s.heading).slice(0, 8) }));
    if (loc.slug === 'absent' && c.slug && c.purpose !== 'improve_existing') issues.push(spec('slug', 'Primary keyword missing from the URL slug', 'low', 'Consider a slug that contains the main topic words.', { slug: c.slug }));
    col.extras.keywordPlacement = loc;
    col.record('kw.primary_placement', totalW ? got / totalW : 1, `Placement: ${Object.entries(loc).map(([k, v]) => `${k}=${v}`).join(', ')}.`, issues);

    // ---- kw.stuffing (detector, not a density target)
    const bodyWords = doc.words;
    const minWords = col.cfg<number>('kw.stuffing', 'minWordsForDensity');
    if (bodyWords < minWords) col.skip('kw.stuffing', `Only ${bodyWords} words; too short to judge repetition (needs ${minWords}).`);
    else {
      const occ = countPhrase(`${c.title}\n${doc.plainText}`, kw);
      const share = (occ * 100) / bodyWords; // exact-phrase occurrences per 100 words
      const maxShare = col.cfg<number>('kw.stuffing', 'maxPerHundredWords');
      const maxHeading = col.cfg<number>('kw.stuffing', 'maxHeadingShare');
      const withKw = c.sections.filter((s) => phraseIn(s.heading, kw)).length;
      const headingShare = c.sections.length >= 4 ? withKw / c.sections.length : 0;
      const issues = [];
      if (share > maxShare) issues.push({ title: 'Possible keyword stuffing', description: `The exact phrase "${kw}" appears ${occ} times in ${bodyWords} words (${share.toFixed(1)} per 100 words).`, severity: 'high' as const, location: { field: 'content' as const }, recommendation: 'Replace some repetitions with pronouns, synonyms and related terms so the text reads naturally. There is no ideal density; this only flags extreme repetition.', evidence: { occurrences: occ, wordCount: bodyWords, per100Words: Math.round(share * 10) / 10, flagThresholdPer100Words: maxShare } });
      if (headingShare > maxHeading) issues.push({ title: 'Keyword repeated in most headings', description: `${withKw} of ${c.sections.length} section headings repeat the exact keyword.`, severity: 'medium' as const, location: { field: 'section' as const }, recommendation: 'Vary the headings so each describes its own sub-topic.', evidence: { headingsWithKeyword: withKw, headings: c.sections.length } });
      col.record('kw.stuffing', issues.length ? 0 : 1, issues.length ? 'Unnatural repetition detected.' : `Keyword usage looks natural (${occ} occurrences, ${share.toFixed(1)} per 100 words).`, issues);
    }

    // ---- kw.relevance
    {
      const cov = termCoverage(doc.plainText, kw);
      const occ = countPhrase(doc.plainText, kw);
      const min = col.cfg<number>('kw.relevance', 'minTermCoverage');
      if (cov >= min && (occ > 0 || terms.length < 2 || cov >= 0.99)) col.pass('kw.relevance', `${Math.round(cov * 100)}% of the keyword terms appear in the body.`);
      else col.fail('kw.relevance', 'The body barely discusses the keyword.', [{ title: occ === 0 && cov === 0 ? 'Primary keyword absent from the body' : 'Body only partly covers the primary keyword', description: `${Math.round(cov * 100)}% of the keyword terms appear in the body text.`, severity: occ === 0 && cov < 0.34 ? 'high' : 'medium', location: { field: 'content' }, recommendation: 'Make sure the body actually explains the topic the keyword describes.', evidence: { targetKeyword: kw, termCoverage: Math.round(cov * 100) / 100, exactOccurrences: occ } }], cov);
    }

    // ---- kw.cannibalization
    if (!input.research || input.research.mappings.length === 0) col.skip('kw.cannibalization', 'No Module 2 page-mapping data is available for this research.');
    else {
      const minScore = col.cfg<number>('kw.cannibalization', 'minMatchScore');
      const conflicts = input.research.mappings.filter((m) => m.primaryKeyword && norm(m.primaryKeyword) === norm(kw) && m.matchScore >= minScore && m.pageId !== input.sourcePage?.id);
      if (conflicts.length) col.fail('kw.cannibalization', 'Another page already targets this keyword.', [{ title: 'Possible keyword cannibalization', description: `${conflicts.length} existing page(s) are already mapped to "${kw}" in the research.`, severity: 'medium', location: { field: 'content' }, recommendation: 'Decide whether to update the existing page instead, differentiate the intent, or consolidate. Page mapping is a heuristic, so confirm manually.', evidence: { targetKeyword: kw, existingPages: conflicts.slice(0, 5).map((m) => ({ url: m.url, matchScore: m.matchScore })) }, requiresHumanReview: true }]);
      else col.pass('kw.cannibalization', 'No other mapped page targets the same primary keyword.');
    }

    // ---- kw.research_presence
    if (!input.research) col.skip('kw.research_presence', 'Research data is unavailable.');
    else if (!input.research.keyword) col.fail('kw.research_presence', 'Keyword not in research.', [{ title: 'Primary keyword not found in the research data', description: 'Module 2 has no record of this keyword, so its intent and demand are unknown (never assumed).', severity: 'low', location: { field: 'content' }, recommendation: 'Add the keyword to the research or confirm the target manually.', evidence: { targetKeyword: kw, researchId: input.research.researchId }, requiresHumanReview: true }]);
    else col.pass('kw.research_presence', `Found in research (volume ${input.research.keyword.metrics.searchVolume ?? 'unavailable'}).`);
  }

  // ---- kw.secondary_coverage
  if (secondary.length === 0) col.skip('kw.secondary_coverage', 'No secondary keywords are targeted.');
  else {
    const haystack = `${c.title}\n${c.seoTitle}\n${c.metaDescription}\n${doc.fullText}`;
    const status = secondary.map((s) => ({ keyword: s, covered: phraseIn(haystack, s) || termCoverage(haystack, s) >= 0.8 }));
    const missing = status.filter((s) => !s.covered).map((s) => s.keyword);
    const frac = (secondary.length - missing.length) / secondary.length;
    const min = col.cfg<number>('kw.secondary_coverage', 'minCoverage');
    col.record('kw.secondary_coverage', frac, `${secondary.length - missing.length} of ${secondary.length} secondary keywords covered.`, missing.length ? [{ title: 'Secondary keywords not covered', description: `${missing.length} of ${secondary.length} secondary keywords do not appear in the content.`, severity: frac < min ? 'medium' : 'low', location: { field: 'content' }, recommendation: 'Cover these related topics where they fit naturally (a section, an example or an FAQ) rather than inserting the phrases.', evidence: { missing: missing.slice(0, 15), covered: status.filter((s) => s.covered).map((s) => s.keyword).slice(0, 15) } }] : []);
  }
}
