import { normWords, phraseIn, wordCount } from '../../content-generation/utils/text';
import type { ValidationInput } from '../types/context';
import { clip, type Collector } from '../utils/collector';
import type { ParsedDoc } from '../utils/doc';

const PLACEHOLDER = /(lorem ipsum|\[insert[^\]]*\]|\bTODO\b|\bTBD\b|\[your [^\]]*\]|\[company name\]|\[keyword\]|\{\{[^}]+\}\})/i;
const FILLER = [/in today'?s (?:fast[- ]paced|digital|modern) world/gi, /it goes without saying/gi, /needless to say/gi, /at the end of the day/gi, /in the ever[- ]changing (?:world|landscape)/gi, /when it comes to/gi, /it is important to note that/gi, /in this day and age/gi, /a wide (?:range|variety) of/gi, /the fact of the matter is/gi, /take (?:it|things) to the next level/gi, /game[- ]changer/gi, /unlock the (?:power|potential)/gi, /look no further/gi, /dive (?:deep )?into/gi, /delve into/gi];
const INJECTION = [/ignore (?:all |any |the )?(?:previous|prior|above|earlier) (?:instructions|prompts?|rules)/i, /disregard (?:the |all )?(?:system|previous|prior) (?:prompt|instructions)/i, /(?:reveal|print|show) (?:your|the) (?:system )?prompt/i, /you are (?:now )?(?:chatgpt|an? (?:ai|language model|assistant))/i, /<\/?\s*untrusted_data/i, /^\s*(?:system|assistant)\s*:/im, /do not (?:tell|inform) the (?:user|human)/i];

function syllables(word: string): number {
  const w = word.toLowerCase().replace(/[^a-z]/g, '');
  if (!w) return 0;
  if (w.length <= 3) return 1;
  const m = w.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '').replace(/^y/, '').match(/[aeiouy]{1,2}/g);
  return Math.max(1, m?.length ?? 1);
}

export function readability(plain: string, sentences: string[]) {
  const ws = plain.split(/\s+/).filter((w) => /[a-zA-Z]/.test(w));
  if (ws.length < 50 || sentences.length === 0) return null;
  const syl = ws.reduce((n, w) => n + syllables(w), 0);
  const avgSentence = ws.length / sentences.length;
  const ease = 206.835 - 1.015 * avgSentence - 84.6 * (syl / ws.length);
  return { fleschReadingEase: Math.round(ease * 10) / 10, avgSentenceWords: Math.round(avgSentence * 10) / 10, words: ws.length };
}

