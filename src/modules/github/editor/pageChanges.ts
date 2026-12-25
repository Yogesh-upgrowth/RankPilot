import path from 'node:path';
import type { ChangeInput } from './editEngine';
import { addChange, addImport, pathKey, type AddChangeOptions, type OverrideEntry } from './overrides';
import { SITE_HELPER_JSX, SITE_HELPER_MARK, SITE_HELPER_TSX } from './siteHelper';

/**
 * How RankPilot's title, description and text changes are stored in a website (format 4).
 *
 *   lib/rankpilot/apply.tsx                         the helper (same bytes in every pull request)
 *   lib/rankpilot/pages/_readme.json                same bytes in every pull request; keeps the folder from being empty
 *   lib/rankpilot/pages/homes.sector-57.json        one file per changed page
 *   app/homes/[slug]/page.tsx                       two lines at the end: the route passes through the helper
 *
 * Earlier formats kept every page in one overrides.json and edited a route differently for a title than for a section, so
 * two open pull requests nearly always conflicted (22 of the first 24 could not be merged one after another). Here the
 * shared files never differ between two pull requests, and the route edit depends only on the route file, so pull
 * requests that change different pages always merge, in any order.
 */

/** A folder in the repository; its trailing slash is what tells it apart from the single data file of older formats. */
export const isPagesFolder = (p: string | null | undefined): p is string => Boolean(p && p.endsWith('/'));

/** More added sections than this on one page is filler, whatever each one says. */
export const MAX_SECTIONS_PER_PAGE = 3;
export const MAX_LINKS_PER_PAGE = 8;

export const README_FILE = '_readme.json';
export const README_SOURCE = `${JSON.stringify(
  {
    about: 'Reviewed changes to titles, descriptions and text, prepared by RankPilot and shown by ../apply. One file per page.',
    undo: "Delete a page's file, or the part of it you do not want.",
  },
  null,
  2,
)}\n`;

/**
 * The file name (without .json) of a page. The helper on the website computes the same name from the address being shown,
 * so this must stay exactly as it is there.
 */
export function pageFileKey(url: string): string {
  const key = pathKey(url);
  if (key === '/') return '_home';
  const name = key.slice(1).replace(/[^a-z0-9-]/g, (c) => (c === '/' ? '.' : `_${c.charCodeAt(0).toString(16)}`));
  if (name.length <= 160) return name;
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  return `${name.slice(0, 140)}_h${(h >>> 0).toString(16)}`;
}

export interface SiteLayout {
  /** "src/" or "" */
  prefix: string;
  /** lib/rankpilot (with the prefix) */
  dir: string;
  /** the folder of page files, with a trailing slash */
  pagesDir: string;
  helperPath: string;
  /** the helper without its extension, for imports */
  helperImport: string;
  helperSource: string;
}

/** Where RankPilot's files go in this repository, and whether the site needs the TypeScript or the JavaScript helper. */
export function siteLayout(paths: string[]): SiteLayout {
  const prefix = paths.some((p) => p.startsWith('src/app/') || p.startsWith('src/pages/')) ? 'src/' : '';
  const dir = `${prefix}lib/rankpilot`;
  const typescript = paths.includes('tsconfig.json') || paths.some((p) => /^(src\/)?(app|pages)\/.*\.tsx?$/.test(p));
  return {
    prefix,
    dir,
    pagesDir: `${dir}/pages/`,
    helperPath: `${dir}/apply.${typescript ? 'tsx' : 'jsx'}`,
    helperImport: `${dir}/apply`,
    helperSource: typescript ? SITE_HELPER_TSX : SITE_HELPER_JSX,
  };
}

export const pageFilePath = (layout: Pick<SiteLayout, 'pagesDir'>, url: string): string => `${layout.pagesDir}${pageFileKey(url)}.json`;
/** Links added together with a new page have a file of their own, so that pull request never changes a file another one changes. */
export const linksFilePath = (layout: Pick<SiteLayout, 'pagesDir'>, url: string): string => `${layout.pagesDir}${pageFileKey(url)}_links.json`;

