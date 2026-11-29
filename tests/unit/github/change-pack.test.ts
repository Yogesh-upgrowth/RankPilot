import { describe, expect, it } from 'vitest';
import type { ChangeInput } from '../../../src/modules/github/editor/editEngine';
import { RUNTIME_SOURCE, addChange, addImport, hookContent, hookMetadata, importSpecFor, pathKey, syntaxProblem, type OverrideData } from '../../../src/modules/github/editor/overrides';

const change = (over: Partial<ChangeInput> = {}): ChangeInput => ({ changeId: 'CHG-001', type: 'replace_meta_description', before: 'Old text.', after: 'Old text. Extra sentence.', target: null, placement: null, instructions: '', ...over });

describe('overrides data', () => {
  it('keys pages by lower-case path without a trailing slash', () => {
    expect(pathKey('https://www.X.com/A/B/?q=1')).toBe('/a/b');
    expect(pathKey('https://x.com/')).toBe('/');
  });
  it('keeps the generated text live when the new text only adds to the old', () => {
    const d: OverrideData = {};
    expect(addChange(d, '/p', change())).toBeNull();
    expect(d['/p']).toEqual({ descriptionAppend: 'Extra sentence.' });
    expect(addChange(d, '/p', change({ before: 'Other', after: 'A full replacement' }))).toBeNull();
    expect(d['/p']).toEqual({ description: 'A full replacement' });
  });
  it('stores a title, and a section by change id (replacing the same id)', () => {
    const d: OverrideData = {};
    addChange(d, '/p', change({ type: 'replace_title', before: null, after: 'New title' }));
    addChange(d, '/p', change({ type: 'insert_section', changeId: 'CHG-5', after: 'one' }));
    addChange(d, '/p', change({ type: 'insert_section', changeId: 'CHG-5', after: 'two' }));
    // with no title template known, a complete title is shown exactly as written
    expect(d['/p']).toEqual({ titleAbsolute: 'New title', content: [{ id: 'CHG-5', text: 'two' }] });
  });
  it('turns rendered titles back into route titles with the site template ("%s | Brand")', () => {
    const t = (before: string | null, after: string) => {
      const d: OverrideData = {};
      expect(addChange(d, '/p', change({ type: 'replace_title', before, after }), { titleSuffix: ' | HomzRealtor' })).toBeNull();
      return d['/p'];
    };
    // an addition lands after the live route title and before the brand
    expect(t('Sector 21 Gurgaon projects | HomzRealtor', 'Sector 21 Gurgaon projects | Pin Code | HomzRealtor')).toEqual({ titleAppend: '| Pin Code' });
    // a rewrite keeps the brand through the template
    expect(t('Sector 21 Gurgaon projects | HomzRealtor', 'Projects in Sector 21, Gurgaon | HomzRealtor')).toEqual({ title: 'Projects in Sector 21, Gurgaon' });
    // a title without the brand is absolute (the template would add it again)
    expect(t('Sector 21 Gurgaon projects | HomzRealtor', 'Projects in Sector 21, Gurgaon')).toEqual({ titleAbsolute: 'Projects in Sector 21, Gurgaon' });
  });
  it('refuses multi-line or oversized titles and unknown kinds', () => {
    expect(addChange({}, '/p', change({ type: 'replace_title', before: null, after: 'a\nb' }))).toMatch(/one line/);
    expect(addChange({}, '/p', change({ type: 'replace_title', before: null, after: 'x'.repeat(300) }))).toMatch(/too long/);
    expect(addChange({}, '/p', change({ type: 'add_visual_spec' }))).toMatch(/cannot be applied/);
  });
});

const PAGE = `import type { Metadata } from "next";\nimport Link from "next/link";\nimport {\n  a,\n  b,\n} from "@/lib/x";\n\nexport async function generateMetadata({ params }: P): Promise<Metadata> {\n  return { title: "T", alternates: { canonical: "https://x.com/s" } };\n}\n\nconst Page = async ({ params }: P) => {\n  return <main><h1>Hi</h1></main>;\n};\n\nexport default Page;\n`;

