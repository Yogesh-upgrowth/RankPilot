import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import type { ChangeInput } from '../../../src/modules/github/editor/editEngine';
import { pullRequestBody } from '../../../src/modules/github/editor/prText';
import { syntaxProblem, type OverrideEntry } from '../../../src/modules/github/editor/overrides';
import {
  MAX_SECTIONS_PER_PAGE,
  README_SOURCE,
  addPageChange,
  helperImportFor,
  isEmptyEntry,
  isPagesFolder,
  pageFileKey,
  pageFilePath,
  readPageFile,
  serializePage,
  sharedFiles,
  siteLayout,
  usesCacheComponents,
  wrapRoute,
} from '../../../src/modules/github/editor/pageChanges';
import { SITE_HELPER_JSX, SITE_HELPER_MARK, SITE_HELPER_TSX } from '../../../src/modules/github/editor/siteHelper';

const change = (over: Partial<ChangeInput> = {}): ChangeInput => ({ changeId: 'CHG-001', type: 'replace_title', before: null, after: 'New title', target: null, placement: null, instructions: '', ...over });

// ---------------------------------------------------------------- a tiny stand-in for React, enough to run the helper for real
const React = { Fragment: Symbol('fragment'), createElement: (type: unknown, props: Record<string, unknown> | null, ...children: unknown[]) => ({ type, props: { ...props, children } }) };
async function html(node: any): Promise<string> {
  if (node === null || node === undefined || typeof node === 'boolean') return '';
  if (Array.isArray(node)) return (await Promise.all(node.map(html))).join('');
  if (typeof node !== 'object') return String(node);
  if (typeof node.type === 'function') return html(await node.type(node.props));
  const inner = await html(node.props.children);
  return node.type === React.Fragment ? inner : `<${node.type}${node.props.href ? ` href="${node.props.href}"` : ''}>${inner}</${node.type}>`;
}

/** Compiles a form of the helper and runs it with the given page files. */
function run(source: string, fileName: string, pages: Record<string, OverrideEntry>, extra: Record<string, string> = {}) {
  const js = ts.transpileModule(source, { fileName, compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, allowJs: true } }).outputText;
  const files = { ...Object.fromEntries(Object.entries(pages).map(([url, e]) => [`./pages/${pageFileKey(url)}.json`, serializePage(url, e)])), ...extra };
  const mod: { exports: Record<string, any> } = { exports: {} };
  const load = (id: string) => {
    if (!(id in files)) throw new Error(`Cannot find module '${id}'`);
    return JSON.parse(files[id]!);
  };
  new Function('require', 'module', 'exports', 'React', `${js}\nexports.fileKey = fileKey;`)(load, mod, mod.exports, React);
  return mod.exports as { rankpilotMetadata: (route: string, own: unknown) => (props?: unknown, parent?: unknown) => Promise<any>; rankpilotPage: (route: string, page: unknown) => (props?: unknown) => Promise<any>; fileKey: (k: string) => string };
}
const FORMS: [string, string, string][] = [
  ['TypeScript', SITE_HELPER_TSX, 'apply.tsx'],
  ['JavaScript', SITE_HELPER_JSX, 'apply.jsx'],
];
const at = (params: Record<string, unknown>) => ({ params: Promise.resolve(params) });

