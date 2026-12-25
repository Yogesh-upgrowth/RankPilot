import * as cheerio from 'cheerio';
import type { ChangeRow } from '../../results/engine/entry';
import type { ChangeInput } from './editEngine';
import { CONTENT_TYPES, pathKey, type OverrideEntry } from './overrides';
import { addPageChange } from './pageChanges';

/**
 * Websites whose pages are files of their own: plain HTML, or Markdown for a site generator (Astro, Hugo, Jekyll,
 * Eleventy, Docusaurus, MkDocs ...). The page's own file is edited: title and description where they stand, added text and
 * links in marked pieces at the end of the content, so each piece can be found, replaced or taken out again. No AI.
 */

const PAGE = /\.(html?|mdx?|markdown)$/i;
const MARKDOWN = /\.(mdx?|markdown)$/i;
/** Folders without pages: build output, other people's code, the parts a generator puts pages together from. */
const NO_PAGES = /(^|\/)(node_modules|vendor|dist|build|_site|out|coverage|tests?|__tests__|fixtures|e2e|layouts|_layouts|_includes|includes|partials|snippets|templates|components|themes|archetypes|\.[^/]+)\//i;
/** Folders that hold a site's pages without being part of their address. */
const ROOTS = new Set('public static src www site docs content pages posts _posts _pages app web website html htdocs public_html'.split(' '));
const GENERATOR = /(^|\/)(_config\.ya?ml|hugo\.(toml|ya?ml|json)|config\.toml|astro\.config\.\w+|\.eleventy\.c?js|eleventy\.config\.\w+|docusaurus\.config\.\w+|mkdocs\.ya?ml|gatsby-config\.\w+|pelicanconf\.py|\.vitepress\/config\.\w+)$/;
const isNext = (paths: string[]): boolean => paths.some((p) => /^(next\.config\.\w+|(src\/)?(app|pages)\/.*\.(tsx|jsx))$/.test(p));

export const isDocument = (file: string | null | undefined): file is string => Boolean(file && PAGE.test(file));

function segments(url: string): string[] {
  let path = new URL(url, 'https://x.invalid').pathname;
  try {
    path = decodeURIComponent(path);
  } catch {
    /* an address that cannot be decoded is compared as it is */
  }
  const s = path.toLowerCase().replace(/\.html?$/, '').split('/').filter(Boolean);
  if (s[s.length - 1] === 'index') s.pop();
  return s;
}

/** The one file that is this page, or null when there is none, or more than one that could be it. */
export function locateDocument(paths: string[], pageUrl: string): string | null {
  const url = segments(pageUrl);
  const next = isNext(paths);
  // Markdown without a site generator is documentation for developers, not a page
  const generator = !next && paths.some((p) => GENERATOR.test(p));
  const hits = paths.filter((p) => {
    if (!PAGE.test(p) || NO_PAGES.test(p) || (MARKDOWN.test(p) && !generator) || (next && !p.startsWith('public/'))) return false;
    const parts = p.toLowerCase().replace(PAGE, '').split('/');
    const last = parts.pop()!;
    const index = last === 'index' || last === '_index';
    const dated = /^\d{4}-\d{2}-\d{2}-(.+)$/.exec(last)?.[1];
    if (dated && parts.includes('_posts')) return url[url.length - 1] === dated;
    if (!url.length && !index) return false;
    if (!index) parts.push(dated ?? last);
    const n = parts.length - url.length;
    return n >= 0 && url.every((s, i) => parts[n + i] === s) && parts.slice(0, n).every((x) => ROOTS.has(x));
  });
  const written = hits.filter((p) => MARKDOWN.test(p));
  const found = written.length ? written : hits; // next to its Markdown, an HTML file is the generator's output
  return found.length === 1 ? found[0]! : null;
}

