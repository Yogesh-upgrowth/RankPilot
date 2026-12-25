/**
 * The one file RankPilot adds to a website to show reviewed changes (see pageChanges.ts for the rest of the format).
 * SITE_HELPER_TSX is the source; SITE_HELPER_JSX is the same file without its types, for sites with no TypeScript.
 * tests/unit/github/page-changes.test.ts checks that the two say the same and runs both.
 */

/** Marker of the current helper: an older helper on the site is replaced, in a pull request a person reviews. */
export const SITE_HELPER_MARK = 'RankPilot page changes v4';

export const SITE_HELPER_TSX = `// Added by RankPilot (RankPilot page changes v4).
/* eslint-disable */
// Shows reviewed changes to a page's title, description and text. Every changed page has its own file in ./pages, so two
// pull requests only touch the same data file when they change the same page. A page without a file is left exactly as it is.
// To undo a change, delete the page's file, or the part of it you do not want.
import type { ComponentType, CSSProperties, ReactNode } from "react";

interface Entry {
  path?: string;
  title?: string;
  titleAbsolute?: string;
  titleAppend?: string;
  description?: string;
  descriptionAppend?: string;
  content?: { id: string; text: string }[];
  links?: { href: string; text: string }[];
}

const pathKey = (p: string) => p.split(/[?#]/)[0].replace(/\\/+$/, "").toLowerCase() || "/";

/** The file name of a page: "/" becomes ".", other special characters become "_" and their code. */
function fileKey(key: string): string {
  if (key === "/") return "_home";
  const name = key.slice(1).replace(/[^a-z0-9-]/g, (c) => (c === "/" ? "." : \`_\${c.charCodeAt(0).toString(16)}\`));
  if (name.length <= 160) return name;
  let h = 2166136261;
  for (let i = 0; i < key.length; i++) h = Math.imul(h ^ key.charCodeAt(i), 16777619);
  return \`\${name.slice(0, 140)}_h\${(h >>> 0).toString(16)}\`;
}

/** A page's file; links added together with new pages are kept in a second one, "<page>_links". */
async function readEntry(path: string | null, part = ""): Promise<Entry | null> {
  if (!path) return null;
  const key = pathKey(path);
  try {
    const file = await import(\`./pages/\${fileKey(key)}\${part}.json\`);
    const entry = (file.default ?? file) as Entry;
    return typeof entry.path === "string" && pathKey(entry.path) === key ? entry : null;
  } catch {
    return null; // this page has no file
  }
}

/** The address of the page being shown, from its route ("/homes/[slug]") and the request's parameters. */
async function routePath(route: string, props: any): Promise<string | null> {
  if (!route.includes("[")) return route;
  const params = await props?.params;
  if (!params) return null;
  const parts = route.split("/").map((s) => {
    const name = s.match(/^\\[+(?:\\.\\.\\.)?([^\\]]+)\\]+$/)?.[1];
    return name ? [params[name] ?? []].flat().join("/") : s;
  });
  return \`/\${parts.filter(Boolean).join("/")}\`;
}

/** The path of a canonical address the page itself declares (relative forms such as "./" say nothing, so they are ignored). */
function declaredPath(meta: any): string | null {
  const c = meta?.alternates?.canonical;
  const url = String(c?.url ?? c ?? meta?.openGraph?.url ?? "");
  if (!/^(https?:\\/)?\\//.test(url)) return null;
  const path = new URL(url, "https://x.invalid").pathname;
  return path === "/" ? null : path;
}

/** Adds words to a title in whichever form the page returned it (a string, or { absolute } / { default }). */
function appendTitle(t: any, extra: string): any {
  if (typeof t === "string") return \`\${t} \${extra}\`;
  if (typeof t?.absolute === "string") return { ...t, absolute: \`\${t.absolute} \${extra}\` };
  if (typeof t?.default === "string") return { ...t, default: \`\${t.default} \${extra}\` };
  return undefined;
}

/** The page's own metadata (a generateMetadata function or a metadata object) with the reviewed title and description applied. */
export function rankpilotMetadata(route: string, own: unknown) {
  return async function generateMetadata(props: any, parent: any): Promise<any> {
    const meta: any = (typeof own === "function" ? await own(props, parent) : own) ?? {};
    const e = (await readEntry(await routePath(route, props))) ?? (await readEntry(declaredPath(meta)));
    if (!e) return meta;
    const next: any = { ...meta };
    const title = e.titleAbsolute ? { absolute: e.titleAbsolute } : (e.title ?? (e.titleAppend ? appendTitle(meta.title, e.titleAppend) : undefined));
    const description = e.description ?? (e.descriptionAppend && typeof meta.description === "string" ? \`\${meta.description} \${e.descriptionAppend}\` : undefined);
    if (title) {
      const plain = title.absolute ?? title.default ?? title;
      next.title = title;
      if (next.openGraph) next.openGraph = { ...next.openGraph, title: plain };
      if (next.twitter?.title) next.twitter = { ...next.twitter, title: plain };
    }
    if (description) {
      next.description = description;
      if (next.openGraph) next.openGraph = { ...next.openGraph, description };
      if (next.twitter?.description) next.twitter = { ...next.twitter, description };
    }
    return next;
  };
}

/** The page component, followed by the reviewed extra text and links for this address (nothing when there are none). */
export function rankpilotPage(route: string, Page: unknown) {
  const Base = Page as ComponentType<any>;
  return async function RankpilotPage(props: any): Promise<ReactNode> {
    const path = await routePath(route, props);
    const [own, more] = await Promise.all([readEntry(path), readEntry(path, "_links")]);
    const text = own?.content ?? [];
    const links = [...(own?.links ?? []), ...(more?.links ?? [])].filter((l, i, all) => all.findIndex((x) => x.href === l.href) === i);
    if (!text.length && !links.length) return <Base {...props} />;
    return (
      <>
        <Base {...props} />
        <section data-rankpilot="extra" style={STYLE.section}>
          {text.map((c) => <Block key={c.id} text={c.text} />)}
          {links.length ? (
            <nav aria-label="Related pages">
              <h2 style={STYLE.h2}>Related pages</h2>
              <ul style={STYLE.ul}>{links.map((l) => <li key={l.href}><a href={l.href} style={STYLE.a}>{l.text}</a></li>)}</ul>
            </nav>
          ) : null}
        </section>
      </>
    );
  };
}

const STYLE: Record<"section" | "h2" | "p" | "ul" | "a" | "scroll" | "table" | "cell", CSSProperties> = {
  section: { maxWidth: "72rem", margin: "0 auto", padding: "1.5rem 1rem", lineHeight: 1.65 },
  h2: { fontSize: "1.5rem", lineHeight: 1.3, fontWeight: 600, margin: "1.25rem 0 0.5rem" },
  p: { margin: "0.5rem 0" },
  ul: { margin: "0.5rem 0", paddingLeft: "1.25rem", listStyle: "disc" },
  a: { textDecoration: "underline" },
  scroll: { overflowX: "auto", margin: "0.75rem 0" },
  table: { borderCollapse: "collapse", minWidth: "50%" },
  cell: { border: "1px solid currentColor", padding: "0.4rem 0.75rem", textAlign: "left", verticalAlign: "top" },
};

/** **bold**, and [text](address) links to a page of this site or to an https source. Nothing else is treated as markup. */
function inline(text: string): ReactNode[] {
  return text.split(/(\\*\\*.+?\\*\\*|\\[[^\\]]+\\]\\((?:https:\\/\\/|\\/(?!\\/))[^\\s()]*\\))/g).map((part, i) => {
    const b = part.match(/^\\*\\*(.+)\\*\\*$/);
    if (b) return <strong key={i}>{b[1]}</strong>;
    const l = part.match(/^\\[([^\\]]+)\\]\\(((?:https:\\/\\/|\\/(?!\\/))[^\\s()]*)\\)$/);
    return l ? <a key={i} href={l[2]} style={STYLE.a}>{l[1]}</a> : part;
  });
}

function Table({ rows }: { rows: string[][] }) {
  const [head, ...body] = rows.filter((r) => !r.every((c) => /^:?-+:?$/.test(c)));
  if (!head) return null;
  return (
    <div style={STYLE.scroll}>
      <table style={STYLE.table}>
        <thead><tr>{head.map((c, i) => <th key={i} scope="col" style={STYLE.cell}>{inline(c)}</th>)}</tr></thead>
        <tbody>{body.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} style={STYLE.cell}>{inline(c)}</td>)}</tr>)}</tbody>
      </table>
    </div>
  );
}

/** Text as RankPilot writes it: a heading is a line in **bold** or starting with #, lists start with "-", tables use "|". */
function Block({ text }: { text: string }) {
  const out: ReactNode[] = [];
  let list: string[] = [];
  let table: string[][] = [];
  const flush = () => {
    if (list.length) out.push(<ul key={out.length} style={STYLE.ul}>{list.map((x, i) => <li key={i}>{inline(x)}</li>)}</ul>);
    if (table.length) out.push(<Table key={out.length} rows={table} />);
    list = [];
    table = [];
  };
  for (const raw of text.split(/\\r?\\n/)) {
    const line = raw.trim();
    const bullet = line.match(/^[-*•]\\s+(.*)$/);
    if (bullet) {
      if (table.length) flush();
      list.push(bullet[1]);
      continue;
    }
    if (/^\\|.+\\|$/.test(line)) {
      if (list.length) flush();
      table.push(line.slice(1, -1).split("|").map((c) => c.trim()));
      continue;
    }
    flush();
    if (!line) continue;
    const heading = line.match(/^(?:#{1,4}\\s+(.+)|\\*\\*([^*]+)\\*\\*:?)$/);
    out.push(heading ? <h2 key={out.length} style={STYLE.h2}>{heading[1] ?? heading[2]}</h2> : <p key={out.length} style={STYLE.p}>{inline(line)}</p>);
  }
  flush();
  return <>{out}</>;
}
`;