describe('the helper added to a website', () => {
  it('says the same in TypeScript and JavaScript, and both are valid code', async () => {
    const compiled = ts.transpileModule(SITE_HELPER_TSX, { fileName: 'apply.tsx', compilerOptions: { jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.ESNext, removeComments: false } }).outputText;
    expect(SITE_HELPER_JSX).toBe(compiled);
    expect(SITE_HELPER_TSX).toContain(SITE_HELPER_MARK);
    expect(await syntaxProblem('apply.tsx', SITE_HELPER_TSX)).toBeNull();
    expect(await syntaxProblem('apply.jsx', SITE_HELPER_JSX)).toBeNull();
  });

  it.each(FORMS)('%s: names a page’s file exactly as RankPilot does', (_n, source, file) => {
    const { fileKey } = run(source, file, {});
    for (const url of ['/', '/homes/sector-57', '/a/b/c', '/shops/unit-1.5', '/x_y', '/caf%C3%A9', '/a.b/c', '/a/b.c', `/${'long-'.repeat(60)}end`]) {
      const key = new URL(url, 'https://x.test').pathname.toLowerCase();
      expect(pageFileKey(`https://x.test${url}`)).toBe(fileKey(key));
    }
    // different addresses never share a file
    expect(new Set(['/a/b', '/a.b', '/a_b', '/a-b', '/'].map((p) => pageFileKey(p))).size).toBe(5);
  });

  it.each(FORMS)('%s: shows a new title and description, everywhere the page repeats them', async (_n, source, file) => {
    const h = run(source, file, { '/homes/sector-57': { title: 'Homes in Sector 57, with prices', descriptionAppend: 'Updated monthly.' }, '/about': { titleAbsolute: 'About us, in full', description: 'New words.' }, '/more': { titleAppend: '| Pin code' } });
    const own = async (p: any) => ({ title: `Homes in ${(await p.params).slug}`, description: 'Live text.', openGraph: { title: 'old', images: ['i'] }, twitter: { card: 'summary', title: 'old' } });
    expect(await h.rankpilotMetadata('/homes/[slug]', own)(at({ slug: 'sector-57' }))).toEqual({
      title: 'Homes in Sector 57, with prices',
      description: 'Live text. Updated monthly.',
      openGraph: { title: 'Homes in Sector 57, with prices', images: ['i'], description: 'Live text. Updated monthly.' },
      twitter: { card: 'summary', title: 'Homes in Sector 57, with prices' },
    });
    expect(await h.rankpilotMetadata('/about', { title: 'About' })()).toEqual({ title: { absolute: 'About us, in full' }, description: 'New words.' });
    expect(await h.rankpilotMetadata('/more', { title: { default: 'More', template: '%s | X' } })()).toEqual({ title: { default: 'More | Pin code', template: '%s | X' } });
  });

  it.each(FORMS)('%s: leaves every other page exactly as it is', async (_n, source, file) => {
    // a file saved under this page's name but written for another address is ignored
    const h = run(source, file, {}, { './pages/homes.sector-9.json': serializePage('/homes/sector-8', { title: 'Wrong page' }), './pages/broken.json': '{"title":"no path"}' });
    const meta = { title: 'Same' };
    expect(await h.rankpilotMetadata('/homes/[slug]', meta)(at({ slug: 'sector-9' }))).toBe(meta);
    expect(await h.rankpilotMetadata('/broken', meta)()).toBe(meta);
    expect(await h.rankpilotMetadata('/none', undefined)()).toEqual({});
    const Page = async () => React.createElement('main', null, 'Own content');
    expect(await html(await h.rankpilotPage('/homes/[slug]', Page)(at({ slug: 'sector-9' })))).toBe('<main>Own content</main>');
  });

  it.each(FORMS)('%s: finds a page by the address it declares when the route has none', async (_n, source, file) => {
    const h = run(source, file, { '/real/address': { title: 'T' } });
    const own = { title: 'x', alternates: { canonical: 'https://www.x.test/real/address/' } };
    expect((await h.rankpilotMetadata('/[...any]', own)()).title).toBe('T');
    expect((await h.rankpilotMetadata('/[...any]', { title: 'x', alternates: { canonical: './' } })()).title).toBe('x');
  });

  it.each(FORMS)('%s: shows added text, tables and links after the page’s own content', async (_n, source, file) => {
    const text = '**Rates in Sector 57**\nThe rate is **set yearly**, see the [list](https://example.gov.in/l?a=1).\n- one\n- [two](/two)\n| Name | Rate |\n| --- | --- |\n| Plot | 5 |\nNot a [bad](javascript:alert(1)) or [//evil](//evil.test) link.';
    const h = run(source, file, { '/docs/a/b': { content: [{ id: '1', text }], links: [{ href: '/about', text: 'About' }] } }, { './pages/docs.a.b_links.json': serializePage('/docs/a/b', { links: [{ href: '/guides/x', text: 'Guide' }, { href: '/about', text: 'Again' }] }) });
    const Page = () => React.createElement('main', null, 'Own');
    const out = await html(await h.rankpilotPage('/docs/[[...path]]', Page)(at({ path: ['a', 'b'] })));
    expect(out).toBe(
      '<main>Own</main><section><h2>Rates in Sector 57</h2><p>The rate is <strong>set yearly</strong>, see the <a href="https://example.gov.in/l?a=1">list</a>.</p><ul><li>one</li><li><a href="/two">two</a></li></ul>' +
        '<div><table><thead><tr><th>Name</th><th>Rate</th></tr></thead><tbody><tr><td>Plot</td><td>5</td></tr></tbody></table></div><p>Not a [bad](javascript:alert(1)) or [//evil](//evil.test) link.</p>' +
        '<nav><h2>Related pages</h2><ul><li><a href="/about">About</a></li><li><a href="/guides/x">Guide</a></li></ul></nav></section>',
    );
  });
});

