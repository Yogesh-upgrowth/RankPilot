import { jaccard, normWords } from '../../content-generation/utils/text';
import type { ValidationInput } from '../types/context';
import { clip, type Collector } from '../utils/collector';

const FAQ_RELEVANT = new Set(['faq_page']);

function parseSchema(raw: unknown): { items: Record<string, any>[]; error: string | null } {
  try {
    const v = typeof raw === 'string' ? JSON.parse(raw) : raw;
    const arr = Array.isArray(v) ? v : (v as any)?.['@graph'] ? (v as any)['@graph'] : [v];
    return { items: arr.filter((x: unknown) => x && typeof x === 'object') as Record<string, any>[], error: null };
  } catch (err) {
    return { items: [], error: (err as Error).message };
  }
}

export function analyzeMetadata(input: ValidationInput, col: Collector) {
  const c = input.content;
  const title = c.seoTitle.trim();
  const desc = c.metaDescription.trim();

  // ---- title
  if (!title) col.fail('meta.title_present', 'No SEO title.', [{ title: 'Missing SEO title', description: 'The page has no title tag text.', severity: 'high', location: { field: 'seoTitle' }, recommendation: 'Write a unique title tag that leads with the topic and includes the primary keyword naturally.', evidence: { seoTitle: '', primaryKeyword: c.targeting.primaryKeyword } }]);
  else col.pass('meta.title_present', 'SEO title present.');

  if (!title) col.skip('meta.title_length', 'No SEO title to measure.');
  else {
    const min = col.cfg<number>('meta.title_length', 'min');
    const max = col.cfg<number>('meta.title_length', 'max');
    const n = title.length;
    if (n < min) col.record('meta.title_length', 0.5, `Title is short (${n}).`, [{ title: 'SEO title is short', description: `The title is ${n} characters; about ${min}-${max} usually fits a results page well.`, severity: 'low', location: { field: 'seoTitle' }, recommendation: 'Consider a more descriptive title that uses the available space.', evidence: { length: n, recommendedMin: min, seoTitle: clip(title) } }]);
    else if (n > max) col.record('meta.title_length', 0.5, `Title is long (${n}).`, [{ title: 'SEO title may be truncated', description: `The title is ${n} characters; search engines often truncate titles beyond about ${max}.`, severity: 'medium', location: { field: 'seoTitle' }, recommendation: 'Shorten the title and put the most important words first.', evidence: { length: n, recommendedMax: max, seoTitle: clip(title) } }]);
    else col.pass('meta.title_length', `Title length ${n} is within ${min}-${max}.`);
  }

  // ---- meta description
  if (!desc) col.fail('meta.description_present', 'No meta description.', [{ title: 'Missing meta description', description: 'The page has no meta description.', severity: 'medium', location: { field: 'metaDescription' }, recommendation: 'Write a unique description that summarises the page and gives a reason to click.', evidence: { metaDescription: '' } }]);
  else col.pass('meta.description_present', 'Meta description present.');

  if (!desc) col.skip('meta.description_length', 'No meta description to measure.');
  else {
    const min = col.cfg<number>('meta.description_length', 'min');
    const max = col.cfg<number>('meta.description_length', 'max');
    const n = desc.length;
    if (n < min) col.record('meta.description_length', 0.5, `Description is short (${n}).`, [{ title: 'Meta description is short', description: `The description is ${n} characters; about ${min}-${max} is typical.`, severity: 'low', location: { field: 'metaDescription' }, recommendation: 'Expand it to summarise the page and include the main topic.', evidence: { length: n, recommendedMin: min } }]);
    else if (n > max) col.record('meta.description_length', 0.5, `Description is long (${n}).`, [{ title: 'Meta description may be truncated', description: `The description is ${n} characters; search results often cut it near ${max}.`, severity: 'low', location: { field: 'metaDescription' }, recommendation: 'Tighten it and keep the key message early.', evidence: { length: n, recommendedMax: max } }]);
    else col.pass('meta.description_length', `Description length ${n} is within ${min}-${max}.`);
  }

  // ---- title uniqueness against the crawled site
  const others = input.site.inventory.filter((p) => p.title && p.id !== input.sourcePage?.id);
  if (!title) col.skip('meta.title_unique', 'No SEO title to compare.');
  else if (others.length === 0) col.skip('meta.title_unique', 'No crawled pages to compare against (Module 1 data unavailable).');
  else {
    const t = normWords(title);
    const dup = others.filter((p) => {
      const o = normWords(p.title as string);
      return o.join(' ') === t.join(' ') || jaccard(t, o) >= 0.85;
    });
    if (dup.length) col.fail('meta.title_unique', 'Title duplicates an existing page.', [{ title: 'SEO title duplicates an existing page title', description: `${dup.length} crawled page(s) already use the same or a near-identical title.`, severity: 'medium', location: { field: 'seoTitle' }, recommendation: 'Differentiate the title or reconsider whether this page overlaps an existing one.', evidence: { seoTitle: title, existingPages: dup.slice(0, 5).map((p) => ({ url: p.url, title: p.title })) }, requiresHumanReview: true }]);
    else col.pass('meta.title_unique', `Unique among ${others.length} crawled titles.`);
  }

  // ---- structured data
  const sdKeys = ['schema', 'jsonLd', 'jsonld', 'structuredData'];
  const key = sdKeys.find((k) => c.extras[k] !== undefined && c.extras[k] !== null && c.extras[k] !== '');
  const suggested = input.brief?.schemaSuggestions ?? [];
  const relevant = FAQ_RELEVANT.has(c.contentType) || c.faqs.length >= 2 || c.contentType === 'product_page' || suggested.length > 0;
  if (key) {
    const { items, error } = parseSchema(c.extras[key]);
    if (error || items.length === 0) col.fail('meta.structured_data', 'Structured data is malformed.', [{ title: 'Malformed structured data', description: `The structured data in extras.${key} could not be parsed as JSON-LD (${error ?? 'empty'}).`, severity: 'medium', location: { field: 'extras' }, recommendation: 'Provide valid JSON-LD with @context and @type, and validate it with a structured-data testing tool before publishing.', evidence: { key } }]);
    else {
      const problems: string[] = [];
      for (const it of items) {
        if (!it['@type']) problems.push('an item is missing @type');
        if (!it['@context'] && !(c.extras[key] as any)?.['@context'] && !Array.isArray(c.extras[key])) problems.push('missing @context');
        if (String(it['@type']).toLowerCase() === 'faqpage') {
          const me = Array.isArray(it.mainEntity) ? it.mainEntity : [];
          if (me.length === 0) problems.push('FAQPage has no mainEntity');
          else {
            const questions = me.map((q: any) => String(q?.name ?? ''));
            const stray = questions.filter((q: string) => !c.faqs.some((f) => normWords(f.question).join(' ') === normWords(q).join(' ')));
            if (stray.length) problems.push(`${stray.length} FAQ schema question(s) do not appear in the visible FAQs`);
          }
        }
      }
      if (problems.length) col.record('meta.structured_data', 0.5, 'Structured data needs fixes.', [{ title: 'Structured data problems', description: problems.join('; ') + '.', severity: 'low', location: { field: 'extras' }, recommendation: 'Fix the markup; schema must describe content that is visible on the page.', evidence: { problems, types: items.map((i) => i['@type']) } }]);
      else col.pass('meta.structured_data', `Valid structured data (${items.map((i) => i['@type']).join(', ')}).`);
    }
  } else if (relevant) {
    col.record('meta.structured_data', 0.5, 'Structured data would be relevant but is absent.', [{ title: 'No structured data provided', description: suggested.length ? `The brief suggests ${suggested.slice(0, 3).join(', ')} schema, but the content carries none.` : 'FAQ or product content can use structured data, but none is attached.', severity: 'low', location: { field: 'extras' }, recommendation: 'Attach matching JSON-LD at publishing time and validate it; only mark up content that is visible on the page.', evidence: { suggestedByBrief: suggested.slice(0, 5), faqCount: c.faqs.length, contentType: c.contentType } }]);
  } else col.skip('meta.structured_data', 'Structured data is not relevant for this content.');
}
