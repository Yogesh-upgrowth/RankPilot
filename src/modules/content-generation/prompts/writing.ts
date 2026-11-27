import { CONTENT_SHAPE, FAQ_ANSWER_SHAPE, METADATA_SHAPE, QUALITY_REVIEW_SHAPE, REFRESH_SHAPE, SECTION_REWRITE_SHAPE, type BriefBody } from '../schemas';
import { getTemplate } from '../templates';
import type { BrandVoiceProfile, ContentOutline, ContentType, InternalLinkSuggestion, SearchIntent } from '../types';
import { untrusted } from '../utils/text';
import type { BuiltPrompt } from './planning';
import { brandVoiceBlock, factsBlock, jsonFooter, linksBlock, pageBlock, SYSTEM_RULES, type PageContext } from './shared';

// ---------------------------------------------------------------- full document
export interface ContentPromptInput {
  contentType: ContentType;
  primaryKeyword: string;
  secondaryKeywords: string[];
  intent: SearchIntent;
  audience: string | null;
  target: { country: string; language: string };
  title: string;
  brief: BriefBody;
  outline: ContentOutline | null;
  relatedQuestions: string[];
  page: PageContext | null;
  links: InternalLinkSuggestion[];
  facts: string[];
  voice: BrandVoiceProfile | null;
  /** Extra instruction when regenerating. */
  instruction: string | null;
  businessName: string | null;
}

export function buildContentPrompt(input: ContentPromptInput): BuiltPrompt<ContentPromptInput> {
  const t = getTemplate(input.contentType);
  const spec = input.outline
    ? `APPROVED OUTLINE (follow it; keep the headings unless a heading is clearly wrong):\n${JSON.stringify(input.outline, null, 1)}`
    : `NO OUTLINE: build the structure from the brief's requiredSections.\nBRIEF SECTIONS:\n${JSON.stringify(input.brief.requiredSections, null, 1)}`;
  const prompt = `TASK: Write the complete ${t.label.toLowerCase()} described below. ${input.page ? 'This is a PROPOSED REPLACEMENT for an existing page; improve on it, do not copy it blindly, and keep any true facts it contains.' : ''}

CONTENT TYPE: ${t.label} (${t.wordRange.min}-${t.wordRange.max} words unless the brief says otherwise: ${input.brief.wordCountRange.min}-${input.brief.wordCountRange.max})
STRUCTURE: ${t.structureGuidance}
TEMPLATE FIELDS: ${t.extrasGuidance}
TITLE (working H1): ${input.title}
PRIMARY KEYWORD: ${input.primaryKeyword}  (use naturally in the H1, the introduction, a relevant heading and the SEO title/meta description; never forced)
SECONDARY KEYWORDS (cover as topics, not repeated phrases): ${input.secondaryKeywords.join(', ') || 'none'}
SEARCH INTENT: ${input.intent}
AUDIENCE: ${input.audience ?? 'not specified'}
MARKET: ${input.target.country} / ${input.target.language} (write in this language)
${input.businessName ? `BUSINESS: ${input.businessName}\n` : ''}${input.instruction ? `EDITOR INSTRUCTION FOR THIS RUN: ${input.instruction}\n` : ''}
BRIEF:
- Angle: ${input.brief.angle}
- Searcher wants: ${input.brief.intentAnalysis.searcherWants}
- Problem to solve: ${input.brief.intentAnalysis.problemToSolve}
- Expected information: ${input.brief.intentAnalysis.expectedInformation.join('; ')}
- Examples to include: ${input.brief.examples.join('; ') || 'use sensible, clearly generic examples'}
- CTAs: ${input.brief.ctas.join('; ') || 'one relevant call to action'}
- Questions to answer: ${[...new Set([...input.brief.questionsToAnswer, ...input.relatedQuestions])].join('; ') || 'none'}
- Opportunities to be more useful than existing results: ${input.brief.competitorInsights.opportunities.join('; ') || 'n/a'}
- Claims needing verification: ${input.brief.claimsToVerify.join('; ') || 'none'}

${spec}

${pageBlock(input.page)}

${linksBlock(input.links)}

${factsBlock(input.facts)}

${brandVoiceBlock(input.voice)}

Output rules: "title" is the H1. "seoTitle" about 50-60 characters, "metaDescription" about 120-155 characters, written to earn the click without exaggeration. Section "content" is markdown (no HTML). Add "faqs" only for real questions from the brief or research (direct answers; do not promise rich results). List anything unverifiable in "claimsToVerify".${jsonFooter(CONTENT_SHAPE)}`;
  return { system: SYSTEM_RULES, prompt, shape: CONTENT_SHAPE, context: input };
}

