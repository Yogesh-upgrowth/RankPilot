import type { ValidationInput } from '../src/modules/seo-validator/types/context';
import { RULES } from '../src/modules/seo-validator/utils/rules';
import type { ResolvedRule } from '../src/modules/seo-validator/types';
import type { RuleSet } from '../src/modules/seo-validator/utils/collector';
import { runDeterministic } from '../src/modules/seo-validator/services/engine';
import { finalize } from '../src/modules/seo-validator/services/engine';
import { DEFAULT_CATEGORY_WEIGHTS } from '../src/modules/seo-validator/types';

export const defaultRules = (over: Record<string, Partial<ResolvedRule>> = {}): RuleSet =>
  new Map(RULES.map((r) => [r.ruleId, { ...r, configuration: { ...r.configuration }, enabled: true, severityOverridden: false, scope: 'default' as const, ...(over[r.ruleId] ?? {}) }]));

const SENTENCES = [
  'Start by looking at how your foot lands, because that decides how much support you really need.',
  'A wet footprint on a dark towel is a quick way to see how flat your arch is.',
  'Stability shoes add a firm section on the inside of the midsole to slow down inward rolling.',
  'Cushioning is a matter of taste, and some runners prefer a soft ride while others like a firmer feel.',
  'Always try shoes on in the afternoon, when your feet are slightly larger after a day of walking.',
  'Leave about a thumb width of space in front of your longest toe so it does not hit the end.',
  'The heel should feel held in place without rubbing, even when you jog on the spot.',
  'Heel drop is the height difference between the heel and the forefoot, measured in millimetres.',
  'A higher drop can take load off the calves, while a lower drop encourages a flatter foot strike.',
  'Road surfaces are smooth and predictable, so lighter shoes with less rubber work well there.',
  'Trails throw roots, mud and loose stone at you, so deeper lugs and a stiffer plate help.',
  'Many people keep one pair for roads and a second pair for muddy weekend routes.',
  'Rotate between two pairs if you run often, because foam needs time to recover between sessions.',
  'Check the outsole for wear patterns, which show where your weight actually goes.',
  'Replace shoes when the midsole looks compressed or creased, even if the upper still looks new.',
  'Socks matter more than people expect, since seams and thick fabric change how a shoe fits.',
  'If you use orthotic insoles, bring them to the fitting and test the shoe with them inside.',
  'Return policies are worth reading, because a shoe can feel different after a few real runs.',
  'Break new pairs in with short runs before committing to a long weekend distance.',
  'Keep a simple log of distance per pair so you know when it is time for a replacement.',
  'Persistent knee or shin pain deserves attention, and a physiotherapist can look at your gait.',
  'Do not chase trends, because the best shoe is the one that fits your foot and your routine.',
  'Lacing techniques such as a heel lock can fix slipping without buying a different model.',
  'Wide feet need a roomy toe box, and many brands now offer extra wide versions of popular models.',
  'Weight matters less than people think, and comfort over an hour beats grams saved on a scale.',
  'Ask staff at a specialist store to watch you run on a treadmill for a few minutes.',
  'Budget models can be perfectly fine for beginners who only run a couple of times each week.',
  'Wash the uppers by hand and let them air dry, never in a hot dryer, to protect the glue.',
];
let cursor = 0;
/** Distinct sentences (no duplicates across the whole fixture) so a clean input does not trip the repetition checks. */
const para = (_topic: string, n = 70) => {
  const out: string[] = [];
  let words = 0;
  while (words < n && out.length < 6) {
    const sentence = SENTENCES[cursor % SENTENCES.length];
    cursor += 1;
    out.push(sentence);
    words += sentence.split(/s+/).length;
  }
  return out.join(' ');
};

export const GOOD_SECTIONS = [
  { id: 's1', heading: 'What are running shoes', level: 2 as const, content: para('', 90) },
  { id: 's2', heading: 'How to choose running shoes for flat feet', level: 2 as const, content: para('', 90) },
  { id: 's3', heading: 'Cushioning and drop', level: 3 as const, content: para('', 90) },
  { id: 's4', heading: 'Trail versus road options', level: 2 as const, content: para('', 90) },
];