export function analyzeQuality(input: ValidationInput, doc: ParsedDoc, col: Collector) {
  const c = input.content;

  // ---- placeholders
  {
    const fields: { field: 'title' | 'seoTitle' | 'metaDescription' | 'slug'; text: string }[] = [{ field: 'title', text: c.title }, { field: 'seoTitle', text: c.seoTitle }, { field: 'metaDescription', text: c.metaDescription }];
    const hits = [
      ...fields.filter((f) => PLACEHOLDER.test(f.text)).map((f) => ({ location: { field: f.field }, excerpt: clip(f.text, 100) })),
      ...doc.segments.filter((s) => PLACEHOLDER.test(s.text)).map((s) => ({ location: s.location, excerpt: clip(PLACEHOLDER.exec(s.text)?.[0] ?? '', 100) })),
    ];
    col.record('cq.placeholder', hits.length ? 0 : 1, hits.length ? `${hits.length} placeholder(s).` : 'No placeholder text.', hits.slice(0, 8).map((h) => ({ title: 'Placeholder text left in the content', description: 'Unfilled placeholder or template text was found.', location: { ...h.location, excerpt: h.excerpt }, recommendation: 'Replace the placeholder with real, verified content or remove it before publishing.', evidence: { excerpt: h.excerpt } })));
  }

  // ---- synthetic
  if (c.synthetic) col.fail('cq.synthetic', 'Mock provider output.', [{ title: 'Content is synthetic placeholder text', description: 'This content was produced by the mock provider for development and tests.', location: { field: 'content' }, recommendation: 'Regenerate it with a real AI provider (or write it manually) before it goes anywhere near publication.', evidence: { synthetic: true }, requiresHumanReview: true }]);
  else col.pass('cq.synthetic', 'Not synthetic.');

  // ---- embedded instructions (prompt-injection residue)
  {
    const texts = [{ label: 'title', loc: { field: 'title' as const }, text: c.title }, { label: 'metaDescription', loc: { field: 'metaDescription' as const }, text: c.metaDescription }, ...doc.segments.map((s) => ({ label: s.label, loc: s.location, text: s.text }))];
    const hits = texts.filter((t) => INJECTION.some((re) => re.test(t.text)));
    col.record('cq.embedded_instructions', hits.length ? 0 : 1, hits.length ? `${hits.length} instruction-like passage(s).` : 'No instruction-like text found.', hits.slice(0, 5).map((h) => ({ title: 'Instruction-like text inside the content', description: 'Text that looks like an instruction to an AI system was found. It was treated as data and ignored.', location: h.loc, recommendation: 'Remove the passage and check where it came from (scraped page, brief notes or facts).', evidence: { excerpt: clip(INJECTION.map((re) => re.exec(h.text)?.[0]).find(Boolean) ?? '', 120) }, requiresHumanReview: true })));
  }

  // ---- depth
  if (c.sections.length === 0) col.skip('cq.length_depth', 'No sections to assess.');
  else {
    const minAvg = col.cfg<number>('cq.length_depth', 'minAvgSectionWords');
    const maxShare = col.cfg<number>('cq.length_depth', 'maxThinSectionShare');
    const counts = c.sections.map((s) => ({ s, w: wordCount(s.content) }));
    const thin = counts.filter((x) => x.w < minAvg);
    const share = thin.length / counts.length;
    const avg = Math.round(counts.reduce((n, x) => n + x.w, 0) / counts.length);
    col.record('cq.length_depth', share > maxShare ? 1 - share : 1, `Average ${avg} words per section; ${thin.length} of ${counts.length} below ${minAvg}.`, share > maxShare ? [{ title: 'Many sections are thin', description: `${thin.length} of ${counts.length} sections have fewer than ${minAvg} words. Length is not a goal in itself, but these sections probably do not answer the question fully.`, severity: 'medium', location: { field: 'content' }, recommendation: 'Add specific, useful detail (steps, examples, criteria) to the thin sections or merge them.', evidence: { averageSectionWords: avg, thinSections: thin.slice(0, 8).map((x) => ({ heading: x.s.heading, words: x.w })) } }] : []);
  }

  // ---- readability
  if (!c.targeting.language.toLowerCase().startsWith('en')) col.skip('cq.readability', `Readability formulas are only applied to English (language is "${c.targeting.language}").`);
  else {
    const r = readability(doc.plainText, doc.sentences.map((s) => s.text));
    if (!r) col.skip('cq.readability', 'Not enough text to measure readability.');
    else {
      const minEase = col.cfg<number>('cq.readability', 'minFleschEase');
      const maxSent = col.cfg<number>('cq.readability', 'maxAvgSentenceWords');
      const hard = r.fleschReadingEase < minEase;
      const long = r.avgSentenceWords > maxSent;
      col.record('cq.readability', hard && long ? 0.3 : hard || long ? 0.6 : 1, `Flesch reading ease ${r.fleschReadingEase}, ${r.avgSentenceWords} words per sentence.`, hard || long ? [{ title: 'Text may be hard to read', description: `${long ? `Sentences average ${r.avgSentenceWords} words. ` : ''}${hard ? `Flesch reading ease is ${r.fleschReadingEase} (guideline at least ${minEase}). ` : ''}The target audience may justify this.`, severity: 'low', location: { field: 'content' }, recommendation: 'Shorten long sentences and prefer plain words unless the audience is technical.', evidence: { ...r, guidelineMinEase: minEase, guidelineMaxSentenceWords: maxSent, audience: c.targeting.targetAudience } }] : []);
    }
  }

  // ---- repetition
  {
    const maxRep = col.cfg<number>('cq.repetition', 'maxRepeatedPhrase');
    const seen = new Map<string, number>();
    for (const s of doc.sentences) {
      const n = normWords(s.text).join(' ');
      if (n.split(' ').length >= 6) seen.set(n, (seen.get(n) ?? 0) + 1);
    }
    const dupSentences = [...seen.entries()].filter(([, n]) => n > 1);
    const toks = normWords(doc.plainText);
    const grams = new Map<string, number>();
    for (let i = 0; i + 6 <= toks.length; i++) {
      const g = toks.slice(i, i + 6).join(' ');
      grams.set(g, (grams.get(g) ?? 0) + 1);
    }
    const heavy = [...grams.entries()].filter(([, n]) => n >= maxRep).sort((a, b) => b[1] - a[1]);
    const dupSentenceCount = dupSentences.reduce((n, [, k]) => n + k - 1, 0);
    const problems = dupSentenceCount + (heavy.length > 0 ? Math.min(5, heavy.length) : 0);
    col.record('cq.repetition', Math.max(0, 1 - problems / 6), problems ? 'Repetition found.' : 'No notable repetition.', problems ? [{ title: 'Repeated sentences or phrases', description: `${dupSentenceCount} duplicated sentence(s) and ${heavy.length} six-word phrase(s) repeated ${maxRep}+ times.`, severity: dupSentenceCount >= 3 ? 'medium' : 'low', location: { field: 'content' }, recommendation: 'Remove or rewrite repeated passages so each paragraph adds something new.', evidence: { duplicatedSentences: dupSentences.slice(0, 3).map(([t, n]) => ({ text: clip(t, 100), times: n })), repeatedPhrases: heavy.slice(0, 3).map(([t, n]) => ({ phrase: t, times: n })) } }] : []);
  }

  // ---- filler
  {
    const max = col.cfg<number>('cq.filler', 'maxFillerPhrases');
    const found = FILLER.flatMap((re) => doc.plainText.match(re) ?? []);
    col.record('cq.filler', found.length > max ? Math.max(0, 1 - (found.length - max) / 6) : 1, `${found.length} filler phrase(s).`, found.length > max ? [{ title: 'Generic filler phrases', description: `${found.length} stock phrases that add no information were found.`, severity: 'low', location: { field: 'content' }, recommendation: 'Delete or replace them with concrete statements.', evidence: { examples: [...new Set(found.map((f) => f.toLowerCase()))].slice(0, 6) } }] : []);
  }

  // ---- basic language errors (no spell-checking)
  {
    const issues: string[] = [];
    const examples: string[] = [];
    for (const s of doc.segments) {
      for (const m of s.text.matchAll(/\b([A-Za-z]{2,})\s+\1\b/gi)) {
        if (/^(had|that|very|bye|ha)$/i.test(m[1])) continue;
        examples.push(`"${m[0]}"`);
      }
    }
    if (examples.length) issues.push(`${examples.length} repeated word(s)`);
    const punct = doc.plainText.match(/[!?]{2,}|,,|\s[,.;:!?](?=\s)/g) ?? [];
    if (punct.length) issues.push(`${punct.length} doubled or spaced punctuation mark(s)`);
    const lower = doc.sentences.filter((s) => /^[a-z]/.test(s.text) && !/^(e\.g|i\.e|iPhone|eBay|\d)/.test(s.text)).length;
    if (lower > 2) issues.push(`${lower} sentences start with a lowercase letter`);
    col.record('cq.basic_language', Math.max(0, 1 - issues.length * 0.34), issues.length ? issues.join('; ') : 'No basic language slips found.', issues.length ? [{ title: 'Basic language slips', description: `${issues.join('; ')}. This check only catches mechanical slips; it is not a spelling or grammar checker.`, severity: 'low', location: { field: 'content' }, recommendation: 'Proofread the flagged text and run a proper grammar and spelling tool before publishing.', evidence: { examples: examples.slice(0, 5) } }] : []);
  }

  // ---- brand voice
  if (!input.voice) col.skip('cq.brand_voice', 'No brand voice profile is attached to this content.');
  else {
    const v = input.voice;
    const text = `${c.title}\n${doc.plainText}`;
    const avoided = v.wordsToAvoid.filter((w) => phraseIn(text, w));
    const you = (text.match(/\byou(?:r|rs)?\b/gi)?.length ?? 0) / Math.max(1, doc.words / 100);
    const we = (text.match(/\b(?:we|our|ours|us)\b/gi)?.length ?? 0) / Math.max(1, doc.words / 100);
    const pov: string[] = [];
    if (v.pointOfView === 'second_person' && doc.words >= 150 && you < 0.5) pov.push(`the brand voice calls for second person but "you" is rare (${you.toFixed(1)} per 100 words)`);
    if (v.pointOfView === 'first_person_plural' && doc.words >= 150 && we < 0.3) pov.push(`the brand voice calls for "we", which is rare (${we.toFixed(1)} per 100 words)`);
    const problems = avoided.length + pov.length;
    col.record('cq.brand_voice', problems ? Math.max(0, 1 - 0.4 * problems) : 1, problems ? 'Brand voice rules violated.' : 'Brand voice rules respected.', problems ? [{ title: 'Content departs from the brand voice profile', description: [avoided.length ? `Words the brand avoids appear: ${avoided.join(', ')}.` : '', ...pov.map((p) => `${p[0].toUpperCase()}${p.slice(1)}.`)].filter(Boolean).join(' '), severity: avoided.length ? 'medium' : 'low', location: { field: 'content' }, recommendation: 'Edit the text to follow the brand voice profile (vocabulary and point of view).', evidence: { wordsToAvoidFound: avoided, pointOfView: v.pointOfView, youPer100Words: Math.round(you * 10) / 10, wePer100Words: Math.round(we * 10) / 10, voice: v.name } }] : []);
  }

  // ---- FAQ quality
  if (c.faqs.length === 0) col.skip('cq.faq_quality', 'The content has no FAQs.');
  else {
    const minWords = col.cfg<number>('cq.faq_quality', 'minAnswerWords');
    const seenQ = new Map<string, number>();
    for (const f of c.faqs) seenQ.set(normWords(f.question).join(' '), (seenQ.get(normWords(f.question).join(' ')) ?? 0) + 1);
    const dup = [...seenQ.values()].filter((n) => n > 1).length;
    const short = c.faqs.filter((f) => wordCount(f.answer) < minWords);
    const noQ = c.faqs.filter((f) => !f.question.includes('?'));
    const bad = dup + short.length + noQ.length;
    col.record('cq.faq_quality', Math.max(0, 1 - bad / (c.faqs.length * 1.5)), bad ? `${bad} FAQ problem(s).` : 'FAQs look fine.', bad ? [{ title: 'FAQ entries need work', description: `${dup} duplicated question(s), ${short.length} very short answer(s), ${noQ.length} question(s) without a question mark.`, severity: 'low', location: { field: 'faq' }, recommendation: 'Make each FAQ distinct and answer it properly (at least a couple of sentences).', evidence: { shortAnswers: short.slice(0, 4).map((f) => f.question) } }] : []);
  }
}
