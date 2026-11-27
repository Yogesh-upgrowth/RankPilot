import type { BrandVoiceProfile, ContentFaq, ContentSection, ContentType, InternalLinkSuggestion } from '../../content-generation/types';
import type { PageRef } from '../../content-generation/services/context';

/** Everything the analyzers read. Built once from Modules 1-3 by services/inputs.ts; analyzers are pure functions of it. */
export interface ValidationInput {
  content: {
    contentId: string;
    projectId: string;
    researchId: string;
    briefId: string;
    version: number;
    versionId: string | null;
    snapshotHash: string;
    /** Module 3 lifecycle status of the live document at validation time (informational). */
    status: string;
    contentType: ContentType;
    purpose: 'new_content' | 'improve_existing';
    synthetic: boolean;
    title: string;
    slug: string;
    seoTitle: string;
    metaDescription: string;
    introduction: string;
    sections: ContentSection[];
    conclusion: string;
    faqs: ContentFaq[];
    extras: Record<string, unknown>;
    claimsToVerify: string[];
    internalLinks: InternalLinkSuggestion[];
    targeting: { primaryKeyword: string; secondaryKeywords: string[]; searchIntent: string; targetAudience: string | null; country: string; language: string };
  };
  brief: null | {
    briefId: string;
    status: string;
    outlineStatus: string;
    topic: string;
    contentType: string;
    primaryKeyword: string;
    secondaryKeywords: string[];
    searchIntent: string;
    targetAudience: string | null;
    facts: string[];
    competitorUrls: string[];
    requiredSections: { heading: string; level: number }[];
    questionsToAnswer: string[];
    subtopics: string[];
    expectedInformation: string[];
    ctas: string[];
    schemaSuggestions: string[];
    wordCountRange: { min: number; max: number } | null;
    internalLinks: { destinationUrl: string; anchorText: string }[];
    outlineHeadings: string[];
    ctaRecommendation: string | null;
  };
  voice: BrandVoiceProfile | null;
  research: null | {
    researchId: string;
    status: string;
    keyword: null | { keyword: string; searchIntent: string; intentConfidence: number; metrics: { searchVolume: number | null; keywordDifficulty: number | null; cpc: number | null; source: string | null } };
    /** Existing pages mapped to a primary keyword by Module 2. Empty when no page-mapping data exists. */
    mappings: { pageId: string; url: string; primaryKeyword: string | null; matchScore: number }[];
  };
  site: { domain: string; rootUrl: string | null; inventory: PageRef[]; knownUrls: Set<string> };
  sourcePage: null | { id: string; url: string; title: string | null; metaDescription: string | null; canonical: string | null; schemaTypes: string[]; auditScore: number | null; auditIssues: string[]; wordCount: number };
  /** Plain text of the project's crawled pages (capped), used only to find support for factual claims. */
  siteText: string;
  options: { aiSemantic: boolean; linkCheck: boolean; checkExternalLinks: boolean };
  dataNotes: string[];
}