describe('page files', () => {
  it('are the same bytes for the same change, whatever order it was made in', () => {
    const a: OverrideEntry = {};
    const b: OverrideEntry = {};
    const title = change({ after: 'A title' });
    const desc = change({ changeId: 'CHG-002', type: 'replace_meta_description', after: 'Words.' });
    for (const c of [title, desc]) expect(addPageChange(a, c)).toBeNull();
    for (const c of [desc, title]) expect(addPageChange(b, c)).toBeNull();
    expect(serializePage('https://x.test/A/', a)).toBe(serializePage('/a', b));
    expect(readPageFile(serializePage('/a', a))).toEqual({ path: '/a', entry: a });
  });
  it('are told apart from anything else in the folder', () => {
    expect(readPageFile(README_SOURCE)).toBeNull();
    expect(readPageFile('not json')).toBeNull();
    expect(isPagesFolder('lib/rankpilot/pages/')).toBe(true);
    expect(isPagesFolder('lib/rankpilot/overrides.json')).toBe(false);
    expect(isEmptyEntry({ content: [] })).toBe(true);
  });
  it('keep sections of different change packs apart, refuse repeats and refuse a pile of them', () => {
    const e: OverrideEntry = {};
    const section = (n: number, scope: string) => addPageChange(e, change({ type: 'insert_section', after: `Text number ${n}.` }), { scope });
    expect(section(1, 'aaaaaa')).toBeNull();
    expect(section(2, 'bbbbbb')).toBeNull(); // the same change id in another pack is another section
    expect(e.content).toEqual([{ id: 'aaaaaa-CHG-001', text: 'Text number 1.' }, { id: 'bbbbbb-CHG-001', text: 'Text number 2.' }]);
    expect(section(1, 'cccccc')).toMatch(/already has this text/);
    for (let i = 3; i <= MAX_SECTIONS_PER_PAGE; i++) expect(section(i, `s${i}`)).toBeNull();
    expect(section(9, 'dddddd')).toMatch(/already has 3 sections/);
    expect(section(5, 'aaaaaa')).toBeNull(); // the same pack again replaces its own section
  });
  it('hold tables, and links to other pages of the same site only', () => {
    const e: OverrideEntry = {};
    const opts = { siteHost: 'www.x.test', pagePath: '/homes' };
    expect(addPageChange(e, change({ type: 'add_table', after: '| A | B |\n| --- | --- |\n| 1 | 2 |' }), opts)).toBeNull();
    expect(addPageChange(e, change({ type: 'insert_link', before: 's', after: 'Near [homes in Sector 5](https://x.test/homes/sector-5) and more.' }), opts)).toBeNull();
    expect(e.links).toEqual([{ href: '/homes/sector-5', text: 'Homes in Sector 5' }]);
    expect(addPageChange(e, change({ type: 'insert_link', after: '[x](https://other.test/a)' }), opts)).toMatch(/another website/);
    expect(addPageChange(e, change({ type: 'insert_link', after: '[x](/homes/)' }), opts)).toMatch(/page it is on/);
    expect(addPageChange(e, change({ type: 'rewrite_text' }), opts)).toMatch(/cannot be applied/);
  });
});

const IMPORT = '@/lib/rankpilot/apply';
const wrap = (src: string, segments = ['homes', '[slug]'], file = 'app/homes/[slug]/page.tsx') => wrapRoute(src, file, segments, IMPORT);
const META = 'export const generateMetadata = rankpilotMetadata("/homes/[slug]", ';
const PAGE = 'export default rankpilotPage("/homes/[slug]", ';

