import type { ContentType, TemplateFamily } from '../types';

export interface ContentTemplate {
  type: ContentType;
  family: TemplateFamily;
  label: string;
  wordRange: { min: number; max: number };
  minSections: number;
  /** Section `role` labels the document must contain (matched on role or heading). */
  requiredRoles: string[];
  /** Needs user-supplied facts (specs, customer details) because they cannot be known or invented. */
  requiresFacts: boolean;
  requiresConclusion: boolean;
  structureGuidance: string;
  extrasGuidance: string;
}

const article = (type: ContentType, label: string, min: number, max: number, guidance: string, requiresFacts = false): ContentTemplate => ({
  type,
  family: 'article',
  label,
  wordRange: { min, max },
  minSections: 3,
  requiredRoles: [],
  requiresFacts,
  requiresConclusion: true,
  structureGuidance: guidance,
  extrasGuidance: 'extras: {} (leave empty).',
});

export const TEMPLATES: Record<ContentType, ContentTemplate> = {
  blog_article: article('blog_article', 'Blog article', 900, 1800, 'H1 title, an introduction that states the reader problem, H2 sections (H3 only where they help), examples, lists/tables where useful, an FAQ if the brief has questions, a conclusion and a call to action.'),
  guide: article('guide', 'Informational guide', 1500, 2800, 'A thorough guide: introduction, a logical progression of H2 sections with H3 detail, practical examples, common mistakes, FAQ, conclusion.'),
  comparison_article: article('comparison_article', 'Comparison article', 1200, 2200, 'State the comparison criteria up front, compare options fairly against those criteria (a table is useful), say who each option suits, finish with a recommendation tied to reader needs. Do not invent specifications or prices; only compare facts supplied in the brief or facts.'),
  how_to_guide: article('how_to_guide', 'How-to guide', 800, 1800, 'Start with what the reader will achieve and what they need, then numbered steps, each with the why, then troubleshooting/tips and a conclusion.'),
  case_study: article('case_study', 'Case study', 700, 1400, 'Challenge, approach, results, lessons. Use ONLY the supplied facts for every detail and number; never invent customers, quotes or results.', true),
  landing_page: {
    type: 'landing_page',
    family: 'landing',
    label: 'Landing page',
    wordRange: { min: 400, max: 900 },
    minSections: 3,
    requiredRoles: ['benefits', 'cta'],
    requiresFacts: false,
    requiresConclusion: false,
    structureGuidance: 'title = the hero headline. introduction = the value proposition. Sections carry a `role` of: benefits, features, how_it_works, social_proof, faq, cta. Include at least one `benefits` and one `cta` section.',
    extrasGuidance: 'extras: {"subheadline": string, "ctaText": string, "socialProofPlaceholders": string[] (instructions for the owner such as "Add a real customer quote here"; NEVER invented testimonials, logos, certifications or statistics)}.',
  },
  service_page: {
    type: 'service_page',
    family: 'landing',
    label: 'Service page',
    wordRange: { min: 500, max: 1100 },
    minSections: 3,
    requiredRoles: ['benefits', 'cta'],
    requiresFacts: false,
    requiresConclusion: false,
    structureGuidance: 'Explain what the service is, who it is for, the process, outcomes the business can honestly claim from the supplied facts, FAQs and a call to action. Section roles: benefits, features, process, social_proof, faq, cta.',
    extrasGuidance: 'extras: {"subheadline": string, "ctaText": string, "socialProofPlaceholders": string[] (owner instructions only; never invented proof)}.',
  },
  product_page: {
    type: 'product_page',
    family: 'product',
    label: 'Product page',
    wordRange: { min: 300, max: 900 },
    minSections: 2,
    requiredRoles: ['features', 'benefits'],
    requiresFacts: true,
    requiresConclusion: false,
    structureGuidance: 'title = product title. introduction = long description lead. Sections carry a `role` of: features, benefits, usage, care, faq. Every factual statement must come from the supplied product facts.',
    extrasGuidance: 'extras: {"shortDescription": string, "specifications": [{"name": string, "value": string}] (ONLY values stated in the supplied product facts, copied faithfully), "usage": string|null}. Never invent specifications, prices, guarantees, materials or certifications.',
  },
  category_page: {
    type: 'category_page',
    family: 'category',
    label: 'Category page',
    wordRange: { min: 300, max: 900 },
    minSections: 2,
    requiredRoles: ['buying_guidance'],
    requiresFacts: false,
    requiresConclusion: false,
    structureGuidance: 'introduction = the category introduction. Sections carry a `role` of: buying_guidance, subcategories, faq. Help shoppers choose; do not invent products, prices or specifications.',
    extrasGuidance: 'extras: {"categoryDescription": string, "subcategories": string[] (ONLY subcategory names present in the supplied facts or crawled site data; empty if none)}.',
  },
  faq_page: {
    type: 'faq_page',
    family: 'faq',
    label: 'FAQ page',
    wordRange: { min: 400, max: 1400 },
    minSections: 1,
    requiredRoles: [],
    requiresFacts: false,
    requiresConclusion: false,
    structureGuidance: 'A short introduction, then grouped H2 topics each with a short intro, with the questions in `faqs` (clear, direct answers). Do not create questions just to include keywords.',
    extrasGuidance: 'extras: {} (leave empty).',
  },
};

export const getTemplate = (t: ContentType): ContentTemplate => TEMPLATES[t];
