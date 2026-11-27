import { sectionsOf } from '../../seo-improvement-strategist/engine/content';
import { norm, pageText, type PageInput } from '../../seo-improvement-strategist/engine/util';
import type { PageChange } from '../types';

const tag = (c: PageChange) => `${c.id} · ${c.recommendationId}${c.origin === 'ai' ? ' · AI draft, review before use' : ''}`;
const quote = (s: string) => s.split('\n').map((l) => `> ${l}`).join('\n');

/**
 * The page with every change marked in place, as Markdown. It is a review aid built only from the stored page text and the
 * proposed changes: nothing is written back anywhere. When the page's sections cannot be located reliably, insertions are listed
 * after the text and say so rather than guessing a position.
 */
export function buildPreview(page: PageInput, changes: PageChange[]): string {
  const live = changes.filter((c) => c.status !== 'rejected');
  const r = page.report;
  const of = (type: PageChange['type']) => live.find((c) => c.type === type);
  const title = of('replace_title');
  const desc = of('replace_meta_description');
  const h1 = of('replace_h1');
  const lines: string[] = [];
  lines.push(`# Draft preview: ${page.url}`, '');
  lines.push(title ? `**Title:** ~~${title.before ?? '(none)'}~~ → ${title.after}  \n*(${tag(title)})*` : `**Title:** ${r.extracted.seo.title ?? '(none)'}`);
  lines.push('', desc ? `**Meta description:** ~~${desc.before ?? '(none)'}~~ → ${desc.after}  \n*(${tag(desc)})*` : `**Meta description:** ${r.extracted.seo.metaDescription ?? '(none)'}`);
  const firstH1 = r.extracted.headings.items.find((h) => h.level === 1)?.text;
  lines.push('', h1 ? `**Main heading (H1):** ~~${h1.before ?? '(none)'}~~ → ${h1.after}  \n*(${tag(h1)})*` : `**Main heading (H1):** ${firstH1 ?? '(none)'}`, '');

  const renames = live.filter((c) => c.type === 'rename_heading');
  const inserts = live.filter((c) => c.type === 'insert_section' || c.type === 'add_table' || c.type === 'add_visual_spec');
  const links = live.filter((c) => c.type === 'insert_link');
  const text = pageText(r);
  const sections = sectionsOf(r);
  const underH1 = inserts.filter((c) => c.target === '<h1>' && c.type !== 'add_visual_spec');
  const placedAfter = (heading: string | null) => inserts.filter((c) => c.target && c.target !== '<h1>' && heading && norm(c.target) === norm(heading) && c.type !== 'add_visual_spec');
  const visual = inserts.filter((c) => c.type === 'add_visual_spec');
  const rewrites = live.filter((c) => c.type === 'rewrite_text');
  const showText = (s: string) => rewrites.reduce((acc, c) => (c.before && acc.includes(c.before) ? acc.replace(c.before, () => `~~${c.before}~~ → ${c.after} **[${tag(c)}]**`) : acc), links.reduce((acc, c) => (c.before && acc.includes(c.before) ? acc.replace(c.before, `${c.after} **[${tag(c)}]**`) : acc), s)).trim();
  const block = (c: PageChange) => [quote(`**NEW (${tag(c)})**${c.placeholders.length ? ` · needs from you: ${c.placeholders.join('; ')}` : ''}`), quote(c.after), ''];

  for (const c of underH1) lines.push(...block(c));
  const rest = inserts.filter((x) => !underH1.includes(x));

  if (sections.length >= 2) {
    const intro = text.slice(0, sections[0]!.start).trim();
    if (intro) lines.push(showText(intro), '');
    const used = new Set<string>();
    for (const s of sections) {
      const rn = renames.find((c) => c.before && norm(c.before) === norm(s.heading));
      lines.push(`${'#'.repeat(Math.min(6, s.level + 1))} ${rn ? `~~${s.heading}~~ → ${rn.after} *(${tag(rn)})*` : s.heading}`, '');
      const body = showText(text.slice(s.start + s.heading.length, s.end));
      if (body) lines.push(body, '');
      for (const c of placedAfter(s.heading)) { lines.push(...block(c)); used.add(c.id); }
    }
    for (const c of rest.filter((x) => x.type !== 'add_visual_spec' && !used.has(x.id))) lines.push(...block(c));
  } else {
    lines.push(showText(text), '');
    for (const c of rest.filter((x) => x.type !== 'add_visual_spec')) lines.push(...block(c), `*(Placement: ${c.placement ?? 'not known'}; the page's sections could not be located exactly in the stored text.)*`, '');
    for (const c of renames) lines.push(quote(`Rename heading ~~${c.before ?? ''}~~ → ${c.after} (${tag(c)})`), '');
  }
  for (const c of visual) lines.push(...block(c));
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}