// ---------------------------------------------------------------- targeted edits
export type EditInstruction = 'rewrite' | 'expand' | 'shorten' | 'change_tone' | 'improve_clarity' | 'simplify' | 'add_examples' | 'new_introduction';

const INSTRUCTION_TEXT: Record<EditInstruction, string> = {
  rewrite: 'Rewrite it with fresh wording and structure while keeping every factual point.',
  expand: 'Expand it with more useful detail and examples (roughly 40-60% longer) without padding.',
  shorten: 'Shorten it to roughly 60% of its length, keeping the essential points.',
  change_tone: 'Rewrite it in the requested tone while keeping the facts unchanged.',
  improve_clarity: 'Improve clarity: simpler sentences, clearer structure, no new facts.',
  simplify: 'Simplify the language for a general reader without losing accuracy.',
  add_examples: 'Add one or two concrete, clearly generic examples. Do not invent customers, statistics or named sources.',
  new_introduction: 'Write a new introduction that states the reader problem and what the page delivers.',
};

export interface SectionEditInput {
  kind: 'section' | 'introduction' | 'conclusion';
  heading: string | null;
  content: string;
  instruction: EditInstruction;
  tone: string | null;
  note: string | null;
  title: string;
  primaryKeyword: string;
  secondaryKeywords: string[];
  intent: SearchIntent;
  audience: string | null;
  otherHeadings: string[];
  facts: string[];
  voice: BrandVoiceProfile | null;
}

export function buildSectionEditPrompt(input: SectionEditInput): BuiltPrompt<SectionEditInput> {
  const prompt = `TASK: ${INSTRUCTION_TEXT[input.instruction]}${input.tone ? ` Requested tone: ${input.tone}.` : ''}
Edit ONLY this ${input.kind}${input.heading ? ` ("${input.heading}")` : ''} of the document "${input.title}". Keep it consistent with the rest of the document and do not repeat content from the other sections.
PRIMARY KEYWORD: ${input.primaryKeyword} | SEARCH INTENT: ${input.intent} | AUDIENCE: ${input.audience ?? 'not specified'}
OTHER HEADINGS: ${input.otherHeadings.join(' | ') || 'none'}
${input.note ? `EDITOR NOTE: ${input.note}\n` : ''}CURRENT TEXT:
${untrusted('current_section', input.content, 8000)}

${factsBlock(input.facts)}

${brandVoiceBlock(input.voice)}${jsonFooter(SECTION_REWRITE_SHAPE)}`;
  return { system: SYSTEM_RULES, prompt, shape: SECTION_REWRITE_SHAPE, context: input };
}

export interface MetadataInput {
  title: string;
  introduction: string;
  primaryKeyword: string;
  secondaryKeywords: string[];
  intent: SearchIntent;
  audience: string | null;
  currentSeoTitle: string;
  currentMetaDescription: string;
  note: string | null;
  voice: BrandVoiceProfile | null;
}

export function buildMetadataPrompt(input: MetadataInput): BuiltPrompt<MetadataInput> {
  const prompt = `TASK: Write a new SEO title (about 50-60 characters) and meta description (about 120-155 characters) for this page. Use the primary keyword naturally, match the ${input.intent} intent, describe what the page really contains, and avoid exaggeration, fake urgency and unverifiable claims.
H1: ${input.title}
PRIMARY KEYWORD: ${input.primaryKeyword} | SECONDARY: ${input.secondaryKeywords.join(', ') || 'none'}
AUDIENCE: ${input.audience ?? 'not specified'}
INTRODUCTION: ${input.introduction.slice(0, 800)}
CURRENT SEO TITLE: ${input.currentSeoTitle}
CURRENT META DESCRIPTION: ${input.currentMetaDescription}
${input.note ? `EDITOR NOTE: ${input.note}\n` : ''}
${brandVoiceBlock(input.voice)}${jsonFooter(METADATA_SHAPE)}`;
  return { system: SYSTEM_RULES, prompt, shape: METADATA_SHAPE, context: input };
}

