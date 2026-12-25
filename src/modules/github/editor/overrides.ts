import path from 'node:path';
import type { ChangeInput } from './editEngine';

/**
 * "Overrides mode": for sites that build titles, descriptions and headings from data, there is no literal text to edit. Instead a
 * pull request adds (1) a small data file keyed by URL path, (2) a runtime helper, and (3) a one-time wrapper around each route's
 * metadata and page output. Everything here is deterministic code, not AI, and each edited file is syntax-checked before use.
 */

export interface OverrideEntry {
  /** the route's title replaced; the site's title template (e.g. "%s | Brand") still applies */
  title?: string;
  /** the complete title as it should appear in search results; no template is applied */
  titleAbsolute?: string;
  /** words added after the route's own (live) title, before the site's template suffix */
  titleAppend?: string;
  description?: string;
  descriptionAppend?: string;
  content?: { id: string; text: string }[];
  /** links to related pages of the same site, shown as a list after the text */
  links?: { href: string; text: string }[];
}
export type OverrideData = Record<string, OverrideEntry>;

export const META_TYPES = new Set(['replace_title', 'replace_meta_description']);
export const CONTENT_TYPES = new Set(['insert_section', 'add_table', 'insert_link']);
export const isOverrideType = (t: string) => META_TYPES.has(t) || CONTENT_TYPES.has(t);

/** Key of a URL in the data file: lower-case path, no trailing slash. */
export function pathKey(url: string): string {
  const p = new URL(url, 'https://x.invalid').pathname.replace(/\/+$/, '').toLowerCase();
  return p || '/';
}

/**
 * The suffix of the site's root title template ("%s | HomzRealtor" -> " | HomzRealtor"), read from the root layout. Titles
 * RankPilot sees are rendered (template applied), so this is what turns them back into what a route returns.
 */
