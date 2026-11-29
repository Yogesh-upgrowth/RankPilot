import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { config } from '../../../src/config';
import type { LLMProvider } from '../../../src/modules/content-generation/providers/interfaces';
import { applyOps, CODE_EDITS_OFF, editPage, refuseEdit, type ChangeInput, type EditOp } from '../../../src/modules/github/editor/editEngine';
import { locatePages, matchRoute, relatedFiles, routeSegments } from '../../../src/modules/github/editor/locate';

describe('finding the file that renders a URL', () => {
  it('reads routes from app/ and pages/, ignoring groups, slots, api and _app', () => {
    expect(routeSegments('app/project-listing/[city]/sectors/[sector]/page.tsx')).toEqual(['project-listing', '[city]', 'sectors', '[sector]']);
    expect(routeSegments('src/app/(marketing)/about/page.jsx')).toEqual(['about']);
    expect(routeSegments('app/page.tsx')).toEqual([]);
    expect(routeSegments('pages/blog/index.tsx')).toEqual(['blog']);
    expect(routeSegments('pages/api/x.ts')).toBeNull();
    expect(routeSegments('pages/_app.tsx')).toBeNull();
    expect(routeSegments('app/components/Card.tsx')).toBeNull();
  });

  it('prefers static segments and rejects routes of the wrong length', () => {
    expect(matchRoute(['a', '[x]'], ['a', 'b'])).toEqual({ score: 9, dynamic: true });
    expect(matchRoute(['a', 'b'], ['a', 'b'])).toEqual({ score: 20, dynamic: false });
    expect(matchRoute(['a'], ['a', 'b'])).toBeNull();
    expect(matchRoute(['[...rest]'], ['a', 'b'])?.dynamic).toBe(true);
  });

  it('picks the sector route for a sector URL and the static route when one exists', () => {
    const paths = ['app/project-listing/[city]/[slug]/page.tsx', 'app/project-listing/[city]/sectors/[sector]/page.tsx', 'app/project-listing/[city]/sectors/sector-21/page.tsx', 'app/layout.tsx'];
    const c = locatePages(paths, 'https://www.homzrealtor.com/project-listing/gurgaon/sectors/sector-21');
    expect(c[0]).toMatchObject({ file: 'app/project-listing/[city]/sectors/sector-21/page.tsx', dynamic: true });
    expect(c[1]).toMatchObject({ file: 'app/project-listing/[city]/sectors/[sector]/page.tsx', dynamic: true });
    expect(locatePages(paths, 'https://x.com/nothing/here')).toEqual([]);
  });

  it('follows only imports that look like titles, metadata or opening content', () => {
    const src = [
      "import { sectorGuideDescription } from '@/lib/seo/pageTitles';",
      "import { Masthead } from './SectorMasthead';",
      "import { Button } from '@/components/ui/button';",
      "import x from 'react';",
    ].join('\n');
    const paths = ['lib/seo/pageTitles.ts', 'app/p/SectorMasthead.tsx', 'components/ui/button.tsx'];
    expect(relatedFiles(src, 'app/p/page.tsx', paths)).toEqual(['lib/seo/pageTitles.ts', 'app/p/SectorMasthead.tsx']);
  });
});

const TITLE: ChangeInput = { changeId: 'CHG-001', type: 'replace_title', before: 'Old title', after: 'New title for sector 21', target: null, placement: null, instructions: 'Replace the title' };
const FILE = "export const metadata = {\n  title: 'Old title',\n  description: 'Desc',\n};\nexport default function P() { return <h1>Hi</h1>; }\n";
const op = (over: Partial<EditOp> = {}): EditOp => ({ changeId: 'CHG-001', file: 'app/page.tsx', search: "title: 'Old title',", replace: "title: 'New title for sector 21',", ...over });

describe('edit safety checks', () => {
  it('accepts an exact, unique, balanced edit that contains the new text', () => {
    expect(refuseEdit(op(), TITLE, FILE, false)).toBeNull();
  });
  it('refuses text that is missing, ambiguous or unchanged', () => {
    expect(refuseEdit(op({ search: 'nope nope' }), TITLE, FILE, false)).toMatch(/not found/);
    expect(refuseEdit(op({ search: 'ee' }), TITLE, 'eeee', false)).toMatch(/more than once/);
    expect(refuseEdit(op({ replace: "title: 'Old title'," }), TITLE, FILE, false)).toMatch(/nothing/);
  });
  it('refuses an edit that does not carry the new text exactly', () => {
    expect(refuseEdit(op({ replace: "title: 'A reworded title'," }), TITLE, FILE, false)).toMatch(/exactly as written/);
  });
  it('refuses edits that add imports, scripts, new URLs or unbalanced code', () => {
    expect(refuseEdit(op({ replace: "title: 'New title for sector 21', x: require('fs')," }), TITLE, FILE, false)).toMatch(/not plain content/);
    expect(refuseEdit(op({ replace: "title: 'New title for sector 21', u: 'https://evil.example/x'," }), TITLE, FILE, false)).toMatch(/URL/);
    expect(refuseEdit(op({ replace: "title: 'New title for sector 21', {" }), TITLE, FILE, false)).toMatch(/unbalance/);
  });
  it('on a dynamic route, refuses insertions and text that is not literally this page', () => {
    const ins: ChangeInput = { ...TITLE, type: 'insert_section', before: null, after: 'Sector 21 pin code line' };
    expect(refuseEdit(op({ replace: 'x Sector 21 pin code line' }), ins, FILE, true)).toMatch(/dynamic route/);
    expect(refuseEdit(op({ search: "description: 'Desc',", replace: "description: 'Desc', // New title for sector 21" }), TITLE, FILE, true)).toMatch(/comes from data/);
    expect(refuseEdit(op(), TITLE, FILE, true)).toBeNull();
  });
  it('checks an inserted section by its words, not its markup', () => {
    const ins: ChangeInput = { ...TITLE, type: 'insert_section', before: null, after: 'Sector 21 pin code: 122016.' };
    expect(refuseEdit(op({ search: '<h1>Hi</h1>', replace: '<h1>Hi</h1><p>Sector 21 pin code: 122016.</p>' }), ins, FILE, false)).toBeNull();
    expect(refuseEdit(op({ search: '<h1>Hi</h1>', replace: '<h1>Hi</h1><p>Something else entirely</p>' }), ins, FILE, false)).toMatch(/not fully present/);
  });
});

