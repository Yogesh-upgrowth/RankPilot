import type { Category, RuleDefinition, Severity } from '../types';

const r = (ruleId: string, category: Category, severity: Severity, name: string, description: string, whyItMatters: string, configuration: RuleDefinition['configuration'] = {}, ai = false): RuleDefinition => ({ ruleId, name, category, severity, description, whyItMatters, configuration, ...(ai ? { ai: true } : {}) });

/**
 * Built-in validation rules. Thresholds are recommendations that can be tuned per rule (PATCH /validation/rules/:ruleId);
 * none of them is presented as a Google ranking rule.
 */
export const RULES: RuleDefinition[] = [
  // ------------------------------------------------------------ technical on-page
  r('tech.h1_single', 'technical_onpage', 'high', 'Single H1', 'The document needs exactly one H1 (the title) and no extra H1 headings inside the body.', 'A single clear H1 tells readers and crawlers what the page is about; several competing H1s blur that.'),
  r('tech.heading_hierarchy', 'technical_onpage', 'high', 'Heading hierarchy', 'Sections start at H2, use only H2/H3 and never skip a level.', 'A logical outline makes the page scannable and easier for search engines and assistive technology to interpret.'),
  r('tech.heading_duplicates', 'technical_onpage', 'medium', 'Duplicate headings', 'Headings should be distinct from each other.', 'Repeated headings make sections hard to tell apart and suggest repetitive content.'),
  r('tech.empty_sections', 'technical_onpage', 'medium', 'Empty or thin sections', 'Every heading needs meaningful content beneath it.', 'Empty or one-line sections add structure without value and read as unfinished.', { minWords: 25 }),
  r('tech.slug_quality', 'technical_onpage', 'low', 'URL slug quality', 'Slug is lowercase, hyphenated, short and descriptive.', 'Readable slugs help users and give a light relevance signal.', { maxLength: 75, maxWords: 9 }),
  r('tech.formatting', 'technical_onpage', 'low', 'Formatting problems', 'No raw script/iframe HTML, unclosed code fences or oversized paragraphs.', 'Broken or unsafe formatting harms readability and can break page rendering.', { maxParagraphWords: 180 }),
  r('tech.image_alt', 'technical_onpage', 'medium', 'Image alt text', 'Every image in the content needs descriptive alt text.', 'Alt text is required for accessibility and helps search engines understand images.'),
  r('tech.canonical', 'technical_onpage', 'medium', 'Canonical URL', 'When improving an existing page, its canonical URL should point at itself.', 'A wrong canonical can make search engines ignore the page you are improving.'),

  // ------------------------------------------------------------ metadata and structured data
  r('meta.title_present', 'metadata_structured', 'high', 'SEO title present', 'The page needs a title tag.', 'The title tag is the main headline shown in search results.'),
  r('meta.title_length', 'metadata_structured', 'medium', 'SEO title length', 'Title length is within the recommended range.', 'Very long titles are truncated in results; very short ones waste space.', { min: 30, max: 60 }),
  r('meta.description_present', 'metadata_structured', 'medium', 'Meta description present', 'The page needs a meta description.', 'Without one, search engines pick an arbitrary snippet.'),
  r('meta.description_length', 'metadata_structured', 'low', 'Meta description length', 'Description length is within the recommended range.', 'Long descriptions are truncated; very short ones do not describe the page.', { min: 70, max: 160 }),
  r('meta.title_unique', 'metadata_structured', 'medium', 'Title uniqueness', 'The title should not duplicate an existing crawled page title.', 'Duplicate titles across a site compete with each other and confuse users.'),
  r('meta.structured_data', 'metadata_structured', 'low', 'Structured data', 'Where relevant, structured data is present, well-formed and matches the content.', 'Valid structured data can make a page eligible for rich results; malformed data is ignored or flagged.'),

  // ------------------------------------------------------------ keywords
  r('kw.primary_placement', 'keyword_optimization', 'high', 'Primary keyword placement', 'The primary keyword (or a natural variant) appears in the H1, SEO title, introduction, a heading, the meta description and the slug.', 'Key locations tell search engines and readers what the page targets. Natural wording counts; exact match is not required.', { variantCoverage: 1 }),
  r('kw.secondary_coverage', 'keyword_optimization', 'medium', 'Secondary keyword coverage', 'Secondary keywords are covered somewhere in the content.', 'Related terms show topical breadth and match more searches.', { minCoverage: 0.5 }),
  r('kw.stuffing', 'keyword_optimization', 'high', 'Keyword stuffing', 'The primary keyword is not repeated unnaturally. This is a stuffing detector, not a density target.', 'Over-repetition reads as spam to people and may be treated as spam by search engines.', { maxPerHundredWords: 3.5, maxHeadingShare: 0.6, minWordsForDensity: 150 }),
  r('kw.relevance', 'keyword_optimization', 'medium', 'Keyword relevance to body', 'The body text actually discusses the primary keyword.', 'Targeting a keyword the body never discusses signals a mismatch between page and query.', { minTermCoverage: 0.6 }),
  r('kw.cannibalization', 'keyword_optimization', 'medium', 'Keyword cannibalization', 'No other crawled page is already mapped to the same primary keyword (needs Module 2 page-mapping data).', 'Two pages targeting the same query compete with each other.', { minMatchScore: 0.5 }),
  r('kw.research_presence', 'keyword_optimization', 'low', 'Keyword present in research', 'The primary keyword exists in the Module 2 research data.', 'Targeting a keyword with no research behind it means intent and demand are unknown.'),

  // ------------------------------------------------------------ search intent
  r('intent.alignment', 'search_intent', 'high', 'Intent alignment', 'The content format, structure and CTA match the expected search intent from Module 2.', 'Pages that do not satisfy the searcher intent rarely perform, whatever their other qualities.', { minMatchScore: 60 }),
  r('intent.cta', 'search_intent', 'medium', 'CTA fits intent', 'Commercial and transactional intent needs a clear next step; informational content should not be a hard sell.', 'The call to action should match what the reader is ready to do.'),
  r('intent.format', 'search_intent', 'medium', 'Content type fits intent', 'The content type suits the expected intent.', 'A product page for an informational query (or the reverse) usually mismatches the results searchers expect.'),

  // ------------------------------------------------------------ content quality
  r('cq.length_depth', 'content_quality', 'medium', 'Depth and thin content', 'Sections carry enough substance. Length alone is never a goal.', 'Thin sections rarely answer the question fully.', { minAvgSectionWords: 60, maxThinSectionShare: 0.4 }),
  r('cq.readability', 'content_quality', 'low', 'Readability', 'Sentences and vocabulary are readable for a general audience (English only).', 'Hard-to-read text loses readers.', { minFleschEase: 35, maxAvgSentenceWords: 28 }),
  r('cq.repetition', 'content_quality', 'medium', 'Repetition', 'No duplicated sentences or heavily repeated phrases.', 'Repetition pads content without helping the reader.', { maxRepeatedPhrase: 3 }),
  r('cq.filler', 'content_quality', 'low', 'Filler phrases', 'Few generic filler phrases.', 'Filler dilutes the content and signals low effort.', { maxFillerPhrases: 2 }),
  r('cq.basic_language', 'content_quality', 'low', 'Basic language errors', 'Detects repeated words, doubled punctuation and similar slips. This is NOT a spell-checker.', 'Visible typos erode trust.'),
  r('cq.brand_voice', 'content_quality', 'medium', 'Brand voice rules', 'Words to avoid are absent and the point of view matches the brand voice profile.', 'Off-brand language needs an editor attention before publishing.'),
  r('cq.placeholder', 'content_quality', 'critical', 'Placeholder text', 'No lorem ipsum, TODO or unfilled [insert ...] markers.', 'Placeholder text must never be published.'),
  r('cq.synthetic', 'content_quality', 'critical', 'Synthetic content', 'Content produced by the mock provider is placeholder text. Disable or downgrade this rule in development if you validate mock output on purpose.', 'Synthetic development text is not suitable for publication, so it blocks readiness.'),
  r('cq.embedded_instructions', 'content_quality', 'critical', 'Embedded instructions', 'The content must not contain text that looks like instructions aimed at an AI system.', 'Instruction-like text inside content can be a prompt-injection attempt carried over from scraped or user-supplied material.'),
  r('cq.faq_quality', 'content_quality', 'low', 'FAQ quality', 'FAQ questions are distinct and answers are substantive.', 'Thin or duplicated FAQs add little value.', { minAnswerWords: 8 }),

  // ------------------------------------------------------------ brief compliance
  r('brief.approval_state', 'brief_compliance', 'medium', 'Brief and outline approved', 'The brief (and outline) the content was written against were approved by a human.', 'Compliance against an unapproved brief proves little.'),
  r('brief.targeting_match', 'brief_compliance', 'high', 'Targeting matches the brief', 'Keywords, search intent and content type match the approved brief.', 'Drift from the brief means the content may not serve the planned topic.'),
  r('brief.required_sections', 'brief_compliance', 'high', 'Required sections', 'Every section the brief requires is present.', 'Required sections encode the topics the brief decided the page must cover.', { fullMatch: 0.7, partialMatch: 0.4 }),
  r('brief.outline_order', 'brief_compliance', 'low', 'Outline order', 'Sections follow the approved outline order.', 'The outline sequences the argument; large reorderings may break the flow.'),
  r('brief.subtopics', 'brief_compliance', 'medium', 'Subtopic coverage', 'The brief subtopics are covered.', 'Missing subtopics leave gaps that competitors fill.', { fullMatch: 0.7, partialMatch: 0.4 }),
  r('brief.questions', 'brief_compliance', 'medium', 'Question coverage', 'The questions the brief wants answered are answered.', 'Unanswered user questions are a common reason pages fail to satisfy intent.', { fullMatch: 0.7, partialMatch: 0.4 }),
  r('brief.ctas', 'brief_compliance', 'low', 'CTA requirements', 'The CTA the brief asks for is present.', 'A missing CTA leaves the reader without a next step.'),
  r('brief.internal_links', 'brief_compliance', 'low', 'Internal link recommendations', 'The brief internal link recommendations are used.', 'Planned links connect the page to the rest of the site.'),
  r('brief.word_count', 'brief_compliance', 'low', 'Word count range', 'Length is inside the brief range. Informational only: more words are not better.', 'Large deviations usually mean sections are missing or padded.', { tolerance: 0.15 }),

  // ------------------------------------------------------------ links
  r('links.internal_exist', 'links', 'high', 'Internal links exist', 'Internal link destinations exist in the Module 1 crawl.', 'A link to a page that is not in the crawl may be broken.'),
  r('links.live_check', 'links', 'medium', 'Live link check', 'Optional: destinations respond with a successful status. Only evaluated when checking was requested.', 'Broken links hurt users and crawling.', { maxLinks: 25, timeoutMs: 8000 }),
  r('links.anchor_quality', 'links', 'low', 'Anchor text quality', 'Anchor text is descriptive, not "click here".', 'Descriptive anchors help users and tell search engines about the destination.', { maxAnchorWords: 10 }),
  r('links.duplicates', 'links', 'low', 'Duplicate links', 'The same destination is not linked repeatedly without reason.', 'Repeated identical links add noise.', { maxPerDestination: 2 }),
  r('links.relevance', 'links', 'low', 'Link relevance', 'The destination relates to the anchor and surrounding text.', 'Irrelevant internal links confuse readers.', { minOverlap: 0.1 }),
  r('links.external_sources', 'links', 'low', 'External references supported', 'External links are backed by supplied source material.', 'Unsupported outbound references cannot be trusted or checked.'),
  r('links.presence', 'links', 'low', 'Internal links present', 'Long content links to other relevant pages when candidates exist.', 'Internal links spread authority and help navigation.', { minWordsForLinks: 600 }),

  // ------------------------------------------------------------ factual grounding
  r('facts.statistics', 'factual_grounding', 'high', 'Unsupported statistics', 'Statistics and research findings are supported by supplied material.', 'Invented numbers destroy credibility.'),
  r('facts.testimonials', 'factual_grounding', 'critical', 'Unsupported testimonials and case studies', 'Quotes, testimonials and case studies need supplied sources.', 'Fabricated testimonials or case studies are deceptive and may be unlawful.'),
  r('facts.certifications', 'factual_grounding', 'critical', 'Unsupported certifications and awards', 'Certifications and awards need supplied sources.', 'Claiming credentials you cannot show is misleading.'),
  r('facts.prices_specs', 'factual_grounding', 'high', 'Unsupported prices and specifications', 'Prices and product specifications come from supplied facts.', 'Wrong prices or specs mislead customers.'),
  r('facts.performance', 'factual_grounding', 'medium', 'Unsupported performance claims', 'Superlatives and guarantees are supported.', 'Unproven claims invite complaints and advertising-standards problems.'),
  r('facts.ymyl', 'factual_grounding', 'high', 'Medical, legal and financial claims', 'Health, legal and financial statements always need expert human review.', 'Mistakes in these areas can cause real harm.'),
  r('facts.contradictory', 'factual_grounding', 'critical', 'Contradicts supplied facts', 'Numbers in the content must not contradict supplied facts.', 'A contradiction with the owner own facts is a factual error.'),
  r('facts.claims_to_verify', 'factual_grounding', 'medium', 'Claims flagged by the generator', 'Claims Module 3 flagged for verification have been resolved.', 'The writer itself marked these as unverified.'),

  // ------------------------------------------------------------ optional AI semantic checks
  r('ai.intent', 'search_intent', 'low', 'AI: intent alignment', 'A language model rates how well the content serves the expected intent.', 'Semantic judgement that rules cannot make; supplements the deterministic check.', {}, true),
  r('ai.completeness', 'content_quality', 'low', 'AI: topic completeness', 'A language model rates topic completeness.', 'Supplements the structural coverage checks.', {}, true),
  r('ai.usefulness', 'content_quality', 'low', 'AI: usefulness', 'A language model rates how useful the content is.', 'Helpfulness is the core quality signal and rules cannot measure it.', {}, true),
  r('ai.relevance', 'content_quality', 'low', 'AI: semantic relevance', 'A language model rates relevance to the target topic.', 'Catches off-topic content that still contains the keyword.', {}, true),
  r('ai.readability', 'content_quality', 'low', 'AI: readability and audience', 'A language model rates readability and audience suitability.', 'Supplements the formula-based readability check.', {}, true),
  r('ai.brand_voice', 'content_quality', 'low', 'AI: brand voice', 'A language model rates brand voice consistency.', 'Tone is hard to measure by rule.', {}, true),
  r('ai.brief_compliance', 'brief_compliance', 'low', 'AI: brief compliance', 'A language model rates compliance with the brief.', 'Supplements the keyword-overlap matching of the deterministic check.', {}, true),
  r('ai.factual', 'factual_grounding', 'low', 'AI: factual consistency', 'A language model flags possible factual inconsistencies for human review. It does not verify facts.', 'A second pair of eyes; never a guarantee of accuracy.', {}, true),
  r('ai.findings', 'content_quality', 'medium', 'AI: findings', 'Individual findings reported by the language model (capped at high severity, always human-reviewed).', 'Opinions from a model that need an editor judgement.', {}, true),
];

export const RULE_BY_ID = new Map(RULES.map((x) => [x.ruleId, x]));