describe('the route edit', () => {
  const ROUTE = 'import type { Metadata } from "next";\nimport x from "@/lib/x";\n\nexport async function generateMetadata({ params }: P): Promise<Metadata> {\n  return { title: "T" };\n}\n\nexport default async function Page({ params }: P) {\n  return <main />;\n}\n';

  it('only un-exports what is there and adds two lines at the end, always the same way', async () => {
    const w = wrap(ROUTE);
    expect(w).toMatchObject({ metadata: true, page: true, metadataProblem: null, pageProblem: null });
    expect(w.content).toBe(
      `import type { Metadata } from "next";\nimport x from "@/lib/x";\nimport { rankpilotMetadata, rankpilotPage } from "${IMPORT}";\n\nasync function __rankpilotMetadata({ params }: P): Promise<Metadata> {\n  return { title: "T" };\n}\n\nasync function Page({ params }: P) {\n  return <main />;\n}\n\n${META}__rankpilotMetadata);\n${PAGE}Page);\n`,
    );
    expect(await syntaxProblem('page.tsx', w.content)).toBeNull();
    // the edit depends on the route file alone, and a second time changes nothing
    expect(wrap(ROUTE).content).toBe(w.content);
    expect(wrap(w.content)).toMatchObject({ content: w.content, metadata: true, page: true });
  });

  it.each([
    ['a page exported by name', 'const Page = async () => <main />;\n\nexport default Page;\n', 'const Page = async () => <main />;', 'Page);'],
    ['an unnamed function', 'export default function () { return <main />; }\n', 'function __RankpilotBasePage() { return <main />; }', '__RankpilotBasePage);'],
    ['an arrow function', 'export default async () => <main />;\n', 'const __RankpilotBasePage = async () => <main />;', '__RankpilotBasePage);'],
    ['fixed metadata', 'export const metadata = { title: "T" };\nexport default function P() { return null; }\n', 'const metadata = { title: "T" };', 'P);'],
    ['no metadata at all', 'export default function P() { return null; }\n', `${META}undefined);`, 'P);'],
    ['exports in a list', 'const { generateMetadata, Page } = make();\nexport { generateMetadata };\nexport default Page;\n', 'const __rankpilotMetadata = rankpilotMetadata("/homes/[slug]", generateMetadata);\nexport { __rankpilotMetadata as generateMetadata };', 'Page);'],
  ])('connects %s', async (_what, src, contains, page) => {
    const w = wrap(src);
    expect(w).toMatchObject({ metadata: true, page: true });
    expect(w.content).toContain(contains);
    expect(w.content).toContain(PAGE + page);
    expect((w.content.match(/^export default\b/gm) ?? []).length).toBe(1);
    expect(await syntaxProblem('page.tsx', w.content)).toBeNull();
  });

  it('connects a route that an older RankPilot already connected its own way', async () => {
    const v3 = 'import { applyRankpilotMetadata } from "@/lib/rankpilot/overrides";\nasync function __rankpilotMetadata() { return {}; }\nexport async function generateMetadata(...args: any) { return applyRankpilotMetadata(await __rankpilotMetadata()); }\nexport default function P() { return null; }\n';
    const w = wrap(v3);
    expect(w.content).toContain(`${META}__rankpilotMetadata4);`);
    expect(await syntaxProblem('page.tsx', w.content)).toBeNull();
  });

  it('connects only the title when the page itself is a component from elsewhere or runs in the browser', () => {
    for (const src of ['import Page from "@/views/page";\nexport default Page;\n', 'const Page = dynamic(() => import("./x"));\nexport default Page;\n', 'export { default } from "@/views/page";\n']) {
      const w = wrap(src);
      expect(w).toMatchObject({ metadata: true, page: false });
      expect(w.pageProblem).toBeTruthy();
      expect(w.content).not.toContain('rankpilotPage(');
    }
  });

  it('leaves files alone that it cannot connect safely, and says why', () => {
    for (const [src, why, file] of [
      ['"use client";\nexport default function P() { return null; }', /client component/, undefined],
      ['// note\n"use client"\nexport default function P() { return null; }', /client component/, undefined],
      ['export * from "./other";', /re-exports/, undefined],
      ['export default function P() { return null; }', /app folder/, 'pages/homes/[slug].tsx'],
    ] as [string, RegExp, string | undefined][]) {
      const w = wrap(src, undefined, file);
      expect(w).toMatchObject({ content: src, metadata: false, page: false });
      expect(w.metadataProblem).toMatch(why);
    }
  });

  it('does not add text to variable addresses on a site with Cache Components', async () => {
    expect(await usesCacheComponents(['next.config.ts'], async () => 'export default { cacheComponents: true }')).toBe(true);
    expect(await usesCacheComponents(['next.config.ts'], async () => 'export default { cacheComponents: false }')).toBe(false);
    const w = wrapRoute('export default function P() { return null; }\n', 'app/homes/[slug]/page.tsx', ['homes', '[slug]'], IMPORT, { cacheComponents: true });
    expect(w).toMatchObject({ metadata: true, page: false });
    expect(wrapRoute('export default function P() { return null; }\n', 'app/about/page.tsx', ['about'], IMPORT, { cacheComponents: true }).page).toBe(true);
  });
});