/** The folder whose files the website serves as they are ("" = the top of the repository), or null when that is not clear. */
export function publicFolder(paths: string[]): string | null {
  const has = (re: RegExp) => paths.some((p) => re.test(p));
  if (isNext(paths) || has(/^(astro|vite|nuxt|vue|remix)\.config\.\w+$/)) return 'public/';
  if (has(/^(hugo\.\w+|docusaurus\.config\.\w+|gatsby-config\.\w+|svelte\.config\.\w+)$/) || (has(/^config\.toml$/) && has(/^content\//))) return 'static/';
  if (has(/^mkdocs\.ya?ml$/)) return 'docs/';
  if (has(/^_config\.ya?ml$/)) return '';
  const home = paths.filter((p) => /(^|\/)index\.html?$/i.test(p) && !NO_PAGES.test(p) && p.split('/').slice(0, -1).every((x) => ROOTS.has(x.toLowerCase()))).sort((a, b) => a.length - b.length)[0];
  return home && !has(/^(\.eleventy|eleventy\.config)\./) ? home.replace(/[^/]*$/, '') : null;
}

// ------------------------------------------------------------------------------------------- title and description

const squeeze = (s: string): string => s.replace(/\s+/g, ' ').trim();
const esc = (s: string): string => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** Filled in by the site's own code ({{ page.title }}, <%= title %>, {title}), so there are no words to change here. */
const TEMPLATE = /\{\{|\{%|<%|<\?|^\s*\{[^}]*\}\s*$/;
const FRONT = /^(\uFEFF?(---|\+\+\+)[ \t]*\r?\n)([\s\S]*?)(\r?\n\2[ \t]*(?=\r?\n|$))/;
const KEYS = {
  title: ['seo_title', 'seoTitle', 'meta_title', 'metaTitle', 'title'],
  description: ['seo_description', 'seoDescription', 'meta_description', 'metaDescription', 'description'],
};
type Meta = keyof typeof KEYS;

function field(front: string, toml: boolean, what: Meta): { key: string; at: number; length: number; value: string } | null {
  for (const key of KEYS[what]) {
    const m = new RegExp(`^${key}[ \\t]*${toml ? '=' : ':'}[ \\t]*(.*(?:\\r?\\n[ \\t]+\\S.*)*)`, 'm').exec(front);
    if (!m) continue;
    const raw = m[1]!.trim();
    let value = squeeze(raw.replace(/^[|>][+-]?\d*[ \t]*\r?\n/, ''));
    if (/^"/.test(raw)) {
      try {
        value = String(JSON.parse(squeeze(raw)));
      } catch {
        value = squeeze(raw).replace(/^"+|"+$/g, '');
      }
    } else if (/^'/.test(raw)) value = squeeze(raw).slice(1, -1).replace(/''/g, "'");
    return { key, at: m.index, length: m[0].length, value };
  }
  return null;
}

/** The page's title or description as its file has it. */
function metaIn(src: string, what: Meta): string | null {
  const f = FRONT.exec(src);
  if (f) return field(f[3]!, f[2] === '+++', what)?.value ?? null;
  const $ = cheerio.load(src);
  const v = squeeze(what === 'title' ? $('head > title').first().text() : ($('meta[name="description" i]').first().attr('content') ?? ''));
  return v || null;
}

type Edited = { content: string; after: string } | { problem: string };

function setMeta(file: string, src: string, what: Meta, before: string | null, after: string): Edited {
  const f = FRONT.exec(src);
  if (f) {
    const [, open, fence, front, close] = f as unknown as [string, string, string, string, string];
    const toml = fence === '+++';
    const now = field(front, toml, what);
    if (now && TEMPLATE.test(now.value)) return { problem: `The ${what} of this page is put together by the website's code.` };
    // the site adds its name around the title in the file: "About us" is shown as "About us | Acme"
    const shown = what === 'title' && now?.value && before ? before.indexOf(now.value) : -1;
    const [head, tail] = shown >= 0 ? [before!.slice(0, shown), before!.slice(shown + now!.value.length)] : ['', ''];
    const value = after.slice(head && after.startsWith(head) ? head.length : 0, tail && after.endsWith(tail) ? -tail.length : undefined).trim();
    if (!value) return { problem: 'The new title is only the site name.' };
    const line = `${now?.key ?? what}${toml ? ' = ' : ': '}${JSON.stringify(value)}`;
    const next = now ? `${front.slice(0, now.at)}${line}${front.slice(now.at + now.length)}` : `${front}${front ? '\n' : ''}${line}`;
    return { content: `${open}${next}${close}${src.slice(f[0].length)}`, after: `${head}${value}${tail}` };
  }
  if (MARKDOWN.test(file)) return { problem: `${file} has no block of settings at its top, where a ${what} is written.` };
  const end = src.search(/<\/head\s*>/i);
  if (end < 0) return { problem: `${file} has no <head>, so its ${what} comes from another file.` };
  const old = metaIn(src, what);
  if (old && TEMPLATE.test(old)) return { problem: `The ${what} of this page is put together by the website's code.` };
  const top = src.slice(0, end);
  const tag = what === 'title' ? /<title\b[^>]*>[\s\S]*?<\/title>/i : /<meta\b(?=[^>]*\bname\s*=\s*["']?description\b)[^>]*>/i;
  const fresh = what === 'title' ? `<title>${esc(after)}</title>` : `<meta name="description" content="${esc(after)}">`;
  let next = tag.test(top) ? top.replace(tag, () => fresh) : `${top.replace(/[ \t]*$/, '')}  ${fresh}\n`;
  // what social networks and chat apps show follows, where it was the same text
  if (old) next = next.replace(new RegExp(`<meta\\b(?=[^>]*\\b(?:og|twitter):${what}\\b)[^>]*>`, 'gi'), (m) => (squeeze(cheerio.load(m)('meta').attr('content') ?? '') === old ? m.replace(/\bcontent\s*=\s*("[^"]*"|'[^']*')/i, () => `content="${esc(after)}"`) : m));
  return { content: next + src.slice(end), after };
}

// ---------------------------------------------------------------------------------------------- added text and links

type Block = { kind: 'heading' | 'list' | 'table' | 'text'; lines: string[] };
/** Text as RankPilot writes it: a heading is a line in **bold** or starting with #, lists start with "-", tables use "|". */
function blocks(text: string): Block[] {
  const out: Block[] = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const last = out[out.length - 1];
    const add = (kind: Block['kind'], s: string) => (last?.kind === kind && (kind === 'list' || kind === 'table') ? last.lines.push(s) : out.push({ kind, lines: [s] }));
    const heading = /^#{1,6}\s+(.+)$/.exec(line)?.[1] ?? /^\*\*([^*]+)\*\*:?$/.exec(line)?.[1];
    if (heading) add('heading', heading.replace(/\*\*/g, ''));
    else if (/^[-•*]\s+/.test(line)) add('list', line.replace(/^[-•*]\s+/, ''));
    else if (/^\|.*\|$/.test(line)) add('table', line);
    else if (line) add('text', line);
  }
  return out;
}
const cells = (row: string): string[] => row.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
const isRule = (row: string): boolean => cells(row).every((c) => /^:?-+:?$/.test(c));
const inline = (s: string): string => esc(s).replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>').replace(/\[([^\]]+)\]\(((?:https:\/\/|\/(?!\/))[^\s()]*)\)/g, '<a href="$2">$1</a>');

function toHtml(text: string): string {
  const body = blocks(text).map(({ kind, lines }) => {
    if (kind === 'heading') return `<h2>${inline(lines[0]!)}</h2>`;
    if (kind === 'list') return `<ul>\n${lines.map((l) => `  <li>${inline(l)}</li>`).join('\n')}\n</ul>`;
    if (kind === 'text') return `<p>${inline(lines[0]!)}</p>`;
    const [head, ...rows] = lines.filter((r) => !isRule(r)).map(cells);
    return `<table>\n  <thead><tr>${head!.map((c) => `<th scope="col">${inline(c)}</th>`).join('')}</tr></thead>\n  <tbody>\n${rows.map((r) => `    <tr>${r.map((c) => `<td>${inline(c)}</td>`).join('')}</tr>`).join('\n')}\n  </tbody>\n</table>`;
  });
  return `<section>\n${body.join('\n')}\n</section>`;
}
function toMarkdown(text: string, mdx: boolean): string {
  const safe = (s: string) => (mdx ? s.replace(/[{}<]/g, (c) => `\\${c}`) : s);
  return blocks(text)
    .map(({ kind, lines }) => {
      if (kind === 'heading') return `## ${safe(lines[0]!)}`;
      if (kind === 'list') return lines.map((l) => `- ${safe(l)}`).join('\n');
      if (kind === 'text') return safe(lines[0]!);
      const rows = lines.some(isRule) ? lines : [lines[0]!, `|${cells(lines[0]!).map(() => '---').join('|')}|`, ...lines.slice(1)];
      return rows.map(safe).join('\n');
    })
    .join('\n\n');
}

const PIECE = /(?:<!--|\{\/\*) rankpilot ([\w-]+) (?:-->|\*\/\})\r?\n([\s\S]*?)\r?\n(?:<!--|\{\/\*) \/rankpilot (?:-->|\*\/\})/g;
const pieces = (src: string): Map<string, string> => new Map([...src.matchAll(PIECE)].map((m) => [m[1]!, m[2]!.trim()]));
const LINKS = 'links';
const linksIn = (piece: string | undefined): { href: string; text: string }[] => {
  if (!piece) return [];
  if (/<a /.test(piece)) return cheerio.load(piece)('a').toArray().map((a) => ({ href: a.attribs.href ?? '', text: cheerio.load(piece)(`a[href="${a.attribs.href}"]`).first().text() }));
  return [...piece.matchAll(/\[([^\]]+)\]\(([^)\s]+)\)/g)].map((m) => ({ href: m[2]!, text: m[1]! }));
};
const asHtml = (file: string): boolean => !MARKDOWN.test(file);
const render = (file: string, text: string): string => (asHtml(file) ? toHtml(text) : toMarkdown(text, /\.mdx$/i.test(file)));
function renderLinks(file: string, links: { href: string; text: string }[]): string {
  const list = links.map((l) => (asHtml(file) ? `    <li><a href="${esc(l.href)}">${esc(l.text)}</a></li>` : `- [${l.text}](${l.href})`)).join('\n');
  return asHtml(file) ? `<nav aria-label="Related pages">\n  <h2>Related pages</h2>\n  <ul>\n${list}\n  </ul>\n</nav>` : `## Related pages\n\n${list}`;
}

/** Puts a piece where the old one with this id was, or at the end of the page's content. Null when the file has no such place. */
function putPiece(file: string, src: string, id: string, body: string): string | null {
  const [open, close] = /\.mdx$/i.test(file) ? ['{/*', '*/}'] : ['<!--', '-->'];
  const text = `${open} rankpilot ${id} ${close}\n${asHtml(file) ? body : `\n${body}\n`}\n${open} /rankpilot ${close}`;
  const old = [...src.matchAll(PIECE)];
  const same = old.find((m) => m[1] === id);
  if (same) return src.slice(0, same.index) + text + src.slice(same.index + same[0].length);
  const links = old.find((m) => m[1] === LINKS); // the list of related pages stays last
  const inBody = /<\/body\s*>/i.test(src);
  const at = links ? links.index : !inBody ? src.trimEnd().length : ['</main', '</article', '<footer', '</body'].map((t) => src.toLowerCase().lastIndexOf(t)).find((x) => x >= 0)!;
  if (asHtml(file) && !inBody && !FRONT.test(src)) return null;
  const before = src.slice(0, at).replace(/[ \t]*$/, '');
  return `${before}${/\n$/.test(before) ? '' : '\n'}${asHtml(file) ? '' : '\n'}${text}\n${src.slice(at).replace(/^\s*$/, '')}`;
}

export interface DocumentResult {
  changeId: string;
  status: 'applied' | 'skipped';
  file: string;
  reason?: string;
  /** the title as visitors will see it, when the site adds its name to the one in the file */
  after?: string;
}

/** Makes the changes in the page's own file. A change that has no certain place keeps the reason. */
export function editDocument(file: string, src: string, changes: ChangeInput[], o: { scope: string; siteHost: string; pagePath: string }): { content: string; results: DocumentResult[] } {
  let out = src;
  // an empty root element: JavaScript draws the page, and text next to it would stand outside of it
  const drawn = /<div\b[^>]*\bid\s*=\s*["']?(root|app|__nuxt)["']?[^>]*>\s*<\/div>/i.test(src);
  const results = changes.map((c): DocumentResult => {
    const no = (reason: string): DocumentResult => ({ changeId: c.changeId, status: 'skipped', file, reason });
    const yes = (content: string, after?: string): DocumentResult => {
      out = content;
      return { changeId: c.changeId, status: 'applied', file, ...(after && after !== c.after ? { after } : {}) };
    };
    const text = c.after.trim();
    if (!text) return no('The new text is empty.');
    if (c.type === 'replace_title' || c.type === 'replace_meta_description') {
      if (/[\r\n]/.test(text) || text.length > 400) return no('A title or description must be one short line.');
      const r = setMeta(file, out, c.type === 'replace_title' ? 'title' : 'description', c.before?.trim() ?? null, text);
      return 'problem' in r ? no(r.problem) : yes(r.content, c.type === 'replace_title' ? r.after : undefined);
    }
    if (CONTENT_TYPES.has(c.type)) {
      if (drawn) return no('This page is drawn by JavaScript, so text in its file would stand outside the page.');
      const now = pieces(out);
      const entry: OverrideEntry = { content: [...now].filter(([id]) => id !== LINKS).map(([id, t]) => ({ id, text: t })), links: linksIn(now.get(LINKS)) };
      const problem = addPageChange(entry, { ...c, after: text }, o);
      if (problem) return no(problem);
      const next = c.type === 'insert_link' ? putPiece(file, out, LINKS, renderLinks(file, entry.links!)) : putPiece(file, out, `${o.scope}-${c.changeId}`, render(file, text));
      return next === null ? no(`${file} is only a part of the page, so there is no certain place for new text.`) : yes(next);
    }
    // a heading or sentence that is already there: exactly these words, once
    const was = c.before?.trim() ?? '';
    if (c.type === 'replace_h1' && was) {
      // the main heading is found by its place, because the same words often stand in the title too
      const h1 = asHtml(file) ? [...out.matchAll(/(<h1\b[^>]*>)([^<]*)(<\/h1>)/gi)] : [...out.matchAll(/^(#[ \t]+)(.+?)([ \t]*)$/gm)];
      const one = h1.length === 1 ? h1[0]! : null;
      if (one && [was, esc(was)].includes(squeeze(one[2]!))) return yes(`${out.slice(0, one.index)}${one[1]}${asHtml(file) ? esc(text) : text}${one[3]}${out.slice(one.index + one[0].length)}`);
    }
    const forms = [...new Set([[was, text], ...(asHtml(file) ? [[esc(was), esc(text)], [esc(was).replace(/&quot;/g, '"'), esc(text)]] : [])].map((x) => JSON.stringify(x)))].map((x) => JSON.parse(x) as [string, string]);
    const hit = was.length >= 3 ? forms.find(([a]) => out.split(a).length === 2) : undefined;
    return hit ? yes(out.replace(hit[0], () => (asHtml(file) ? esc(text) : hit[1]))) : no('The words to replace were not found exactly once in the page’s file.');
  });
  return { content: out, results };
}

/** What a pull request's changes are now, read from the page's file: a person may have edited the words or taken a part out. */
export function changesInDocument(file: string, src: string, changes: ChangeRow[], scope: string): ChangeRow[] {
  const now = pieces(src);
  const links = linksIn(now.get(LINKS)).map((l) => pathKey(l.href));
  return changes.flatMap((c) => {
    if (c.type === 'replace_title' || c.type === 'replace_meta_description') {
      const v = metaIn(src, c.type === 'replace_title' ? 'title' : 'description');
      if (!v || (c.before?.includes(v) && !c.after.includes(v))) return [];
      return [c.after.includes(v) ? c : { ...c, after: v }];
    }
    if (c.type === 'insert_link') return links.includes(pathKey(/\]\(([^)\s]+)\)/.exec(c.after)?.[1] ?? '/')) ? [c] : [];
    if (CONTENT_TYPES.has(c.type)) {
      const t = now.get(`${scope}-${c.changeId}`);
      if (t === undefined) return [];
      if (t === render(file, c.after.trim())) return [c];
      return [{ ...c, after: asHtml(file) ? cheerio.load(t.replace(/<\/(h2|p|li|tr)>/g, '$&\n')).root().text().split('\n').map(squeeze).filter(Boolean).join('\n') : t }];
    }
    return src.includes(c.after) || src.includes(esc(c.after)) ? [c] : [];
  });
}
