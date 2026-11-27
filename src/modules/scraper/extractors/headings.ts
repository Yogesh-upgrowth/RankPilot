import type { CheerioAPI } from 'cheerio';
import type { HeadingItem, HeadingsData } from '../types';
import { normalizeWhitespace } from '../utils/url';

export function extractHeadings($: CheerioAPI): HeadingsData {
  const items: HeadingItem[] = [];
  $('h1, h2, h3, h4, h5, h6').each((i, el) => {
    const tag = (el as any).tagName ?? (el as any).name;
    const level = Number(String(tag).slice(1)) as HeadingItem['level'];
    // img alt counts as heading text when the heading only contains an image (logo headings)
    const $el = $(el);
    const text = normalizeWhitespace($el.text() || $el.find('img[alt]').first().attr('alt') || '');
    items.push({ level, text, order: i });
  });

  const counts = { h1: 0, h2: 0, h3: 0, h4: 0, h5: 0, h6: 0 } as HeadingsData['counts'];
  for (const h of items) counts[`h${h.level}` as keyof HeadingsData['counts']]++;

  const seen = new Map<string, number>();
  for (const h of items) {
    if (!h.text) continue;
    const k = h.text.toLowerCase();
    seen.set(k, (seen.get(k) ?? 0) + 1);
  }
  const duplicates = [...seen.entries()].filter(([, n]) => n > 1).map(([k]) => k);

  const skippedLevels: HeadingsData['skippedLevels'] = [];
  for (let i = 1; i < items.length; i++) {
    if (items[i].level > items[i - 1].level + 1) {
      skippedLevels.push({ from: items[i - 1].level, to: items[i].level, order: items[i].order });
    }
  }

  return {
    items,
    counts,
    emptyCount: items.filter((h) => !h.text).length,
    duplicates,
    skippedLevels,
    startsWithH1: items.length > 0 && items[0].level === 1,
  };
}
