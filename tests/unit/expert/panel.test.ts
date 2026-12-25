import fs from 'node:fs';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';
import { ROWS, VIEW } from '../../expert-view';

/** The expert's section of the start page, run in a DOM with the real shell helpers and a fake server. */
const read = (f: string) => fs.readFileSync(path.join(process.cwd(), 'public/analyze', f), 'utf8');

async function mount(view: (n: number) => unknown) {
  const dom = new JSDOM('<!doctype html><body><div id="expert-body"></div></body>', { runScripts: 'outside-only', url: 'http://localhost/' });
  const w = dom.window as unknown as Record<string, any>;
  const calls: string[] = [];
  let views = 0;
  const shell = read('shell.js').match(/function h\(tag, attrs\) \{[\s\S]*?\n {2}function clear\(el\) \{[^\n]*\}/)![0];
  w.eval(`window.__h = (function(){ ${shell}; return { h: h, clear: clear }; })()`);
  w.RP = {
    h: w.__h.h, clear: w.__h.clear, num: (n: number) => n.toLocaleString('en-US'), plural: (n: number, a: string, b: string) => `${n} ${n === 1 ? a : b}`, when: () => 'today',
    onSite: (f: (s: string) => void) => f('sc-domain:acme.test'), onRoute: (f: (v: string) => void) => f('home'),
    api: (p: string, method = 'GET') => {
      calls.push(`${method} ${p}`);
      if (p.startsWith('/api/v1/expert/pages')) return Promise.resolve({ rows: p.includes('verdict=fix') ? ROWS.filter((r) => r.verdict === 'fix') : ROWS, total: p.includes('verdict=fix') ? 1 : 812 });
      return Promise.resolve(p.startsWith('/api/v1/expert?') ? view(++views) : { jobId: '1', created: true });
    },
  };
  w.eval(read('expert.js'));
  const settle = () => new Promise((r) => setTimeout(r, 30));
  await settle();
  const button = (text: string) => [...dom.window.document.querySelectorAll('button')].find((b) => b.textContent!.startsWith(text))!;
  return { doc: dom.window.document, calls, settle, button, text: () => dom.window.document.body.textContent! };
}

describe("the expert's findings on the start page", () => {
  it('opens with the state of the site, then what only a person can do, then every page with its reason', async () => {
    const m = await mount(() => VIEW);
    expect(m.doc.querySelector('h1')!.textContent).toBe('Acme');
    const text = m.text();
    const order = ['Google shows the whole site almost not at all since 14 December', 'What only you can do', 'Manual actions, Security issues and Removals', 'How RankPilot sees this business', 'It makes and sells wooden lamps.', 'page 3 or further', 'Works best here: Repairs (40 clicks from 900 views)', 'Searches that bring customers', '“wooden floor lamp” and searches like it (8% of the views): about to choose a lamp', 'Searches that bring views and no customers', '“watt chart” (50% of the views)', 'Every page, and what happens with it', 'What the changes did', 'Who ranks above you, and why', 'AI search', 'Also found'].map((t) => text.indexOf(t));
    expect(order.every((x) => x >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(m.doc.querySelectorAll('#expert-body [aria-label="Pages and their verdicts"] tbody tr')).toHaveLength(4);
    expect(text).toContain('Showing 4 of 812 pages');
    expect(text).toContain('Google read the page and decided not to keep it.');
    expect(text).toContain('Waits for you to merge it, since 24 Dec 2026.');
    expect(text).toContain('After 7 days: Better. Clicks rose from 4 to 11');
    expect(text).toContain('A price or data table (8 of 9)');
    expect(text).toContain('Shut out by robots.txt: Perplexity.');
    expect(text).not.toMatch(/undefined|\[object|NaN/);
  });

  it('shows one kind of page at a press, and says which kind is on', async () => {
    const m = await mount(() => VIEW);
    m.button('Needs a developer').click();
    await m.settle();
    expect(m.calls.at(-1)).toBe('GET /api/v1/expert/pages?siteUrl=sc-domain%3Aacme.test&page=1&verdict=fix');
    expect(m.button('Needs a developer').getAttribute('aria-pressed')).toBe('true');
    expect(m.button('All pages').getAttribute('aria-pressed')).toBe('false');
    expect(m.text()).toContain('Showing 1 of 1 page,');
  });

  it('a site nobody studied yet offers the study; while it runs, the step is named', async () => {
    const m = await mount((n) => (n === 1 ? { siteUrl: 'x', study: null } : { ...VIEW, study: { ...VIEW.study, stage: 'competitors' } }));
    expect(m.text()).toContain('says for every single page what it needs');
    m.button('Study this website').click();
    await new Promise((r) => setTimeout(r, 1600));
    expect(m.calls).toContain('POST /api/v1/expert/study');
    expect(m.text()).toContain('Step 4 of 7: looking at the pages that rank above yours.');
    expect((m.button('Studying') as HTMLButtonElement).disabled).toBe(true);
  });
});
