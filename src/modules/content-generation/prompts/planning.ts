import { BRIEF_SHAPE, OUTLINE_SECTION_SHAPE, OUTLINE_SHAPE, STRATEGY_SHAPE, type BriefBody } from '../schemas';
import { getTemplate } from '../templates';
import type { BrandVoiceProfile, ContentOutline, ContentType, InternalLinkSuggestion, SearchIntent } from '../types';
import { brandVoiceBlock, factsBlock, jsonFooter, linksBlock, pageBlock, researchBlock, SYSTEM_RULES, typeLabel, type PageContext, type ResearchContext } from './shared';

export interface BuiltPrompt<C> {
  system: string;
  prompt: string;
  shape: string;
  context: C;
}

// ---------------------------------------------------------------- strategy narrative
export interface StrategyPromptInput {
  site: { domain: string; businessDescription: string | null; industry: string | null };
  audience: string | null;
  topics: { topicId: string; keyword: string; action: 'create_new' | 'update_existing'; contentType: ContentType; intent: SearchIntent; priorityScore: number; tier: string; secondary: string[]; existingPageUrl: string | null; reason: string }[];
  voice: BrandVoiceProfile | null;
}

export function buildStrategyPrompt(input: StrategyPromptInput): BuiltPrompt<StrategyPromptInput> {
  const prompt = `TASK: Write the narrative for an SEO content strategy. The topics were already selected and prioritised by a deterministic scoring model; do NOT reorder, add or drop topics. For each topic give a working title, a one-paragraph angle that fits the search intent, the target audience, and a short rationale grounded ONLY in the data below (do not cite search volume as the sole reason).

SITE: ${input.site.domain}${input.site.industry ? ` | ${input.site.industry}` : ''}${input.site.businessDescription ? ` | ${input.site.businessDescription}` : ''}
DEFAULT AUDIENCE: ${input.audience ?? 'not specified (infer cautiously from the business description, or say it is unspecified)'}

${brandVoiceBlock(input.voice)}

SELECTED TOPICS:
${input.topics.map((t) => `- topicId=${t.topicId} | "${t.keyword}" | ${t.action} | ${typeLabel(t.contentType)} | intent ${t.intent} | priority ${t.priorityScore} (${t.tier}) | related: ${t.secondary.slice(0, 5).join(', ') || 'none'} | ${t.existingPageUrl ? `existing page ${t.existingPageUrl}` : 'no existing page'} | ${t.reason}`).join('\n')}

Also write "summary": 3-6 sentences on what the strategy focuses on and why, mentioning any data limitations.${jsonFooter(STRATEGY_SHAPE)}`;
  return { system: SYSTEM_RULES, prompt, shape: STRATEGY_SHAPE, context: input };
}

// ---------------------------------------------------------------- brief
export interface BriefPromptInput {
  contentType: ContentType;
  research: ResearchContext;
  audience: string | null;
  page: PageContext | null;
  links: InternalLinkSuggestion[];
  facts: string[];
  voice: BrandVoiceProfile | null;
  note: string | null;
}

