import type { BenchmarkPage, PageProfile } from '../types';

export type PageTypeInfo = BenchmarkPage['pageType'];

const FROM_CONTENT_TYPE: Record<string, PageTypeInfo['type']> = {
  category_page: 'category',
  blog_article: 'article',
  news_article: 'article',
  guide: 'article',
  review: 'article',
  product_page: 'product',
  homepage: 'home',
  landing_page: 'other',
  service_page: 'other',
  other: 'other',
};

/** What kind of page ours is: the type the user chose, else signals on the page (stated as an inference). */
export function inferPageType(contentType: string | null | undefined, own: PageProfile | null, url: string): PageTypeInfo {
  if (contentType && FROM_CONTENT_TYPE[contentType]) return { type: FROM_CONTENT_TYPE[contentType]!, inferred: false, basis: `Page type chosen: ${contentType.replace(/_/g, ' ')}.` };
  let path = '/';
  try {
    path = new URL(url).pathname.toLowerCase();
  } catch {
    /* keep "/" */
  }
  if (path === '/' || path === '') return { type: 'home', inferred: true, basis: 'Inferred: the URL is the site root.' };
  const types = new Set(own?.schemaTypes ?? []);
  if (types.has('ItemList') || types.has('CollectionPage') || (own?.itemCount ?? 0) >= 5) return { type: 'category', inferred: true, basis: 'Inferred: the page declares a list of items (ItemList/CollectionPage).' };
  if ((own?.repeatedHeadings ?? 0) >= 6) return { type: 'category', inferred: true, basis: `Inferred: ${own!.repeatedHeadings} near-identical headings, as on a listing page.` };
  if (types.has('Article') || types.has('BlogPosting') || types.has('NewsArticle')) return { type: 'article', inferred: true, basis: 'Inferred: the page declares Article markup.' };
  if (types.has('Product')) return { type: 'product', inferred: true, basis: 'Inferred: the page declares Product markup.' };
  if (/\/(blog|news|articles?|guides?|insights?|posts?)\//.test(`${path}/`)) return { type: 'article', inferred: true, basis: 'Inferred from the URL path.' };
  return { type: 'other', inferred: true, basis: 'Could not tell the page type; choose one on the form for sharper comparisons.' };
}