export const SITE_HELPER_JSX = `const pathKey = (p) => p.split(/[?#]/)[0].replace(/\\/+$/, "").toLowerCase() || "/";
/** The file name of a page: "/" becomes ".", other special characters become "_" and their code. */
function fileKey(key) {
    if (key === "/")
        return "_home";
    const name = key.slice(1).replace(/[^a-z0-9-]/g, (c) => (c === "/" ? "." : \`_\${c.charCodeAt(0).toString(16)}\`));
    if (name.length <= 160)
        return name;
    let h = 2166136261;
    for (let i = 0; i < key.length; i++)
        h = Math.imul(h ^ key.charCodeAt(i), 16777619);
    return \`\${name.slice(0, 140)}_h\${(h >>> 0).toString(16)}\`;
}
/** A page's file; links added together with new pages are kept in a second one, "<page>_links". */
async function readEntry(path, part = "") {
    if (!path)
        return null;
    const key = pathKey(path);
    try {
        const file = await import(\`./pages/\${fileKey(key)}\${part}.json\`);
        const entry = (file.default ?? file);
        return typeof entry.path === "string" && pathKey(entry.path) === key ? entry : null;
    }
    catch {
        return null; // this page has no file
    }
}
/** The address of the page being shown, from its route ("/homes/[slug]") and the request's parameters. */
async function routePath(route, props) {
    if (!route.includes("["))
        return route;
    const params = await props?.params;
    if (!params)
        return null;
    const parts = route.split("/").map((s) => {
        const name = s.match(/^\\[+(?:\\.\\.\\.)?([^\\]]+)\\]+$/)?.[1];
        return name ? [params[name] ?? []].flat().join("/") : s;
    });
    return \`/\${parts.filter(Boolean).join("/")}\`;
}
/** The path of a canonical address the page itself declares (relative forms such as "./" say nothing, so they are ignored). */
function declaredPath(meta) {
    const c = meta?.alternates?.canonical;
    const url = String(c?.url ?? c ?? meta?.openGraph?.url ?? "");
    if (!/^(https?:\\/)?\\//.test(url))
        return null;
    const path = new URL(url, "https://x.invalid").pathname;
    return path === "/" ? null : path;
}
/** Adds words to a title in whichever form the page returned it (a string, or { absolute } / { default }). */
function appendTitle(t, extra) {
    if (typeof t === "string")
        return \`\${t} \${extra}\`;
    if (typeof t?.absolute === "string")
        return { ...t, absolute: \`\${t.absolute} \${extra}\` };
    if (typeof t?.default === "string")
        return { ...t, default: \`\${t.default} \${extra}\` };
    return undefined;
}
/** The page's own metadata (a generateMetadata function or a metadata object) with the reviewed title and description applied. */
export function rankpilotMetadata(route, own) {
    return async function generateMetadata(props, parent) {
        const meta = (typeof own === "function" ? await own(props, parent) : own) ?? {};
        const e = (await readEntry(await routePath(route, props))) ?? (await readEntry(declaredPath(meta)));
        if (!e)
            return meta;
        const next = { ...meta };
        const title = e.titleAbsolute ? { absolute: e.titleAbsolute } : (e.title ?? (e.titleAppend ? appendTitle(meta.title, e.titleAppend) : undefined));
        const description = e.description ?? (e.descriptionAppend && typeof meta.description === "string" ? \`\${meta.description} \${e.descriptionAppend}\` : undefined);
        if (title) {
            const plain = title.absolute ?? title.default ?? title;
            next.title = title;
            if (next.openGraph)
                next.openGraph = { ...next.openGraph, title: plain };
            if (next.twitter?.title)
                next.twitter = { ...next.twitter, title: plain };
        }
        if (description) {
            next.description = description;
            if (next.openGraph)
                next.openGraph = { ...next.openGraph, description };
            if (next.twitter?.description)
                next.twitter = { ...next.twitter, description };
        }
        return next;
    };
}
/** The page component, followed by the reviewed extra text and links for this address (nothing when there are none). */
export function rankpilotPage(route, Page) {
    const Base = Page;
    return async function RankpilotPage(props) {
        const path = await routePath(route, props);
        const [own, more] = await Promise.all([readEntry(path), readEntry(path, "_links")]);
        const text = own?.content ?? [];
        const links = [...(own?.links ?? []), ...(more?.links ?? [])].filter((l, i, all) => all.findIndex((x) => x.href === l.href) === i);
        if (!text.length && !links.length)
            return <Base {...props}/>;
        return (<>
        <Base {...props}/>
        <section data-rankpilot="extra" style={STYLE.section}>
          {text.map((c) => <Block key={c.id} text={c.text}/>)}
          {links.length ? (<nav aria-label="Related pages">
              <h2 style={STYLE.h2}>Related pages</h2>
              <ul style={STYLE.ul}>{links.map((l) => <li key={l.href}><a href={l.href} style={STYLE.a}>{l.text}</a></li>)}</ul>
            </nav>) : null}
        </section>
      </>);
    };
}
const STYLE = {
    section: { maxWidth: "72rem", margin: "0 auto", padding: "1.5rem 1rem", lineHeight: 1.65 },
    h2: { fontSize: "1.5rem", lineHeight: 1.3, fontWeight: 600, margin: "1.25rem 0 0.5rem" },
    p: { margin: "0.5rem 0" },
    ul: { margin: "0.5rem 0", paddingLeft: "1.25rem", listStyle: "disc" },
    a: { textDecoration: "underline" },
    scroll: { overflowX: "auto", margin: "0.75rem 0" },
    table: { borderCollapse: "collapse", minWidth: "50%" },
    cell: { border: "1px solid currentColor", padding: "0.4rem 0.75rem", textAlign: "left", verticalAlign: "top" },
};
/** **bold**, and [text](address) links to a page of this site or to an https source. Nothing else is treated as markup. */
function inline(text) {
    return text.split(/(\\*\\*.+?\\*\\*|\\[[^\\]]+\\]\\((?:https:\\/\\/|\\/(?!\\/))[^\\s()]*\\))/g).map((part, i) => {
        const b = part.match(/^\\*\\*(.+)\\*\\*$/);
        if (b)
            return <strong key={i}>{b[1]}</strong>;
        const l = part.match(/^\\[([^\\]]+)\\]\\(((?:https:\\/\\/|\\/(?!\\/))[^\\s()]*)\\)$/);
        return l ? <a key={i} href={l[2]} style={STYLE.a}>{l[1]}</a> : part;
    });
}
function Table({ rows }) {
    const [head, ...body] = rows.filter((r) => !r.every((c) => /^:?-+:?$/.test(c)));
    if (!head)
        return null;
    return (<div style={STYLE.scroll}>
      <table style={STYLE.table}>
        <thead><tr>{head.map((c, i) => <th key={i} scope="col" style={STYLE.cell}>{inline(c)}</th>)}</tr></thead>
        <tbody>{body.map((r, i) => <tr key={i}>{r.map((c, j) => <td key={j} style={STYLE.cell}>{inline(c)}</td>)}</tr>)}</tbody>
      </table>
    </div>);
}
/** Text as RankPilot writes it: a heading is a line in **bold** or starting with #, lists start with "-", tables use "|". */
function Block({ text }) {
    const out = [];
    let list = [];
    let table = [];
    const flush = () => {
        if (list.length)
            out.push(<ul key={out.length} style={STYLE.ul}>{list.map((x, i) => <li key={i}>{inline(x)}</li>)}</ul>);
        if (table.length)
            out.push(<Table key={out.length} rows={table}/>);
        list = [];
        table = [];
    };
    for (const raw of text.split(/\\r?\\n/)) {
        const line = raw.trim();
        const bullet = line.match(/^[-*•]\\s+(.*)$/);
        if (bullet) {
            if (table.length)
                flush();
            list.push(bullet[1]);
            continue;
        }
        if (/^\\|.+\\|$/.test(line)) {
            if (list.length)
                flush();
            table.push(line.slice(1, -1).split("|").map((c) => c.trim()));
            continue;
        }
        flush();
        if (!line)
            continue;
        const heading = line.match(/^(?:#{1,4}\\s+(.+)|\\*\\*([^*]+)\\*\\*:?)$/);
        out.push(heading ? <h2 key={out.length} style={STYLE.h2}>{heading[1] ?? heading[2]}</h2> : <p key={out.length} style={STYLE.p}>{inline(line)}</p>);
    }
    flush();
    return <>{out}</>;
}
`;
