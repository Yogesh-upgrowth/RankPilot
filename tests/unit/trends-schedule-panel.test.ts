import fs from 'node:fs';
import path from 'node:path';
import { JSDOM } from 'jsdom';
import { describe, expect, it } from 'vitest';

/** The "Automatic schedule" card on the Trends page, run in a DOM with the real shell helpers and a fake server. */
const read = (f: string) => fs.readFileSync(path.join(process.cwd(), 'public/analyze', f), 'utf8');

type Call = { path: string; method: string; body: unknown };

async function mount(server: (c: Call) => unknown) {
  const dom = new JSDOM('<!doctype html><body><div id="trends-body"></div></body>', { runScripts: 'outside-only', url: 'http://localhost/' });
  const w = dom.window as unknown as Record<string, any>;
  const calls: Call[] = [];
  const shell = read('shell.js').match(/function h\(tag, attrs\) \{[\s\S]*?\n {2}function clear\(el\) \{[^\n]*\}/)![0];
  w.eval(`window.__h = (function(){ ${shell}; return { h: h, clear: clear }; })()`);
  let siteCb: (() => void) | null = null;
  let routeCb: ((v: string) => void) | null = null;
  w.RP = {
    h: w.__h.h, clear: w.__h.clear, num: (n: number) => String(n), site: () => 'sc-domain:homzrealtor.com',
    onSite: (f: () => void) => void (siteCb = f), onRoute: (f: (v: string) => void) => void (routeCb = f), go: () => undefined,
    api: (p: string, method?: string, body?: unknown) => {
      const c = { path: p, method: method ?? 'GET', body };
      calls.push(c);
      try {
        return Promise.resolve(server(c));
      } catch (e) {
        return Promise.reject(e);
      }
    },
  };
  w.eval(read('trends.js'));
  routeCb!('trends');
  const settle = () => new Promise((r) => setTimeout(r, 30));
  await settle();
  return { w, doc: dom.window.document, calls, settle, siteCb: () => siteCb };
}

const REPOS = { repos: [{ installationId: 7, fullName: 'acme/homz-realtor', private: true }] };
const state = (over: Record<string, unknown> = {}) => ({ schedule: null, guidePrs: [], last: null, next: [{ keyword: 'flats in gurgaon', volume: 9000 }, { keyword: 'sector 56 gurgaon', volume: 5000 }], ...over });

describe('Automatic schedule card', () => {
  it('shows the next keywords from the upload when nothing is set up', async () => {
    const m = await mount((c) => (c.path.startsWith('/api/v1/github/repos') ? REPOS : c.path.startsWith('/api/v1/trends/schedule') ? state() : {}));
    const text = m.doc.body.textContent!;
    expect(text).toContain('Automatic schedule');
    expect(text).toContain('Not set up yet');
    expect(text).toContain('flats in gurgaon (9000), sector 56 gurgaon (5000)');
    expect(m.calls.some((c) => c.path === '/api/v1/trends/schedule?siteUrl=sc-domain%3Ahomzrealtor.com')).toBe(true);
  });

  it('Save sends the site, repo and limits, then the switch; the last run is listed', async () => {
    let saved: any = null;
    const m = await mount((c) => {
      if (c.path.startsWith('/api/v1/github/repos')) return REPOS;
      if (c.method === 'PUT') return (saved = c.body);
      if (c.path.endsWith('/enable')) return { ...saved, enabled: (c.body as any).enabled };
      if (c.path.startsWith('/api/v1/trends/schedule'))
        return state({ schedule: saved && { ...saved, enabled: true }, last: { at: '2026-12-20T08:00:00Z', status: 'ran', note: '2 topics: 1 changed existing pages, 1 new page, 0 failed.', result: { items: [{ keyword: 'flats in gurgaon', mode: 'new', note: 'A new page was written' }] } } });
      return {};
    });
    (m.doc.getElementById('sched-on') as HTMLInputElement).checked = true;
    const save = [...m.doc.querySelectorAll('button')].find((b) => b.textContent === 'Save')!;
    save.click();
    await m.settle();
    expect(saved).toMatchObject({ siteUrl: 'sc-domain:homzrealtor.com', installationId: 7, repo: 'acme/homz-realtor', count: 3, everyHours: 4, maxOpenPrs: 5 });
    expect(m.calls.find((c) => c.path.endsWith('/enable'))!.body).toEqual({ enabled: true });
    const text = m.doc.body.textContent!;
    expect(text).toContain('On: acme/homz-realtor, 3 keywords every 4 hours');
    expect(text).toContain('Last run');
    expect(text).toContain('A new page was written');
  });

  it('Run now saves, runs one round and shows the outcome; a server error is shown, not thrown', async () => {
    let fail = false;
    const m = await mount((c) => {
      if (c.path.startsWith('/api/v1/github/repos')) return REPOS;
      if (c.path.endsWith('/schedule/run')) {
        if (fail) throw new Error('boom');
        return { status: 'skipped', note: '5 pull requests are still open', keywords: [] };
      }
      return c.method === 'PUT' ? c.body : state();
    });
    const run = () => [...m.doc.querySelectorAll('button')].find((b) => /Run now|Running/.test(b.textContent!))!;
    run().click();
    await m.settle();
    expect(m.doc.body.textContent).toContain('skipped: 5 pull requests are still open');
    fail = true;
    run().click();
    await m.settle();
    expect(m.doc.body.textContent).toContain('boom');
  });
});
