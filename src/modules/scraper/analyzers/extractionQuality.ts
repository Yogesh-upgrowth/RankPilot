import type { ExtractedPage, ExtractionStatus } from '../types';

export interface QualityAssessment {
  status: ExtractionStatus;
  reasons: string[];
  /** Whether a rendering/alternative provider is likely to help */
  needsFallback: boolean;
}

export interface QualityOptions {
  minWords: number;
}

const JS_REQUIRED = /(enable|turn on)\s+javascript|javascript\s+(is\s+)?(required|disabled|must)|requires?\s+javascript|please\s+enable\s+js/i;

/**
 * Configurable extraction-quality heuristics deciding whether the HTML we got is usable.
 * Triggers (all generic, no site-specific selectors):
 *  - empty_body: no visible text at all
 *  - js_dependent: <noscript> asks for JS, or text is thin while the page ships scripts
 *  - low_text: fewer than minWords of main content
 * 4xx/5xx responses are real server answers, not extraction failures; only 403/429 (bot blocking) can use a fallback.
 */
export function assessExtraction(page: ExtractedPage, html: string, opts: QualityOptions): QualityAssessment {
  const reasons: string[] = [];
  const code = page.statusCode;

  if (code >= 400) {
    return { status: 'failed', reasons: [`http_${code}`], needsFallback: code === 403 || code === 429 };
  }

  const words = page.content.article.wordCount;
  const pageWords = page.content.page.wordCount;
  const scriptCount = (html.match(/<script\b/gi) ?? []).length;
  const noscriptAsksJs = (html.match(/<noscript[^>]*>[\s\S]*?<\/noscript>/gi) ?? []).some((n) => JS_REQUIRED.test(n));
  const lowText = words < opts.minWords;

  if (pageWords === 0) reasons.push('empty_body');
  // A <noscript> notice is normal even on fully rendered pages; it only matters when real content is missing.
  if (lowText && (noscriptAsksJs || scriptCount >= 2)) reasons.push('js_dependent');
  if (lowText) reasons.push('low_text');
  if (lowText && !page.seo.title && !page.headings.items.length) reasons.push('missing_expected_content');

  if (reasons.length === 0) return { status: 'good', reasons, needsFallback: false };

  const needsFallback = reasons.includes('empty_body') || reasons.includes('js_dependent');
  return { status: pageWords === 0 ? 'failed' : 'thin', reasons: [...new Set(reasons)], needsFallback };
}
