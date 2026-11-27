import { load, type CheerioAPI } from 'cheerio';
import type { AppliedChange } from '../types';

/** The part of a Module 3 change this module needs. It reads stored drafts; it does not import Module 3's engine. */
export interface ChangeInput {
  id: string;
  recommendationId: string;
  type: string;
  target: string | null;
  before: string | null;
  after: string;
}

const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const HEADING = 'h1,h2,h3,h4,h5,h6';
const safeHref = (h: string) => (/^(https?:\/\/|\/|#|mailto:)/i.test(h.trim()) ? h.trim() : null);

function inline(s: string): string {
  return esc(s)
    .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (m, t: string, h: string) => {
      const href = safeHref(h.replace(/&amp;/g, '&'));
      return href ? `<a href="${esc(href)}">${t}</a>` : t;
    })
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^*])\*([^*\n]+)\*(?!\*)/g, '$1<em>$2</em>');
}

/** A small Markdown subset (headings, paragraphs, lists, tables, bold, italic, links) to HTML. Everything else is escaped text. */
export function markdownToHtml(md: string): string {
  const lines = md.replace(/\r/g, '').split('\n');
  const out: string[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i]!;
    if (!line.trim()) { i++; continue; }
    const h = /^(#{1,6})\s+(.*)$/.exec(line);
    if (h) { out.push(`<h${h[1]!.length}>${inline(h[2]!.trim())}</h${h[1]!.length}>`); i++; continue; }
    if (/^\s*\|.*\|\s*$/.test(line)) {
      const rows: string[][] = [];
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i]!)) {
        const cells = lines[i]!.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
        if (!cells.every((c) => /^:?-{2,}:?$/.test(c))) rows.push(cells);
        i++;
      }
      if (rows.length) {
        const [head, ...body] = rows;
        out.push(`<table><thead><tr>${head!.map((c) => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${body.map((r) => `<tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`);
      }
      continue;
    }
    const li = /^\s*([-*]|\d+\.)\s+/.exec(line);
    if (li) {
      const ordered = /\d/.test(li[1]!);
      const items: string[] = [];
      while (i < lines.length && /^\s*([-*]|\d+\.)\s+/.test(lines[i]!)) { items.push(lines[i]!.replace(/^\s*([-*]|\d+\.)\s+/, '')); i++; }
      out.push(`<${ordered ? 'ol' : 'ul'}>${items.map((t) => `<li>${inline(t)}</li>`).join('')}</${ordered ? 'ol' : 'ul'}>`);
      continue;
    }
    const para: string[] = [];
    while (i < lines.length && lines[i]!.trim() && !/^(#{1,6})\s+/.test(lines[i]!) && !/^\s*\|.*\|\s*$/.test(lines[i]!) && !/^\s*([-*]|\d+\.)\s+/.test(lines[i]!)) { para.push(lines[i]!.trim()); i++; }
    out.push(`<p>${inline(para.join(' '))}</p>`);
  }
  return out.join('\n');
}

const level = (el: { tagName?: string; name?: string }) => Number(/^h([1-6])$/i.exec(el.tagName ?? el.name ?? '')?.[1] ?? 0);

/** The heading element whose text equals `text` (case and spacing ignored), or null. */
function findHeading($: CheerioAPI, text: string | null) {
  if (!text) return null;
  const want = norm(text);
  let found: ReturnType<CheerioAPI> | null = null;
  $(HEADING).each((_i, el) => {
    if (!found && norm($(el).text()) === want) found = $(el);
  });
  return found as ReturnType<CheerioAPI> | null;
}

/** Last element of the section that starts at `heading`: everything up to the next heading of the same or a higher level. */
function sectionEnd($: CheerioAPI, heading: ReturnType<CheerioAPI>) {
  const lvl = level(heading.get(0) as never);
  let last = heading;
  let cur = heading.next();
  while (cur.length) {
    const el = cur.get(0) as never;
    const inner = cur.is(HEADING) ? level(el) : (cur.find(HEADING).first().get(0) ? level(cur.find(HEADING).first().get(0) as never) : 0);
    if (inner && inner <= lvl) break;
    last = cur;
    cur = cur.next();
  }
  return last;
}

const mainContainer = ($: CheerioAPI) => {
  for (const sel of ['main', 'article', '[role=main]', 'body']) { const m = $(sel).first(); if (m.length) return m; }
  return $.root();
};

function applyOne($: CheerioAPI, c: ChangeInput): { applied: boolean; reason: string | null; placement: 'exact' | 'approximate' | null } {
  const ok = (placement: 'exact' | 'approximate' | null = 'exact') => ({ applied: true, reason: null, placement });
  const no = (reason: string) => ({ applied: false, reason, placement: null });
  switch (c.type) {
    case 'replace_title': {
      let t = $('head title').first();
      if (!t.length) { $('head').first().append('<title></title>'); t = $('head title').first(); }
      if (!t.length) return no('The page has no <head> to put a title in.');
      t.text(c.after);
      return ok(null);
    }
    case 'replace_meta_description': {
      let m = $('meta[name="description" i]').first();
      if (!m.length) { $('head').first().append('<meta name="description" content="">'); m = $('meta[name="description"]').first(); }
      if (!m.length) return no('The page has no <head> to put a description in.');
      m.attr('content', c.after);
      return ok(null);
    }
    case 'replace_h1': {
      const h = $('h1').first();
      if (h.length) { h.text(c.after); return ok(null); }
      mainContainer($).prepend(`<h1>${esc(c.after)}</h1>`);
      return ok('approximate');
    }
    case 'rename_heading': {
      const h = findHeading($, c.before);
      if (!h) return no(`The heading "${(c.before ?? '').slice(0, 60)}" was not found on the page as it is now (the page may have changed since it was audited).`);
      h.text(c.after);
      return ok(null);
    }
    case 'insert_section':
    case 'add_table': {
      const html = markdownToHtml(c.after);
      if (!html.trim()) return no('The drafted text was empty.');
      if (c.target === '<h1>') {
        const h = $('h1').first();
        if (h.length) { h.after(html); return ok('exact'); }
        mainContainer($).append(html);
        return ok('approximate');
      }
      const anchor = findHeading($, c.target);
      if (anchor) { sectionEnd($, anchor).after(html); return ok('exact'); }
      mainContainer($).append(html);
      return ok('approximate');
    }
    case 'insert_link': {
      const m = /\[([^\]]+)\]\(([^)\s]+)\)/.exec(c.after);
      const href = m ? safeHref(m[2]!) : null;
      if (!m || !href || !c.before) return no('The drafted link could not be read.');
      const anchorText = m[1]!;
      const sentence = norm(c.before);
      let done = false;
      const walk = (el: any) => {
        if (done) return;
        for (const n of el.children ?? []) {
          if (done) return;
          if (n.type === 'text') {
            const parent = $(n).parent();
            if (parent.closest('a,script,style,head,title').length) continue;
            const txt: string = n.data;
            const at = txt.toLowerCase().indexOf(anchorText.toLowerCase());
            if (at < 0) continue;
            const block = parent.closest('p,li,td,div,section,article,span');
            if (!norm(block.text()).includes(sentence)) continue;
            $(n).replaceWith(`${esc(txt.slice(0, at))}<a href="${esc(href)}">${esc(txt.slice(at, at + anchorText.length))}</a>${esc(txt.slice(at + anchorText.length))}`);
            done = true;
          } else if (n.type === 'tag') walk(n);
        }
      };
      walk($('body').get(0) ?? $.root().get(0));
      return done ? ok('exact') : no('The sentence to link from was not found on the page as it is now.');
    }
    case 'rewrite_text': {
      if (!c.before || !c.after) return no('The rewrite has no original passage to replace.');
      // The passage must sit inside ONE text node; a passage split by links or bold text cannot be replaced without losing them.
      const flexible = new RegExp(c.before.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+'));
      let done = false;
      const walk = (el: any) => {
        if (done) return;
        for (const n of el.children ?? []) {
          if (done) return;
          if (n.type === 'text') {
            if ($(n).parent().closest('script,style,head,title,a').length) continue;
            const txt: string = n.data;
            if (!flexible.test(txt)) continue;
            n.data = txt.replace(flexible, () => c.after.trim());
            done = true;
          } else if (n.type === 'tag') walk(n);
        }
      };
      walk($('body').get(0) ?? $.root().get(0));
      return done ? ok('exact') : no('The passage was not found as one piece of text on the page (it may be split by links or formatting, or the page changed). Replace it by hand.');
    }
    case 'add_visual_spec':
      return no('This is a specification for a person to build (an image, chart or diagram). It cannot be applied to the page by a program.');
    case 'developer_task':
      return no('This is a task for a developer on the site itself. It cannot be applied to the page text.');
    default:
      return no(`Unknown change type "${c.type}".`);
  }
}

/** Applies changes to a copy of the page HTML. Returns the new HTML and what happened to each change. */
export function applyChanges(html: string, changes: ChangeInput[]): { html: string; applied: AppliedChange[] } {
  const $ = load(html);
  const applied = changes.map((c) => {
    let r: ReturnType<typeof applyOne>;
    try { r = applyOne($, c); } catch { r = { applied: false, reason: 'The change could not be applied to this page.', placement: null }; }
    return { changeId: c.id, recommendationId: c.recommendationId, type: c.type, ...r };
  });
  return { html: $.html(), applied };
}

/** The page HTML parsed and written back with no change, so before and after go through the same normalisation. */
export const normalizeHtml = (html: string) => load(html).html();