/** Whether the site's Next.js config turns Cache Components on (it changes what a page may read, see wrapRoute). */
export async function usesCacheComponents(paths: string[], read: (p: string) => Promise<string>): Promise<boolean> {
  const file = paths.find((p) => /^next\.config\.(?:ts|mts|js|mjs|cjs)$/.test(p));
  return file ? /\b(?:cacheComponents|dynamicIO)\s*:\s*true\b/.test(await read(file).catch(() => '')) : false;
}

const MODULE_ENDS = ['.ts', '.tsx', '.js', '.jsx', '.json', '/index.ts', '/index.tsx', '/index.js', '/index.jsx'];

/**
 * How a route file imports the helper: through the site's "@/" alias when the file already uses it and its folder can be
 * told from the repository's files, else by a relative path, which always works.
 */
export function helperImportFor(file: string, src: string, layout: Pick<SiteLayout, 'helperImport' | 'prefix'>, paths: string[]): string {
  const known = new Set(paths);
  const specs = [...src.matchAll(/from\s+["']@\/([^"']+)["']/g)].map((m) => m[1]!);
  for (const root of layout.prefix ? [layout.prefix, ''] : ['']) {
    if (specs.some((s) => ['', ...MODULE_ENDS].some((end) => known.has(`${root}${s}${end}`)))) return `@/${layout.helperImport.slice(root.length)}`;
  }
  const rel = path.posix.relative(path.posix.dirname(file), layout.helperImport);
  return rel.startsWith('.') ? rel : `./${rel}`;
}

/** The address a page file belongs to, or null for a file that is not one of RankPilot's page files. */
export function readPageFile(text: string): { path: string; entry: OverrideEntry } | null {
  try {
    const { path, ...entry } = JSON.parse(text) as OverrideEntry & { path?: unknown };
    return typeof path === 'string' && path.startsWith('/') ? { path: pathKey(path), entry } : null;
  } catch {
    return null;
  }
}

/** A page file's text. The keys are always in the same order, so the same change is always the same bytes. */
export function serializePage(url: string, e: OverrideEntry): string {
  const out: Record<string, unknown> = { path: pathKey(url) };
  for (const k of ['title', 'titleAbsolute', 'titleAppend', 'description', 'descriptionAppend'] as const) if (e[k]) out[k] = e[k];
  if (e.content?.length) out.content = e.content.map((c) => ({ id: c.id, text: c.text }));
  if (e.links?.length) out.links = e.links.map((l) => ({ href: l.href, text: l.text }));
  return `${JSON.stringify(out, null, 2)}\n`;
}

export const isEmptyEntry = (e: OverrideEntry | null | undefined): boolean => !e || !(e.title || e.titleAbsolute || e.titleAppend || e.description || e.descriptionAppend || e.content?.length || e.links?.length);