/** A clean, well-formed input. Tests override single fields to trigger one rule at a time. */
export function makeInput(over: { content?: Partial<ValidationInput['content']>; brief?: Partial<NonNullable<ValidationInput['brief']>> | null; research?: ValidationInput['research'] | 'none'; site?: Partial<ValidationInput['site']>; voice?: ValidationInput['voice']; options?: Partial<ValidationInput['options']>; siteText?: string; sourcePage?: ValidationInput['sourcePage'] } = {}): ValidationInput {
  const inventory = over.site?.inventory ?? [
    { id: 'p1', url: 'https://runfast.test/', title: 'Run Fast Store | Running Shoes and Gear', h1: 'Running Shoes for Every Runner', headings: ['Shop by type'], wordCount: 300 },
    { id: 'p2', url: 'https://runfast.test/trail-running-shoes', title: 'Trail Running Shoes | Run Fast Store', h1: 'Trail Running Shoes', headings: ['Grip and lugs'], wordCount: 300 },
    { id: 'p3', url: 'https://runfast.test/sizing-guide', title: 'Running shoe sizing guide', h1: 'Sizing guide', headings: ['How to measure your foot'], wordCount: 300 },
  ];
  const content: ValidationInput['content'] = {
    contentId: 'c'.repeat(24),
    projectId: 'a'.repeat(24),
    researchId: 'b'.repeat(24),
    briefId: 'd'.repeat(24),
    version: 1,
    versionId: 'e'.repeat(24),
    snapshotHash: 'hash',
    status: 'pending_review',
    contentType: 'blog_article',
    purpose: 'new_content',
    synthetic: false,
    title: 'Running Shoes for Flat Feet: A Buyer Guide',
    slug: 'running-shoes-for-flat-feet',
    seoTitle: 'Running Shoes for Flat Feet: How to Choose',
    metaDescription: 'Learn how to choose running shoes for flat feet, from stability and cushioning to fit, with clear steps and answers to common questions.',
    introduction: 'Running shoes for flat feet need support and the right fit. This guide explains what to look for, how to choose and which questions to ask before you buy.',
    sections: GOOD_SECTIONS,
    conclusion: 'Now you know how to choose. Contact us for a free fitting if you want help choosing running shoes for flat feet.',
    faqs: [
      { id: 'f1', question: 'Are running shoes for flat feet different?', answer: 'Yes. They usually add stability and arch support so the foot does not roll inward too far while running.', relatedKeyword: null, evidence: null, targetSection: null },
      { id: 'f2', question: 'How often should I replace running shoes?', answer: 'Most runners replace them after several hundred miles, or sooner when the cushioning feels flat or you notice new aches.', relatedKeyword: null, evidence: null, targetSection: null },
    ],
    extras: {},
    claimsToVerify: [],
    internalLinks: [],
    targeting: { primaryKeyword: 'running shoes for flat feet', secondaryKeywords: ['flat feet', 'arch support'], searchIntent: 'informational', targetAudience: 'Beginner runners', country: 'US', language: 'en' },
    ...over.content,
  };
  const brief: ValidationInput['brief'] =
    over.brief === null
      ? null
      : {
          briefId: content.briefId,
          status: 'approved',
          outlineStatus: 'approved',
          topic: 'Running shoes for flat feet',
          contentType: 'blog_article',
          primaryKeyword: 'running shoes for flat feet',
          secondaryKeywords: ['flat feet', 'arch support'],
          searchIntent: 'informational',
          targetAudience: 'Beginner runners',
          facts: [],
          competitorUrls: [],
          requiredSections: [{ heading: 'What are running shoes', level: 2 }, { heading: 'How to choose running shoes for flat feet', level: 2 }, { heading: 'Trail versus road options', level: 2 }],
          questionsToAnswer: ['Are running shoes for flat feet different?', 'How often should I replace running shoes?'],
          subtopics: ['cushioning and drop', 'arch support'],
          expectedInformation: [],
          ctas: ['Contact us for a free fitting'],
          schemaSuggestions: [],
          wordCountRange: { min: 300, max: 900 },
          internalLinks: [],
          outlineHeadings: [],
          ctaRecommendation: null,
          ...over.brief,
        };
  return {
    content,
    brief,
    voice: over.voice ?? null,
    research:
      over.research === 'none'
        ? null
        : over.research ?? { researchId: content.researchId, status: 'completed', keyword: { keyword: 'running shoes for flat feet', searchIntent: 'informational', intentConfidence: 0.8, metrics: { searchVolume: 1200, keywordDifficulty: 30, cpc: null, source: 'mock' } }, mappings: [] },
    site: { domain: 'runfast.test', rootUrl: 'https://runfast.test/', inventory, knownUrls: new Set(inventory.map((p) => p.url.toLowerCase().replace(/\/+$/, '') || '/')), ...over.site },
    sourcePage: over.sourcePage ?? null,
    siteText: over.siteText ?? '',
    options: { aiSemantic: false, linkCheck: false, checkExternalLinks: false, ...over.options },
    dataNotes: [],
  };
}

export async function validate(input: ValidationInput, rules: RuleSet = defaultRules()) {
  const { collector, doc } = await runDeterministic(input, rules);
  const fin = finalize(collector.checks, collector.issues, DEFAULT_CATEGORY_WEIGHTS);
  const issue = (ruleId: string) => fin.issues.filter((i) => i.ruleId === ruleId);
  const check = (ruleId: string) => collector.checks.find((c) => c.ruleId === ruleId);
  return { collector, doc, fin, issue, check, ids: fin.issues.map((i) => i.ruleId) };
}