describe('where RankPilot’s files go', () => {
  it('follows the site: src folder, TypeScript or JavaScript', () => {
    expect(siteLayout(['app/page.tsx', 'tsconfig.json'])).toMatchObject({ pagesDir: 'lib/rankpilot/pages/', helperPath: 'lib/rankpilot/apply.tsx', helperSource: SITE_HELPER_TSX });
    expect(siteLayout(['src/app/page.jsx'])).toMatchObject({ pagesDir: 'src/lib/rankpilot/pages/', helperPath: 'src/lib/rankpilot/apply.jsx', helperSource: SITE_HELPER_JSX });
    expect(pageFilePath(siteLayout(['app/page.tsx']), 'https://x.test/homes/Sector-57/')).toBe('lib/rankpilot/pages/homes.sector-57.json');
  });
  it('imports the helper through "@/" only when the folder behind it is certain', () => {
    const root = siteLayout(['app/page.tsx']);
    const src = siteLayout(['src/app/page.tsx']);
    expect(helperImportFor('app/a/page.tsx', 'import x from "@/lib/x";', root, ['lib/x.ts'])).toBe('@/lib/rankpilot/apply');
    expect(helperImportFor('src/app/a/page.tsx', 'import x from "@/lib/x";', src, ['src/lib/x.ts'])).toBe('@/lib/rankpilot/apply');
    expect(helperImportFor('src/app/a/page.tsx', 'import x from "@/src/lib/x";', src, ['src/lib/x.ts'])).toBe('@/src/lib/rankpilot/apply');
    expect(helperImportFor('app/a/page.tsx', 'import x from "@/lib/x";', root, [])).toBe('../../lib/rankpilot/apply');
    expect(helperImportFor('app/page.tsx', '', root, [])).toBe('../lib/rankpilot/apply');
  });
  it('adds the shared files once, and replaces an older helper', async () => {
    const layout = siteLayout(['app/page.tsx']);
    const all = await sharedFiles(layout, ['app/page.tsx'], async () => '');
    expect(all.map((f) => f.path)).toEqual(['lib/rankpilot/apply.tsx', 'lib/rankpilot/pages/_readme.json']);
    const have = all.map((f) => f.path);
    expect(await sharedFiles(layout, have, async () => SITE_HELPER_TSX)).toEqual([]);
    expect((await sharedFiles(layout, have, async () => '// an older helper')).map((f) => f.path)).toEqual(['lib/rankpilot/apply.tsx']);
  });
});

describe('the text of a large pull request', () => {
  it('stays under GitHub’s limit and still names every page', () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({ pageUrl: `https://www.acme.test/homes/u-${i}`, path: `/homes/u-${i}`, changes: [{ changeId: 'C1', type: 'replace_title', before: 'Old', after: `Unit ${i} | Acme` }, { changeId: 'C2', type: 'insert_section', before: null, after: 'word '.repeat(280) }], readBy: null, why: null, file: `lib/rankpilot/pages/homes.u-${i}.json`, unwired: false }));
    const body = pullRequestBody({ repo: 'acme/site', branch: 'b', host: 'acme.test', rows, notIncluded: [], pagesDir: 'lib/rankpilot/pages/', helperPath: null, preview: null, kind: 'rolling' });
    expect(body.length).toBeLessThan(65_536);
    for (const r of rows) expect(body).toContain(`[${r.path}]`);
    expect(body).toMatch(/### \d+ more pages/);
  });
});