describe('applying edits', () => {
  it('applies in order and reports each result', () => {
    const contents = new Map([['app/page.tsx', FILE]]);
    const r = applyOps(contents, [
      { op: op(), change: TITLE, dynamic: false },
      { op: op({ changeId: 'CHG-002', search: 'gone' }), change: { ...TITLE, changeId: 'CHG-002' }, dynamic: false },
    ]);
    expect(r.results.map((x) => x.status)).toEqual(['applied', 'skipped']);
    expect(r.changed.get('app/page.tsx')).toContain("title: 'New title for sector 21',");
    expect(r.changed.get('app/page.tsx')).toContain("description: 'Desc'");
    expect(contents.get('app/page.tsx')).toBe(FILE);
  });
  it('treats $ in replacement text literally', () => {
    const change = { ...TITLE, changeId: 'C', after: 'New title for sector 21' };
    const r = applyOps(new Map([['f', 'a "X" b']]), [{ op: { changeId: 'C', file: 'f', search: '"X"', replace: '"$& $1 New title for sector 21"' }, change, dynamic: false }]);
    expect(r.changed.get('f')).toBe('a "$& $1 New title for sector 21" b');
  });
});

const fakeProvider = (data: unknown, synthetic = false): LLMProvider =>
  ({ name: 'groq', model: 'm', synthetic, generateStructuredOutput: async () => ({ data, provider: 'groq', model: 'm', usage: { inputTokens: 10, outputTokens: 5 }, fromCache: false }) }) as unknown as LLMProvider;

describe('editPage', () => {
  const paths = ['app/page.tsx', 'app/other/page.tsx'];
  const readFile = async () => FILE;
  // these cases exercise the AI editor, which the data policy keeps off by default (it reads your source files)
  const savedPolicy = config.privacy.aiCodeEdits;
  beforeAll(() => { config.privacy.aiCodeEdits = true; });
  afterAll(() => { config.privacy.aiCodeEdits = savedPolicy; });
  it('never shows source code to the AI provider while AI_CODE_EDITS is off', async () => {
    config.privacy.aiCodeEdits = false;
    let called = false, read = 0;
    const spy = { name: 'groq', model: 'm', synthetic: false, generateStructuredOutput: async () => { called = true; return {}; } } as unknown as LLMProvider;
    try {
      const r = await editPage({ pageUrl: 'https://x.com/', changes: [TITLE], paths, readFile: async () => { read++; return FILE; }, provider: spy });
      expect(called).toBe(false);
      expect(read).toBe(0);
      expect(r.files).toEqual([]);
      expect(r.results[0]).toMatchObject({ status: 'skipped', reason: CODE_EDITS_OFF });
    } finally {
      config.privacy.aiCodeEdits = true;
    }
  });
  it('skips every change when no file matches the URL', async () => {
    const r = await editPage({ pageUrl: 'https://x.com/missing', changes: [TITLE], paths, readFile, provider: fakeProvider({ edits: [], skipped: [] }) });
    expect(r.results[0]).toMatchObject({ status: 'skipped' });
    expect(r.files).toEqual([]);
  });
  it('returns edited files and per-change results from a valid model answer', async () => {
    const r = await editPage({ pageUrl: 'https://x.com/', changes: [TITLE, { ...TITLE, changeId: 'CHG-002' }], paths, readFile, provider: fakeProvider({ edits: [op()], skipped: [{ changeId: 'CHG-002', reason: 'text comes from data' }] }) });
    expect(r.results).toEqual([{ changeId: 'CHG-001', status: 'applied', file: 'app/page.tsx' }, { changeId: 'CHG-002', status: 'skipped', reason: 'text comes from data' }]);
    expect(r.files).toHaveLength(1);
    expect(r.files[0]!.content).toContain('New title for sector 21');
    expect(r.ai).toMatchObject({ provider: 'groq', inputTokens: 10 });
  });
  it('refuses a mock provider and survives a failing model', async () => {
    const mock = await editPage({ pageUrl: 'https://x.com/', changes: [TITLE], paths, readFile, provider: fakeProvider({}, true) });
    expect(mock.results[0]!.reason).toMatch(/mock/);
    const broken = { name: 'groq', model: 'm', synthetic: false, generateStructuredOutput: async () => { throw new Error('boom'); } } as unknown as LLMProvider;
    const r = await editPage({ pageUrl: 'https://x.com/', changes: [TITLE], paths, readFile, provider: broken });
    expect(r.results[0]).toMatchObject({ status: 'skipped' });
    expect(r.files).toEqual([]);
  });
});
