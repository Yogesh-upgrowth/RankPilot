import { load } from 'cheerio';
import { SCHEMA_VERSION, type ExtractedPage, type RedirectHop } from '../types';
import { sha256 } from '../utils/url';
import { extractContent } from './content';
import { extractHeadings } from './headings';
import { extractImages } from './images';
import { extractLinks } from './links';
import { extractSeo, resolveBase } from './seo';
import { extractStructuredData } from './structuredData';

export interface ExtractionInput {
  html: string;
  requestedUrl: string;
  finalUrl: string;
  statusCode: number;
  contentType: string | null;
  xRobotsTag: string | null;
  redirectChain: RedirectHop[];
}

/**
 * Generic extraction: relies only on standard HTML elements, meta conventions and structured data.
 * Missing elements yield null / empty values, never exceptions.
 */
export function extractPage(input: ExtractionInput): ExtractedPage {
  const $ = load(input.html);
  const base = resolveBase($, input.finalUrl);

  const seo = extractSeo($, input.finalUrl, input.xRobotsTag);
  const headings = extractHeadings($);
  const content = extractContent(input.html, $, input.finalUrl);
  const images = extractImages($, base);
  const links = extractLinks($, base, input.finalUrl);
  const structuredData = extractStructuredData($);

  const signature = JSON.stringify([
    seo.title,
    seo.metaDescription,
    seo.canonical,
    seo.robots.raw,
    headings.items.map((h) => [h.level, h.text]),
    content.article.text,
    images.map((i) => [i.src, i.alt]),
    links.items.map((l) => [l.href, l.anchorText]),
  ]);

  return {
    schemaVersion: SCHEMA_VERSION,
    requestedUrl: input.requestedUrl,
    finalUrl: input.finalUrl,
    statusCode: input.statusCode,
    fetchedAt: new Date().toISOString(),
    seo,
    headings,
    content,
    images,
    links,
    structuredData,
    technical: {
      statusCode: input.statusCode,
      redirectChain: input.redirectChain,
      contentType: input.contentType,
      htmlBytes: Buffer.byteLength(input.html),
    },
    contentHash: sha256(signature),
    textHash: sha256((content.article.text || '').toLowerCase()),
    coverage: {
      title: !!seo.title,
      description: !!seo.metaDescription,
      headings: headings.items.length > 0,
      images: images.length > 0,
      links: links.items.length > 0,
      mainContent: content.article.method !== 'none' && content.article.wordCount > 0,
      structuredData: structuredData.jsonLd.length > 0 || Object.keys(structuredData.openGraph).length > 0,
    },
  };
}