const plain = (s: string) => s.replace(/[*_#]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * Records one change in a page's entry. Returns null when it is stored, or the reason it is not. `scope` makes a
 * section's id unique across change packs, so a later pack's "CHG-001" never replaces an earlier one's text by accident.
 */
export function addPageChange(entry: OverrideEntry, c: ChangeInput, opts: AddChangeOptions & { scope?: string } = {}): string | null {
  const section = c.type === 'insert_section' || c.type === 'add_table';
  const id = section && opts.scope ? `${opts.scope}-${c.changeId}` : c.changeId;
  if (section) {
    const others = (entry.content ?? []).filter((x) => x.id !== id);
    if (others.some((x) => plain(x.text) === plain(c.after))) return 'The page already has this text.';
    if (others.length >= MAX_SECTIONS_PER_PAGE) return `The page already has ${others.length} sections added by RankPilot. Remove one before adding more.`;
  }
  if (c.type === 'insert_link' && (entry.links?.length ?? 0) >= MAX_LINKS_PER_PAGE) return `The page already has ${MAX_LINKS_PER_PAGE} links added by RankPilot.`;
  return addChange({ page: entry }, 'page', { ...c, changeId: id }, opts);
}

// --------------------------------------------------------------------------------------------------------- the route edit

export interface WrapResult {
  content: string;
  /** titles and descriptions of this route can be changed */
  metadata: boolean;
  /** text can be added to this route */
  page: boolean;
  metadataProblem: string | null;
  pageProblem: string | null;
}

/** A page file that may start with comments before "use client". */
const CLIENT = /^(?:\s|\/\/[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*(["'])use client\1/;
const isAppRoute = (file: string) => /^(?:src\/)?app\/(?:.*\/)?page\.(?:tsx|jsx|ts|js)$/.test(file);
const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** A name the file does not use yet. */
function freeName(src: string, base: string): string {
  let name = base;
  for (let i = 4; src.includes(name); i++) name = `${base}${i}`;
  return name;
}

/** Whether `name` comes from another file (a default or named import). */
function isImported(src: string, name: string): boolean {
  const n = escapeRe(name);
  return new RegExp(`^import\\s+(?:type\\s+)?(?:${n}\\b|\\*\\s+as\\s+${n}\\b|[^;"']*[{,]\\s*(?:[\\w$]+\\s+as\\s+)?${n}\\s*[,}])[^;"']*\\sfrom\\s`, 'm').test(src);
}

/** Whether `name` is made by something that returns a client component, which must not be given the page's props. */
function isClientMade(src: string, name: string): boolean {
  return new RegExp(`^(?:const|let|var)\\s+${escapeRe(name)}\\b[^=]*=\\s*(?:React\\.)?(?:dynamic|lazy|memo|forwardRef)\\s*[(<]`, 'm').test(src);
}

/**
 * Passes a route's metadata and page through the helper: the original exports stay as they are written, only un-exported,
 * and two lines at the end of the file export the wrapped ones. The result depends on nothing but the route file, so
 * every pull request that needs this route makes the same edit.
 */
export function wrapRoute(src: string, file: string, segments: string[], importSpec: string, site: { cacheComponents?: boolean } = {}): WrapResult {
  const refuse = (why: string): WrapResult => ({ content: src, metadata: false, page: false, metadataProblem: why, pageProblem: why });
  if (/\brankpilotMetadata\(|\brankpilotPage\(/.test(src)) {
    const metadata = /\brankpilotMetadata\(/.test(src);
    const page = /\brankpilotPage\(/.test(src);
    return { content: src, metadata, page, metadataProblem: metadata ? null : 'This route does not pass its title and description through RankPilot.', pageProblem: page ? null : 'This route does not pass its page through RankPilot.' };
  }
  if (!isAppRoute(file)) return refuse('Only pages in the app folder of a Next.js site can be connected this way.');
  if (CLIENT.test(src)) return refuse('The page is a client component, so its title and text cannot be changed from the server.');
  if (/^export\s*\*\s*from\b/m.test(src)) return refuse('The route re-exports everything from another file.');

  const eol = src.includes('\r\n') ? '\r\n' : '\n';
  const route = JSON.stringify(`/${segments.join('/')}`);
  let out = src;

  // the title and description
  let own: string | null = 'undefined';
  let metadataProblem: string | null = null;
  const fn = /^export\s+((?:async\s+)?function\s+)generateMetadata\b/gm;
  const fnConst = /^export\s+((?:const|let|var)\s+)generateMetadata\b/gm;
  const fixed = /^export\s+((?:const|let|var)\s+metadata\b)/gm;
  const found = [fn, fnConst, fixed].map((re) => (src.match(re) ?? []).length);
  const total = found[0]! + found[1]! + found[2]!;
  /** the wrapped function is exported under another local name when the file already has its own "generateMetadata" */
  let renamed: string | null = null;
  const list = /^export\s*\{([^}]*\b(?:generateMetadata|metadata)\b[^}]*)\}[ \t]*(from\b)?[^\n]*(?:\r?\n|$)/m;
  const inList = src.match(list);
  if (inList) {
    const names = inList[1]!.split(',').map((n) => n.trim()).filter(Boolean);
    const mine = names.filter((n) => n === 'generateMetadata' || n === 'metadata');
    if (inList[2]) metadataProblem = 'The route takes its title and description from another file.';
    else if (total || mine.length !== 1 || isImported(src, mine[0]!)) metadataProblem = 'The route exports its title and description in a way RankPilot does not change.';
    else {
      own = mine[0]!;
      if (own === 'generateMetadata') renamed = freeName(src, '__rankpilotMetadata');
      const others = names.filter((n) => n !== own);
      out = out.replace(list, () => (others.length ? `export { ${others.join(', ')} };${eol}` : ''));
    }
  } else if (total > 1) metadataProblem = 'The route exports its title and description more than once.';
  else if (found[0] || found[1]) {
    own = freeName(src, '__rankpilotMetadata');
    out = out.replace(found[0] ? fn : fnConst, (_m, start: string) => `${start}${own}`);
  } else if (found[2]) {
    own = 'metadata';
    out = out.replace(fixed, (_m, rest: string) => rest);
  }

  // the page
  let page: string | null = null;
  let pageProblem: string | null = null;
  const defaults = (src.match(/^export\s+default\b/gm) ?? []).length;
  const named = /^export\s+default\s+((?:async\s+)?function\s+([A-Za-z_$][\w$]*))/m;
  const anonymous = /^export\s+default\s+((?:async\s+)?function)\s*\(/m;
  const ident = /^export\s+default\s+([A-Za-z_$][\w$]*)[ \t]*;?[ \t]*(?:\r?\n|$)/m;
  const arrow = /^export\s+default\s+(?=(?:async\s*)?\(|(?:async\s+)?[A-Za-z_$][\w$]*\s*=>)/m;
  // with Cache Components on, reading a request's address outside a Suspense boundary fails the site's build
  if (site.cacheComponents && segments.some((x) => x.startsWith('['))) pageProblem = 'This site uses Next.js Cache Components, where text cannot be added around a page with a variable address.';
  else if (defaults !== 1) pageProblem = 'No single default export of a page component was found in this route file.';
  else if (named.test(out)) {
    page = out.match(named)![2]!;
    out = out.replace(named, (_m, decl: string) => decl);
  } else if (anonymous.test(out)) {
    page = freeName(src, '__RankpilotBasePage');
    out = out.replace(anonymous, (_m, start: string) => `${start} ${page}(`);
  } else if (ident.test(out)) {
    const name = out.match(ident)![1]!;
    if (isImported(src, name)) pageProblem = 'The page is a component from another file, so text cannot be added around it here.';
    else if (isClientMade(src, name)) pageProblem = 'The page is a client component, so text cannot be added around it.';
    else {
      page = name;
      out = out.replace(ident, '');
    }
  } else if (arrow.test(out)) {
    page = freeName(src, '__RankpilotBasePage');
    out = out.replace(arrow, () => `const ${page} = `);
  } else pageProblem = 'The default export is not a page component RankPilot can connect.';

  if (metadataProblem && pageProblem) return { content: src, metadata: false, page: false, metadataProblem, pageProblem };
  if (metadataProblem) own = null;
  const names = [...(own ? ['rankpilotMetadata'] : []), ...(page ? ['rankpilotPage'] : [])];
  const meta = renamed
    ? [`const ${renamed} = rankpilotMetadata(${route}, ${own});`, `export { ${renamed} as generateMetadata };`]
    : [`export const generateMetadata = rankpilotMetadata(${route}, ${own});`];
  const tail = [...(own ? meta : []), ...(page ? [`export default rankpilotPage(${route}, ${page});`] : [])];
  out = `${out.replace(/\s*$/, '')}${eol}${eol}${tail.join(eol)}${eol}`;
  return { content: addImport(out, `import { ${names.join(', ')} } from "${importSpec}";`), metadata: Boolean(own), page: Boolean(page), metadataProblem, pageProblem };
}

/** The shared files to add when the repository does not have them (or has an older helper). */
export async function sharedFiles(layout: SiteLayout, paths: string[], read: (p: string) => Promise<string>): Promise<{ path: string; content: string }[]> {
  const out: { path: string; content: string }[] = [];
  const helperNow = paths.includes(layout.helperPath) ? await read(layout.helperPath).catch(() => '') : null;
  if (helperNow === null || !helperNow.includes(SITE_HELPER_MARK)) out.push({ path: layout.helperPath, content: layout.helperSource });
  if (!paths.includes(`${layout.pagesDir}${README_FILE}`)) out.push({ path: `${layout.pagesDir}${README_FILE}`, content: README_SOURCE });
  return out;
}
