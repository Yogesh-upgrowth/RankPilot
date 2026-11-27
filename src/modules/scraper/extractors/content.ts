import { load, type CheerioAPI } from 'cheerio';
import { JSDOM, VirtualConsole } from 'jsdom';
import { Readability } from '@mozilla/readability';
import type { ContentBlockStats, ContentData, ListData, TableData } from '../types';
import { countWords, normalizeWhitespace } from '../utils/url';

const NOISE = 'script, style, noscript, template, iframe, svg, canvas, link, meta';
const MAX_PARAGRAPHS_STORED = 300;
const MAX_LIST_ITEMS_STORED = 50;

/** Block statistics for an arbitrary Cheerio selection. Purely tag-based (p, ul/ol, table). */
function blockStats($: CheerioAPI, root: ReturnType<CheerioAPI>): ContentBlockStats {
  const paragraphs: string[] = [];
  root.find('p').each((_, el) => {
    const t = normalizeWhitespace($(el).text());
    if (t) paragraphs.push(t);
  });

  const lists: ListData[] = [];
  root.find('ul, ol').each((_, el) => {
    // top-level lists only; nested lists are represented through their parent items' text
    if ($(el).parents('ul, ol').length) return;
    const items = $(el)
      .children('li')
      .map((__, li) => normalizeWhitespace($(li).text()))
      .get()
      .filter(Boolean);
    if (items.length) {
      lists.push({ type: (el as any).tagName === 'ol' ? 'ol' : 'ul', items: items.slice(0, MAX_LIST_ITEMS_STORED) });
    }
  });

  const tables: TableData[] = [];
  root.find('table').each((_, el) => {
    const $t = $(el);
    const rows = $t.find('tr');
    const columns = Math.max(0, ...rows.map((__, tr) => $(tr).children('td, th').length).get());
    tables.push({
      rows: rows.length,
      columns,
      hasHeader: $t.find('th').length > 0 || $t.find('thead').length > 0,
      caption: normalizeWhitespace($t.find('caption').first().text()) || null,
    });
  });

  const text = normalizeWhitespace(root.text());
  return {
    wordCount: countWords(text),
    textLength: text.length,
    paragraphs: paragraphs.slice(0, MAX_PARAGRAPHS_STORED),
    paragraphCount: paragraphs.length,
    lists,
    tables,
  };
}

function runReadability(html: string, url: string) {
  const vc = new VirtualConsole(); // silence jsdom CSS/parse noise
  try {
    const dom = new JSDOM(html, { url, virtualConsole: vc });
    const article = new Readability(dom.window.document, { charThreshold: 100, keepClasses: false }).parse();
    dom.window.close();
    return article;
  } catch {
    return null;
  }
}

/** Semantic fallback: <main>/<article>/role=main, then body without landmark chrome. No site-specific selectors. */
function semanticRoot($: CheerioAPI): { root: ReturnType<CheerioAPI>; method: 'semantic' | 'body' } | null {
  for (const sel of ['main', '[role="main"]', 'article']) {
    const el = $(sel).first();
    if (el.length && normalizeWhitespace(el.text())) return { root: el, method: 'semantic' };
  }
  const body = $('body').first();
  if (!body.length) return null;
  const clone = load(body.html() ?? '', null, false);
  clone('nav, header, footer, aside, [role="navigation"], [role="banner"], [role="contentinfo"]').remove();
  return { root: clone.root(), method: 'body' };
}

function sectionsOf($: CheerioAPI, root: ReturnType<CheerioAPI>) {
  const sections: { heading: string; level: number; wordCount: number }[] = [];
  let current: { heading: string; level: number; wordCount: number } | null = null;
  const walk = (node: any) => {
    if (node.type === 'text') {
      const w = countWords(node.data ?? '');
      if (current) current.wordCount += w;
      return;
    }
    if (node.type !== 'tag' && node.type !== 'root') return; // 'root' = Cheerio document wrapper
    if (/^h[1-6]$/.test(node.name ?? '')) {
      current = { heading: normalizeWhitespace($(node).text()), level: Number(node.name[1]), wordCount: 0 };
      sections.push(current);
      return;
    }
    (node.children ?? []).forEach(walk);
  };
  root.each((_, n) => walk(n));
  return sections;
}

export function extractContent(html: string, $: CheerioAPI, finalUrl: string): ContentData {
  // Work on a noise-free copy so scripts/styles never count as content
  const clean = load($.html(), { scriptingEnabled: false } as any);
  clean(NOISE).remove();

  const pageRoot = clean('body').length ? clean('body') : clean.root();
  const page = blockStats(clean, pageRoot);

  let article: ContentData['article'] = {
    method: 'none',
    title: null,
    byline: null,
    excerpt: null,
    text: '',
    wordCount: 0,
    textLength: 0,
    paragraphs: [],
    paragraphCount: 0,
    lists: [],
    tables: [],
  };
  let sectionSource: { $: CheerioAPI; root: ReturnType<CheerioAPI> } | null = null;

  const parsed = runReadability(html, finalUrl);
  const readabilityText = parsed?.textContent ? normalizeWhitespace(parsed.textContent) : '';
  // Readability targets articles; on homepages/listings it can keep a single card. If a semantic landmark holds far
  // more text, the landmark is the better description of the page's main content.
  const landmark = semanticRoot(clean);
  const landmarkWords = landmark && landmark.method === 'semantic' ? countWords(normalizeWhitespace(landmark.root.text())) : 0;
  const readabilityUnderExtracted = landmarkWords > 0 && countWords(readabilityText) < landmarkWords * 0.4;

  if (parsed && countWords(readabilityText) >= 25 && !readabilityUnderExtracted) {
    const a$ = load(parsed.content ?? '', null, false);
    const stats = blockStats(a$, a$.root());
    article = {
      ...stats,
      method: 'readability',
      title: parsed.title ? normalizeWhitespace(parsed.title) : null,
      byline: parsed.byline ?? null,
      excerpt: parsed.excerpt ? normalizeWhitespace(parsed.excerpt) : null,
      text: readabilityText,
      // Use the Readability text for counts: it is what a reader would see
      wordCount: countWords(readabilityText),
      textLength: readabilityText.length,
    };
    sectionSource = { $: a$, root: a$.root() };
  } else {
    const sem = semanticRoot(clean);
    if (sem) {
      const stats = blockStats(clean, sem.root);
      const text = normalizeWhitespace(sem.root.text());
      article = {
        ...stats,
        method: text ? sem.method : 'none',
        title: parsed?.title ? normalizeWhitespace(parsed.title) : null,
        byline: null,
        excerpt: null,
        text,
      };
      sectionSource = { $: clean, root: sem.root };
    }
  }

  const sections = sectionSource ? sectionsOf(sectionSource.$, sectionSource.root) : [];
  return {
    article,
    page,
    structure: {
      headingCount: sections.length,
      sections: sections.slice(0, 100),
      wordsPerHeading: sections.length ? Math.round(article.wordCount / sections.length) : null,
    },
  };
}
