import type { ContentBodySnapshot, QualityReport } from '../types';
import { countPhrase, phraseIn, termCoverage, wordCount } from './text';

const fullText = (b: ContentBodySnapshot) =>
  [b.introduction, ...b.sections.map((s) => `${s.heading}\n${s.content}`), b.conclusion, ...b.faqs.map((f) => `${f.question}\n${f.answer}`)].join('\n\n');

/**
 * Reports WHERE the keywords appear. Deliberately descriptive: there is no density target, and exact-match phrases are
 * not required in every location (natural language and intent win).
 */
export function checkKeywordUsage(body: ContentBodySnapshot, primary: string, secondary: string[], questions: string[]): QualityReport['keywordUsage'] {
  const headings = body.sections.map((s) => s.heading).join('\n');
  const text = fullText(body);
  const locations = (kw: string) => {
    const out: string[] = [];
    if (phraseIn(body.title, kw)) out.push('title');
    if (phraseIn(body.seoTitle, kw)) out.push('seoTitle');
    if (phraseIn(body.metaDescription, kw)) out.push('metaDescription');
    if (phraseIn(body.introduction, kw)) out.push('introduction');
    if (phraseIn(headings, kw)) out.push('headings');
    if (body.sections.some((s) => phraseIn(s.content, kw))) out.push('body');
    if (phraseIn(body.conclusion, kw)) out.push('conclusion');
    if (body.faqs.some((f) => phraseIn(`${f.question} ${f.answer}`, kw))) out.push('faqs');
    return out;
  };
  return {
    primary: {
      keyword: primary,
      inTitle: phraseIn(body.title, primary),
      inH1: phraseIn(body.title, primary),
      inSeoTitle: phraseIn(body.seoTitle, primary),
      inMetaDescription: phraseIn(body.metaDescription, primary),
      inIntroduction: phraseIn(body.introduction, primary),
      inHeadings: phraseIn(headings, primary),
      occurrences: countPhrase(text, primary),
    },
    // A secondary topic counts as covered when its phrase is present, or most of its terms appear in headings/body.
    secondary: secondary.map((kw) => {
      const locs = locations(kw);
      return { keyword: kw, covered: locs.length > 0 || termCoverage(text, kw) >= 0.8, locations: locs };
    }),
    questionsCovered: questions.map((q) => ({
      question: q,
      covered: body.faqs.some((f) => termCoverage(f.question, q) >= 0.7) || body.sections.some((s) => termCoverage(s.heading, q) >= 0.7) || termCoverage(headings, q) >= 0.8,
    })),
  };
}

export const bodyWordCount = (b: ContentBodySnapshot) => wordCount(fullText(b));
export { fullText as bodyText };
