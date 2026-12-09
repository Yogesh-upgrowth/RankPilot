import { extractPage } from '../src/modules/scraper/extractors';
import { factsFromExtracted, profileOf } from '../src/modules/competitor-benchmark/engine/profile';
import type { CompetitorEntry, PageProfile } from '../src/modules/competitor-benchmark/types';

export function htmlPage(o: { title?: string; h1?: string; headings?: [2 | 3, string][]; body?: string; jsonLd?: unknown[]; images?: string[]; tables?: number; siteName?: string }): string {
  const heads = (o.headings ?? []).map(([l, t]) => `<h${l}>${t}</h${l}><p>${o.body ?? 'Some useful text about this part of the page for buyers.'}</p>`).join('\n');
  const ld = (o.jsonLd ?? []).map((j) => `<script type="application/ld+json">${JSON.stringify(j)}</script>`).join('\n');
  const imgs = (o.images ?? []).map((s) => `<img src="${s}" width="400" height="300" alt="photo">`).join('');
  const tables = Array.from({ length: o.tables ?? 0 }, () => '<table><tr><th>A</th><th>B</th></tr><tr><td>1</td><td>2</td></tr><tr><td>3</td><td>4</td></tr></table>').join('');
  return `<!doctype html><html><head><title>${o.title ?? 'Page'}</title>${o.siteName ? `<meta property="og:site_name" content="${o.siteName}">` : ''}${ld}</head>
  <body><main><article><h1>${o.h1 ?? 'Heading'}</h1><p>${o.body ?? 'Intro text for the page that describes the subject in a sentence or two.'}</p>${heads}${imgs}${tables}</article></main></body></html>`;
}

export function profileFromHtml(html: string, url = 'https://example.com/page'): { profile: PageProfile; text: string } {
  const page = extractPage({ html, requestedUrl: url, finalUrl: url, statusCode: 200, contentType: 'text/html', xRobotsTag: null, redirectChain: [] });
  return { profile: profileOf(factsFromExtracted(page)), text: page.content.article.text };
}

export function blankProfile(over: Partial<PageProfile> = {}): PageProfile {
  return {
    title: null,
    metaDescription: null,
    h1: null,
    outline: [],
    wordCount: 600,
    images: 3,
    tables: 0,
    lists: 0,
    faq: { present: false, via: [], questions: [] },
    schemaTypes: [],
    itemCount: null,
    repeatedHeadings: 0,
    ...over,
  };
}

/** A competitor that was read, with the given outline (H2s) and profile overrides. */
export function competitor(position: number | null, domain: string, h2s: string[], over: Partial<PageProfile> = {}, extra: Partial<CompetitorEntry> = {}): CompetitorEntry {
  const url = `https://${domain}/page-${position ?? 'user'}`;
  return {
    url,
    finalUrl: url,
    domain,
    source: position === null ? 'user' : 'serp',
    alsoAddedByUser: position === null,
    position,
    serpTitle: over.title ?? null,
    serpSnippet: null,
    format: null,
    fetch: { status: 'ok', detail: null, provider: 'fetch', httpStatus: 200, fetchedAt: '2026-12-01T00:00:00.000Z', cached: false },
    profile: blankProfile({ outline: h2s.map((text) => ({ level: 2 as const, text })), ...over }),
    ...extra,
  };
}

/** A competitor that could not be read (blocked); compared on its Google title and snippet only. */
export function blocked(position: number, domain: string, serpTitle: string): CompetitorEntry {
  const url = `https://${domain}/page-${position}`;
  return {
    url,
    finalUrl: null,
    domain,
    source: 'serp',
    alsoAddedByUser: false,
    position,
    serpTitle,
    serpSnippet: 'snippet',
    format: null,
    fetch: { status: 'blocked', detail: 'HTTP 403', provider: 'fetch', httpStatus: 403, fetchedAt: null, cached: false },
    profile: null,
  };
}