export function titleTemplateSuffix(layoutSource: string): string | null {
  const m = layoutSource.match(/\btemplate\s*:\s*(["'`])%s([^"'`$]{1,60})\1/);
  return m ? m[2]! : null;
}

export interface AddChangeOptions {
  /** the site's title template suffix, when known (see titleTemplateSuffix) */
  titleSuffix?: string | null;
  /** the site's host, so a link to another website is refused */
  siteHost?: string | null;
  /** the page's own path, so it never links to itself */
  pagePath?: string | null;
}

/** Records one change in the data. Returns null when it is stored, or the reason it cannot be. */
export function addChange(data: OverrideData, key: string, c: ChangeInput, opts: AddChangeOptions = {}): string | null {
  const after = c.after.trim();
  if (!after) return 'The new text is empty.';
  const e = (data[key] ??= {});
  if (c.type === 'replace_title' || c.type === 'replace_meta_description') {
    const isTitle = c.type === 'replace_title';
    if (/[\r\n]/.test(after)) return 'A title or description must be one line.';
    if (after.length > (isTitle ? 200 : 400)) return 'The new text is too long for a title or description.';
    const before = (c.before ?? '').trim();
    if (!isTitle) {
      // when the new text only adds to the current text, keep the generated part live and add just the extra words
      const append = before && after.startsWith(before) && after.length > before.length ? after.slice(before.length).trim() : null;
      delete e.description; delete e.descriptionAppend;
      if (append) e.descriptionAppend = append; else e.description = after;
      return null;
    }
    delete e.title; delete e.titleAbsolute; delete e.titleAppend;
    // Titles are seen rendered, with the site's template applied ("X | Brand"). Strip the suffix from both sides so the
    // override reproduces exactly `after`: an addition goes after the route's live title and before the suffix.
    const suffix = opts.titleSuffix ?? null;
    const strip = (t: string) => (suffix && t.endsWith(suffix) ? t.slice(0, -suffix.length).trimEnd() : t);
    if (suffix && after.endsWith(suffix)) {
      const a = strip(after);
      const b = strip(before);
      if (!a) return 'The new title is only the site name.';
      if (b && a.startsWith(b) && a.length > b.length) e.titleAppend = a.slice(b.length).trim();
      else e.title = a;
      return null;
    }
    if (!suffix && before && after.startsWith(before) && after.length > before.length) {
      e.titleAppend = after.slice(before.length).trim();
      return null;
    }
    // a complete title (no template, or one that deliberately drops it): shown exactly as written
    e.titleAbsolute = after;
    return null;
  }
  if (c.type === 'insert_section' || c.type === 'add_table') {
    if (after.length > 4000) return 'The new section is too long.';
    e.content = [...(e.content ?? []).filter((x) => x.id !== c.changeId), { id: c.changeId, text: after }];
    return null;
  }
  if (c.type === 'insert_link') {
    // the drafted sentence holds "[words](address)": the page's own sentence cannot be edited here, so the link joins a list of
    // related pages after the text
    const m = /\[([^\]]{1,120})\]\(([^)\s]+)\)/.exec(after);
    const at = m ? new URL(m[2]!, `https://x.invalid${key.startsWith('/') ? key : '/'}`) : null;
    if (!m || !at) return 'The drafted link could not be read.';
    if (opts.siteHost && at.hostname !== 'x.invalid' && bareHost(at.hostname) !== bareHost(opts.siteHost)) return 'The link goes to another website.';
    const href = `${at.pathname}${at.search}`;
    if (pathKey(href) === (opts.pagePath ?? key)) return 'The link goes to the page it is on.';
    const text = m[1]!.trim();
    e.links = [...(e.links ?? []).filter((l) => l.href !== href), { href, text: text.charAt(0).toUpperCase() + text.slice(1) }];
    return null;
  }
  return 'This kind of change cannot be applied through overrides.';
}

const bareHost = (h: string): string => h.replace(/^www\./, '').toLowerCase();

// ---------------------------------------------------------------------------------------------------------- runtime helper

/** The helper file added to the site (once). It reads overrides.json and is the only code that decides what is shown. */
/** Marker of the current helper: an older helper in the site is replaced (in a pull request a person reviews). */
export const RUNTIME_VERSION_MARK = 'RankPilot overrides helper v3';

export const RUNTIME_SOURCE = `// Added by RankPilot (${RUNTIME_VERSION_MARK}). Applies reviewed title, description and text changes listed in ./overrides.json.
// Pages are matched by URL path (for metadata, the page's canonical URL). A page with no entry is returned unchanged.
// To undo a change, delete its entry from overrides.json.
import type { ReactNode } from "react";
import overrides from "./overrides.json";

interface Entry {
  title?: string;
  titleAbsolute?: string;
  titleAppend?: string;
  description?: string;
  descriptionAppend?: string;
  content?: { id: string; text: string }[];
}
const DATA = overrides as unknown as Record<string, Entry>;

const keyOf = (p: string) => p.split(/[?#]/)[0].replace(/\\/+$/, "").toLowerCase() || "/";

function pathOf(u: unknown): string | null {
  if (typeof u !== "string" && !(u instanceof URL)) return null;
  try {
    return new URL(String(u), "https://x.invalid").pathname;
  } catch {
    return null;
  }
}

/** Adds words to a route's title in whichever form the route returned it (a string, or { absolute } / { default }). */
function appendTitle(t: unknown, extra: string): any {
  if (typeof t === "string") return \`\${t} \${extra}\`;
  const o = t as Record<string, unknown> | null;
  if (o && typeof o.absolute === "string") return { ...o, absolute: \`\${o.absolute} \${extra}\` };
  if (o && typeof o.default === "string") return { ...o, default: \`\${o.default} \${extra}\` };
  return undefined;
}

const plainTitle = (t: unknown): string | undefined =>
  typeof t === "string" ? t : typeof (t as any)?.absolute === "string" ? (t as any).absolute : typeof (t as any)?.default === "string" ? (t as any).default : undefined;

/** The metadata a route generated, with this page's title and description changes applied. */
export function applyRankpilotMetadata<T extends object>(meta: T): T {
  const m = meta as Record<string, any>;
  const path = pathOf(m?.alternates?.canonical) ?? pathOf(m?.openGraph?.url);
  const e = path ? DATA[keyOf(path)] : undefined;
  if (!e) return meta;
  const next: Record<string, any> = { ...m };
  const title = e.titleAbsolute ? { absolute: e.titleAbsolute } : e.title ?? (e.titleAppend ? appendTitle(m.title, e.titleAppend) : undefined);
  const description = e.description ?? (e.descriptionAppend && typeof m.description === "string" ? \`\${m.description} \${e.descriptionAppend}\` : undefined);
  if (title) {
    next.title = title;
    const og = plainTitle(title);
    if (m.openGraph && og) next.openGraph = { ...m.openGraph, title: og };
  }
  if (description) {
    next.description = description;
    if (m.openGraph) next.openGraph = { ...(next.openGraph ?? m.openGraph), description };
  }
  return next as T;
}

/** **bold**, and [text](/path) links to a path on this site (nothing else becomes a link). */
function inline(text: string): ReactNode[] {
  return text.split(/(\\*\\*.+?\\*\\*|\\[[^\\]]+\\]\\(\\/[A-Za-z0-9_/-]*\\))/g).map((part, i) => {
    const b = part.match(/^\\*\\*(.+)\\*\\*$/);
    if (b) return <strong key={i}>{b[1]}</strong>;
    const l = part.match(/^\\[([^\\]]+)\\]\\((\\/[A-Za-z0-9_/-]*)\\)$/);
    return l ? <a key={i} href={l[2]}>{l[1]}</a> : part;
  });
}

function Block({ text }: { text: string }) {
  const out: ReactNode[] = [];
  let list: string[] = [];
  const flush = () => {
    if (list.length) out.push(<ul key={\`u\${out.length}\`}>{list.map((x, i) => <li key={i}>{inline(x)}</li>)}</ul>);
    list = [];
  };
  for (const raw of text.split(/\\r?\\n/)) {
    const line = raw.trim();
    const bullet = line.match(/^[-*•]\\s+(.*)$/);
    if (bullet) { list.push(bullet[1]); continue; }
    flush();
    if (!line) continue;
    const heading = line.match(/^\\*\\*([^*]+)\\*\\*:?$/);
    out.push(heading ? <h2 key={out.length}>{heading[1]}</h2> : <p key={out.length}>{inline(line)}</p>);
  }
  flush();
  return <>{out}</>;
}

/** Extra text for a page, shown after the page's own content. Renders nothing when the page has none. */
export function RankpilotExtra({ path }: { path: string }) {
  const e = DATA[keyOf(path)];
  if (!e?.content?.length) return null;
  return (
    <section data-rankpilot="extra">
      {e.content.map((c) => <Block key={c.id} text={c.text} />)}
    </section>
  );
}
`;

// -------------------------------------------------------------------------------------------------------------- hooks

const IMPORT_RE = /^import\s+(?:(["'])[^"']+\1|[^"']*?\sfrom\s+(["'])[^"']+\2);?[ \t]*$/gm;

/** Adds an import after the last top-level import (or at the top when there is none). */
export function addImport(src: string, line: string): string {
  const eol = src.includes('\r\n') ? '\r\n' : '\n';
  // a second helper from the same module joins the existing import instead of adding a duplicate line
  const want = line.match(/^import\s*\{\s*([\w$]+)\s*\}\s*from\s*(["'][^"']+["']);?$/);
  if (want) {
    const same = new RegExp(`^import\\s*\\{([^}]*)\\}\\s*from\\s*${want[2]!.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')};?[ \\t]*$`, 'm');
    const m = src.match(same);
    if (m) return src.replace(same, () => `import { ${[...m[1]!.split(',').map((s) => s.trim()).filter(Boolean), want[1]!].join(', ')} } from ${want[2]};`);
  }
  let end = -1;
  for (const m of src.matchAll(IMPORT_RE)) end = (m.index ?? 0) + m[0].length;
  if (end < 0) return `${line}${eol}${src}`;
  return `${src.slice(0, end)}${eol}${line}${src.slice(end)}`;
}

const count = (re: RegExp, s: string) => (s.match(new RegExp(re.source, re.flags.includes('g') ? re.flags : `${re.flags}g`)) ?? []).length;

export type HookResult = { content: string } | { error: string };

/** Wraps the route's generated metadata (generateMetadata or a static metadata export) so overrides are applied. */
export function hookMetadata(src: string, importSpec: string): HookResult {
  if (src.includes('applyRankpilotMetadata')) return { content: src };
  if (/^\s*['"]use client['"]/.test(src)) return { error: 'This file is a client component, so it cannot set metadata.' };
  if (!/canonical/.test(src)) return { error: 'This route sets no canonical URL, which is how RankPilot recognises the page for a title or description change.' };
  const eol = src.includes('\r\n') ? '\r\n' : '\n';
  const fn = /export\s+(async\s+)?function\s+generateMetadata\s*\(/;
  const st = /export\s+const\s+metadata\b/;
  let out: string;
  if (count(fn, src) === 1) {
    out = src.replace(fn, (_m, a) => `${a ?? ''}function __rankpilotMetadata(`);
    out += `${eol}export async function generateMetadata(...args: Parameters<typeof __rankpilotMetadata>): Promise<Awaited<ReturnType<typeof __rankpilotMetadata>>> {${eol}  return applyRankpilotMetadata(await __rankpilotMetadata(...args));${eol}}${eol}`;
  } else if (count(st, src) === 1) {
    out = src.replace(st, 'const __rankpilotMetadata');
    out += `${eol}export const metadata = applyRankpilotMetadata(__rankpilotMetadata);${eol}`;
  } else return { error: 'No single generateMetadata function or metadata export was found in this route file.' };
  return { content: addImport(out, `import { applyRankpilotMetadata } from "${importSpec}";`) };
}

/** Wraps the route's page so extra text from the overrides is shown after the page's own content. */
export function hookContent(src: string, routeSegments: string[], importSpec: string, fileName: string): HookResult {
  if (src.includes('RankpilotExtra')) return { content: src };
  if (!/\.[jt]sx$/.test(fileName)) return { error: 'The page file is not a .tsx or .jsx file.' };
  if (/^\s*['"]use client['"]/.test(src)) return { error: 'The page is a client component, so extra server-rendered text cannot be added around it.' };
  if (routeSegments.some((s) => s.startsWith('[['))) return { error: 'Optional catch-all routes are not supported.' };
  const eol = src.includes('\r\n') ? '\r\n' : '\n';
  const fnDecl = /export\s+default\s+(async\s+)?function\s+[A-Za-z_$][\w$]*\s*\(/;
  const ident = /^export\s+default\s+([A-Za-z_$][\w$]*)\s*;?[ \t]*(?:\r?\n|$)/m;
  let out: string;
  const base = '__RankpilotBasePage';
  if (count(fnDecl, src) === 1) out = src.replace(fnDecl, (_m, a) => `${a ?? ''}function ${base}(`);
  else if (count(ident, src) === 1 && !/^export\s+default\s+(async|function|class)\b/m.test(src)) out = src.replace(ident, '').replace(/\s*$/, eol) + `const ${base} = ${src.match(ident)![1]};${eol}`;
  else return { error: 'No single default export of a page component was found in this route file.' };
  const pathExpr = '`/' + routeSegments.map((s) => {
    const m = s.match(/^\[(\.\.\.)?([A-Za-z_$][\w$]*)\]$/);
    if (!m) return s.replace(/[`$\\]/g, '');
    return m[1] ? `\${[__params.${m[2]}].flat().join("/")}` : `\${__params.${m[2]}}`;
  }).join('/') + '`';
  out += [
    '',
    `export default async function RankpilotPage(props: Parameters<typeof ${base}>[0]) {`,
    '  const __params: any = await (props as any)?.params;',
    '  return (',
    '    <>',
    `      {await (${base} as any)(props)}`,
    `      <RankpilotExtra path={${pathExpr}} />`,
    '    </>',
    '  );',
    '}',
    '',
  ].join(eol);
  return { content: addImport(out, `import { RankpilotExtra } from "${importSpec}";`) };
}

/** How a route file should import the helper: through the site's "@/" alias when it uses one, else a relative path. */
export function importSpecFor(file: string, src: string, helperNoExt: string): string {
  if (/from\s+["']@\//.test(src)) return `@/${helperNoExt.replace(/^src\//, '')}`;
  const rel = path.posix.relative(path.posix.dirname(file), helperNoExt);
  return rel.startsWith('.') ? rel : `./${rel}`;
}

/** Syntax-only check of a hooked file, using TypeScript when it is installed. Returns an error message, or null when fine or unchecked. */
export async function syntaxProblem(fileName: string, source: string): Promise<string | null> {
  let ts: typeof import('typescript') | null = null;
  try { ts = await import('typescript'); } catch { return null; }
  const r = ts.transpileModule(source, { fileName, reportDiagnostics: true, compilerOptions: { jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext } });
  const bad = (r.diagnostics ?? []).filter((d) => d.category === ts!.DiagnosticCategory.Error)[0];
  return bad ? `the edited ${fileName} would not parse (${ts.flattenDiagnosticMessageText(bad.messageText, ' ').slice(0, 120)})` : null;
}