describe('route hooks', () => {
  it('wraps generateMetadata, adds the import after the last import, and still parses', async () => {
    const r = hookMetadata(PAGE, '@/lib/rankpilot/overrides');
    if ('error' in r) throw new Error(r.error);
    expect(r.content).toContain('function __rankpilotMetadata(');
    expect(r.content).toContain('export async function generateMetadata(...args');
    expect(r.content).toContain('import { applyRankpilotMetadata } from "@/lib/rankpilot/overrides";');
    expect(r.content.indexOf('applyRankpilotMetadata }')).toBeGreaterThan(r.content.indexOf('from "@/lib/x"'));
    expect(await syntaxProblem('page.tsx', r.content)).toBeNull();
    expect(hookMetadata(r.content, 'x')).toEqual({ content: r.content }); // already hooked: unchanged
  });
  it('wraps a static metadata export', async () => {
    const src = `import type { Metadata } from "next";\nexport const metadata: Metadata = { title: "T", alternates: { canonical: "/about" } };\nexport default function About() { return <p/>; }\n`;
    const r = hookMetadata(src, './o');
    if ('error' in r) throw new Error(r.error);
    expect(r.content).toContain('const __rankpilotMetadata: Metadata =');
    expect(r.content).toContain('export const metadata = applyRankpilotMetadata(__rankpilotMetadata);');
    expect(await syntaxProblem('page.tsx', r.content)).toBeNull();
  });
  it('refuses a route with no canonical, or without a single metadata export', () => {
    expect(hookMetadata('export async function generateMetadata(){ return {}; }', 'x')).toMatchObject({ error: expect.stringMatching(/canonical/) });
    expect(hookMetadata('const canonical = 1;', 'x')).toMatchObject({ error: expect.stringMatching(/No single/) });
    expect(hookMetadata('"use client";\ncanonical', 'x')).toMatchObject({ error: expect.stringMatching(/client component/) });
  });
  it('wraps the default export and builds the path from the route segments', async () => {
    const r = hookContent(PAGE, ['project-listing', '[city]', 'sectors', '[sector]'], '@/lib/rankpilot/overrides', 'page.tsx');
    if ('error' in r) throw new Error(r.error);
    expect(r.content).toContain('const __RankpilotBasePage = Page;');
    expect(r.content).not.toMatch(/^export default Page;/m);
    expect(r.content).toContain('<RankpilotExtra path={`/project-listing/${__params.city}/sectors/${__params.sector}`} />');
    expect(await syntaxProblem('page.tsx', r.content)).toBeNull();
  });
  it('wraps a default function declaration and refuses unsupported shapes', async () => {
    const r = hookContent('export default async function Home() { return <p/>; }\n', [], './o', 'page.tsx');
    if ('error' in r) throw new Error(r.error);
    expect(r.content).toContain('async function __RankpilotBasePage(');
    expect(r.content).toContain('<RankpilotExtra path={`/`} />');
    expect(await syntaxProblem('page.tsx', r.content)).toBeNull();
    expect(hookContent('export default Page;', ['a'], './o', 'page.ts')).toMatchObject({ error: expect.stringMatching(/tsx/) });
    expect(hookContent('const a = 1;', ['a'], './o', 'page.tsx')).toMatchObject({ error: expect.stringMatching(/No single/) });
    expect(hookContent('export default Page;', ['[[...x]]'], './o', 'page.tsx')).toMatchObject({ error: expect.stringMatching(/catch-all/) });
  });
  it('uses the @/ alias when the file already does, else a relative path', () => {
    expect(importSpecFor('app/a/page.tsx', 'import x from "@/lib/y";', 'lib/rankpilot/overrides')).toBe('@/lib/rankpilot/overrides');
    expect(importSpecFor('src/app/a/page.tsx', 'import x from "@/lib/y";', 'src/lib/rankpilot/overrides')).toBe('@/lib/rankpilot/overrides');
    expect(importSpecFor('app/a/page.tsx', 'import x from "./y";', 'lib/rankpilot/overrides')).toBe('../../lib/rankpilot/overrides');
  });
  it('joins a second helper onto the existing import of the same module', () => {
    const a = hookMetadata(PAGE, '@/lib/rankpilot/overrides');
    if ('error' in a) throw new Error(a.error);
    const b = hookContent(a.content, ['s'], '@/lib/rankpilot/overrides', 'page.tsx');
    if ('error' in b) throw new Error(b.error);
    expect(b.content.match(/lib\/rankpilot\/overrides"/g)).toHaveLength(1);
    expect(b.content).toContain('import { applyRankpilotMetadata, RankpilotExtra } from "@/lib/rankpilot/overrides";');
  });
  it('adds an import to a file with no imports', () => {
    expect(addImport('const a = 1;\n', 'import z from "z";')).toBe('import z from "z";\nconst a = 1;\n');
  });
});

describe('runtime helper added to the site', () => {
  it('is valid TSX with the two exports the hooks call', async () => {
    expect(await syntaxProblem('overrides.tsx', RUNTIME_SOURCE)).toBeNull();
    expect(RUNTIME_SOURCE).toContain('export function applyRankpilotMetadata');
    expect(RUNTIME_SOURCE).toContain('export function RankpilotExtra');
  });
  it('really applies an entry: append to the generated description, replace the title, leave other pages alone', async () => {
    // run the helper for real: compile it with the data module stubbed, then call it
    const ts = await import('typescript');
    const js = ts.transpileModule(RUNTIME_SOURCE, { compilerOptions: { jsx: ts.JsxEmit.React, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText;
    const data = { '/s': { descriptionAppend: 'Extra.', title: 'New T' } };
    const mod: { exports: Record<string, any> } = { exports: {} };
    new Function('require', 'module', 'exports', js)((id: string) => (id === './overrides.json' ? { default: data, __esModule: true } : id === 'react' ? { createElement: () => null, Fragment: 'f' } : {}), mod, mod.exports);
    const apply = mod.exports.applyRankpilotMetadata as (m: any) => any;
    const hit = apply({ title: 'T', description: 'Base.', alternates: { canonical: 'https://x.com/S/' }, openGraph: { title: 'T', description: 'Base.' } });
    expect(hit).toMatchObject({ title: 'New T', description: 'Base. Extra.', openGraph: { title: 'New T', description: 'Base. Extra.' } });
    const miss = { title: 'T', alternates: { canonical: 'https://x.com/other' } };
    expect(apply(miss)).toBe(miss);
  });
});