export function buildBriefPrompt(input: BriefPromptInput): BuiltPrompt<BriefPromptInput> {
  const t = getTemplate(input.contentType);
  const prompt = `TASK: Create a detailed content brief for a ${t.label.toLowerCase()} targeting the primary keyword. The brief will be reviewed and edited by a human before any writing happens, so make it concrete.

CONTENT TYPE: ${t.label}. Typical length ${t.wordRange.min}-${t.wordRange.max} words. Structure: ${t.structureGuidance}
TARGET AUDIENCE: ${input.audience ?? 'not specified; infer cautiously from the data and state assumptions in the angle'}
${input.note ? `EDITOR NOTE: ${input.note}\n` : ''}
${researchBlock(input.research)}

${pageBlock(input.page)}

${linksBlock(input.links)}

${factsBlock(input.facts)}

${brandVoiceBlock(input.voice)}

Guidance:
- Explain what the searcher wants, what problem to solve, what content type fits, and what information they expect (search intent analysis).
- requiredSections: concrete H2/H3 headings with purpose and key points that satisfy the intent. Include the related questions that deserve an answer.
- competitorInsights: ONLY what the competitor data above supports. If there is none, return empty arrays and do not speculate. Opportunities = ways to be more useful, never copying.
- seo: where the primary keyword fits naturally (title, H1, intro, a relevant heading, SEO title, meta description), how to cover secondary keywords as topics, 2-3 meta description options, and schema types that genuinely fit (e.g. Article, FAQPage, Product). No keyword density targets.
- claimsToVerify: anything the writer must confirm with a real source before publishing.
- slug: short, lowercase, hyphenated, no domain.${jsonFooter(BRIEF_SHAPE)}`;
  return { system: SYSTEM_RULES, prompt, shape: BRIEF_SHAPE, context: input };
}

// ---------------------------------------------------------------- outline
export interface OutlinePromptInput {
  contentType: ContentType;
  title: string;
  primaryKeyword: string;
  secondaryKeywords: string[];
  intent: SearchIntent;
  audience: string | null;
  brief: BriefBody;
  links: InternalLinkSuggestion[];
  voice: BrandVoiceProfile | null;
  /** When set, only this one section is (re)generated; everything else is context. */
  section?: { id: string; heading: string; current: ContentOutline['sections'][number] | null; siblings: string[]; note: string | null } | null;
}

export function buildOutlinePrompt(input: OutlinePromptInput): BuiltPrompt<OutlinePromptInput> {
  const t = getTemplate(input.contentType);
  const briefJson = JSON.stringify(
    { angle: input.brief.angle, intentAnalysis: input.brief.intentAnalysis, requiredSections: input.brief.requiredSections, questionsToAnswer: input.brief.questionsToAnswer, subtopics: input.brief.subtopics, examples: input.brief.examples, ctas: input.brief.ctas },
    null,
    1,
  );
  if (input.section) {
    const s = input.section;
    const prompt = `TASK: Regenerate ONE section of a ${t.label.toLowerCase()} outline. Keep it consistent with the other sections and avoid repeating them.
TITLE: ${input.title}
PRIMARY KEYWORD: ${input.primaryKeyword}
OTHER SECTIONS: ${s.siblings.join(' | ') || 'none'}
SECTION TO REGENERATE (id ${s.id}): ${JSON.stringify(s.current)}
${s.note ? `EDITOR NOTE: ${s.note}\n` : ''}APPROVED BRIEF:\n${briefJson}${jsonFooter(OUTLINE_SECTION_SHAPE)}`;
    return { system: SYSTEM_RULES, prompt, shape: OUTLINE_SECTION_SHAPE, context: input };
  }
  const prompt = `TASK: Turn the approved brief into a structured ${t.label.toLowerCase()} outline (H1, introduction purpose, H2/H3 sections with key points, questions to answer, examples, internal link opportunities, conclusion purpose, CTA recommendation). Follow the brief; do not write the article itself.
STRUCTURE: ${t.structureGuidance}
TITLE (working): ${input.title}
PRIMARY KEYWORD: ${input.primaryKeyword}
SECONDARY KEYWORDS: ${input.secondaryKeywords.join(', ') || 'none'}
SEARCH INTENT: ${input.intent}
AUDIENCE: ${input.audience ?? 'not specified'}
${t.requiredRoles.length ? `Required section roles: ${t.requiredRoles.join(', ')} (set "role" on those sections).\n` : ''}
BRIEF:\n${briefJson}

${linksBlock(input.links)}

${brandVoiceBlock(input.voice)}${jsonFooter(OUTLINE_SHAPE)}`;
  return { system: SYSTEM_RULES, prompt, shape: OUTLINE_SHAPE, context: input };
}