export interface FaqAnswerInput {
  question: string;
  currentAnswer: string;
  note: string | null;
  title: string;
  primaryKeyword: string;
  facts: string[];
  voice: BrandVoiceProfile | null;
}

export function buildFaqAnswerPrompt(input: FaqAnswerInput): BuiltPrompt<FaqAnswerInput> {
  const prompt = `TASK: Write a clear, direct, useful answer (2-5 sentences) to this FAQ question for the document "${input.title}". Answer the question first, then add the most useful detail. Do not invent facts, statistics or sources.
QUESTION: ${input.question}
CURRENT ANSWER: ${input.currentAnswer || '(none)'}
${input.note ? `EDITOR NOTE: ${input.note}\n` : ''}${factsBlock(input.facts)}

${brandVoiceBlock(input.voice)}${jsonFooter(FAQ_ANSWER_SHAPE)}`;
  return { system: SYSTEM_RULES, prompt, shape: FAQ_ANSWER_SHAPE, context: input };
}

export interface QualityReviewInput {
  title: string;
  contentType: ContentType;
  primaryKeyword: string;
  intent: SearchIntent;
  audience: string | null;
  text: string;
  voice: BrandVoiceProfile | null;
}

export function buildQualityReviewPrompt(input: QualityReviewInput): BuiltPrompt<QualityReviewInput> {
  const prompt = `TASK: Review the draft below as a critical editor. Score each dimension 0-100 and give concrete notes (what to fix, not praise). Judge relevance to the ${input.intent} intent for "${input.primaryKeyword}", clarity, completeness, readability, usefulness${input.voice ? ' and consistency with the brand voice' : ''}. This is an editorial opinion, NOT a plagiarism or originality check, so do not comment on originality.
AUDIENCE: ${input.audience ?? 'not specified'}
${brandVoiceBlock(input.voice)}

DRAFT "${input.title}":
${untrusted('draft', input.text, 14000)}${jsonFooter(QUALITY_REVIEW_SHAPE)}`;
  return { system: SYSTEM_RULES, prompt, shape: QUALITY_REVIEW_SHAPE, context: input };
}

// ---------------------------------------------------------------- refresh
export interface RefreshPromptInput {
  site: { domain: string; businessDescription: string | null };
  pages: {
    page: PageContext;
    primaryKeyword: string | null;
    intent: SearchIntent;
    problems: string[];
    missingSubtopics: string[];
    missingQuestions: string[];
  }[];
  voice: BrandVoiceProfile | null;
}

export function buildRefreshPrompt(input: RefreshPromptInput): BuiltPrompt<RefreshPromptInput> {
  const prompt = `TASK: For each existing page below, propose concrete improvements. These are SUGGESTIONS for a human to review; nothing is applied to the live site. Use only the problems and data listed. Do not claim a page is outdated unless a listed problem says so with evidence. Do not invent facts.
SITE: ${input.site.domain}${input.site.businessDescription ? ` | ${input.site.businessDescription}` : ''}

${input.pages
  .map(
    (p) => `=== pageId=${p.page.pageId} ===
${pageBlock(p.page)}
TARGET KEYWORD: ${p.primaryKeyword ?? 'none mapped'} | INTENT: ${p.intent}
PROBLEMS: ${p.problems.join('; ') || 'none listed'}
MISSING SUBTOPICS: ${p.missingSubtopics.join('; ') || 'none'}
MISSING QUESTIONS: ${p.missingQuestions.join('; ') || 'none'}`,
  )
  .join('\n\n')}

${brandVoiceBlock(input.voice)}${jsonFooter(REFRESH_SHAPE)}`;
  return { system: SYSTEM_RULES, prompt, shape: REFRESH_SHAPE, context: input };
}
