import { describe, expect, it } from 'vitest';
import { selectPages } from '../../../src/modules/seo-auditor/services/pageSelection';
import { summarizeSite, type PageOutcome } from '../../../src/modules/seo-auditor/services/siteSummary';
import { getKnowledgeBase } from '../../../src/modules/seo-auditor/knowledge';

const kb = getKnowledgeBase();

describe('selectPages', () => {
  const start = 'https://example.com/';
  const cands = [
    'https://example.com/blog/a', 'https://example.com/blog/b', 'https://example.com/blog/c/deep/page',
    'https://example.com/products/x', 'https://example.com/products/y',
    'https://example.com/about', 'https://example.com/contact',
    'https://example.com/hi/about',
  ];

  it('always starts with the starting URL and spreads the rest across sections', () => {
    const picked = selectPages(start, cands, 5);
    expect(picked[0]).toBe('https://example.com/');
    expect(picked.length).toBe(5);
    const sections = picked.slice(1).map((u) => new URL(u).pathname.split('/')[1]);
    expect(new Set(sections).size).toBe(4); // four different sections, not four blog posts
  });

  it('is deterministic and prefers shallow pages within a section', () => {
    expect(selectPages(start, cands, 5)).toEqual(selectPages(start, [...cands].reverse(), 5));
    const blog = selectPages(start, cands, 10).filter((u) => u.includes('/blog/'));
    expect(blog[0]).not.toContain('/deep/');
    expect(blog.indexOf('https://example.com/blog/c/deep/page')).toBe(blog.length - 1);
  });

  it('drops other hosts, non-page files, utility pages, tracking variants and duplicates', () => {
    const picked = selectPages(start, [
      'https://other.com/page', 'https://example.com/file.pdf', 'https://example.com/logo.png', 'https://example.com/sitemap.xml',
      'https://example.com/login', 'https://example.com/cart/items', 'https://example.com/wp-admin/x', 'https://example.com/search',
      'https://example.com/feed', 'https://example.com/good?utm_source=x', 'https://example.com/good', 'https://example.com/good/',
      'https://www.example.com/www-variant', 'https://sub.example.com/other-subdomain', 'ftp://example.com/x',
    ], 10);
    expect(picked).toEqual(['https://example.com/', 'https://example.com/good', 'https://www.example.com/www-variant']);
  });

  it('never repeats the starting URL and returns fewer pages when the site has fewer', () => {
    expect(selectPages('https://example.com/about', ['https://example.com/about', 'https://example.com/about/'], 5)).toEqual(['https://example.com/about']);
    expect(selectPages(start, [], 5)).toEqual(['https://example.com/']);
    expect(selectPages(start, cands, 1)).toEqual(['https://example.com/']);
  });
});

// ---------------------------------------------------------------------------------------------- summarizeSite
type R = { ruleId: string; status: string; severity: string; name?: string };
function page(url: string, o: { seo?: number | null; aio?: number | null; title?: string; desc?: string; h1?: string; canonical?: string | null; http?: number; results?: R[]; status?: PageOutcome['status'] } = {}): PageOutcome {
  const results = (o.results ?? []).map((r) => ({ ruleId: r.ruleId, ruleName: r.name ?? r.ruleId, status: r.status, severity: r.severity, recommendation: 'fix it', source: { id: 's', title: 't', url: 'https://developers.google.com/search/docs', section: 'x' } }));
  const seo = o.seo === undefined ? 90 : o.seo;
  return {
    auditId: url, url, status: o.status ?? 'completed',
    report: {
      overview: { overallSeoScore: seo, aioReadinessScore: o.aio ?? 90, overallRating: 'good', finalUrl: url, pageTitle: o.title ?? null, httpStatus: o.http ?? 200, coveragePct: 88 },
      coverage: { failed: results.filter((r) => r.status === 'failed').length, warning: results.filter((r) => r.status === 'warning').length },
      scores: { overall: { note: 'No score: too little evidence.' } },
      ruleResults: results,
      extracted: { seo: { title: o.title ?? null, metaDescription: o.desc ?? null, canonical: o.canonical ?? null }, headings: { items: o.h1 ? [{ level: 1, text: o.h1 }] : [] } },
    } as never,
  };
}

describe('summarizeSite', () => {
  it('averages only scored pages, shows lowest/highest, and does not count an unscorable page as zero', () => {
    const s = summarizeSite([page('https://x.com/a', { seo: 100 }), page('https://x.com/b', { seo: 80 }), page('https://x.com/c', { seo: null })], kb);
    expect(s.averageSeoScore).toBe(90);
    expect(s.pagesScored).toBe(2);
    expect(s.lowest).toMatchObject({ url: 'https://x.com/b', seoScore: 80 });
    expect(s.highest).toMatchObject({ url: 'https://x.com/a', seoScore: 100 });
    expect(s.spread).toBe(20);
    expect(s.notes.join(' ')).toMatch(/could not be scored.*not counted as zero/);
    expect(s.rows.find((r) => r.url.endsWith('/c'))!.note).toMatch(/too little evidence/);
  });

  it('keeps one weak page visible beside a flattering average', () => {
    const s = summarizeSite([page('https://x.com/a', { seo: 98 }), page('https://x.com/b', { seo: 97 }), page('https://x.com/c', { seo: 96 }), page('https://x.com/d', { seo: 40 })], kb);
    expect(s.averageSeoScore).toBe(82.8);
    expect(s.lowest!.seoScore).toBe(40);
    expect(s.weakest[0]!.url).toBe('https://x.com/d');
  });

  it('reports a failed audit with its reason and returns nulls when nothing was scored', () => {
    const s = summarizeSite([{ auditId: 'x', url: 'https://x.com/a', status: 'failed', error: { message: 'The page did not respond in time.' } }], kb);
    expect(s.averageSeoScore).toBeNull();
    expect(s.pagesFailed).toBe(1);
    expect(s.rows[0]!.note).toBe('The page did not respond in time.');
  });

  it('finds issues that repeat across pages, ordered by weight, ignoring informational and single-page issues', () => {
    const s = summarizeSite([
      page('https://x.com/a', { results: [{ ruleId: 'ONP-005', status: 'warning', severity: 'low' }, { ruleId: 'ONP-009', status: 'failed', severity: 'medium' }, { ruleId: 'SD-001', status: 'warning', severity: 'informational' }] }),
      page('https://x.com/b', { results: [{ ruleId: 'ONP-005', status: 'warning', severity: 'low' }, { ruleId: 'ONP-009', status: 'warning', severity: 'medium' }, { ruleId: 'SD-001', status: 'warning', severity: 'informational' }, { ruleId: 'TECH-006', status: 'warning', severity: 'low' }] }),
    ], kb);
    expect(s.repeatedIssues.map((i) => i.ruleId)).toEqual(['ONP-009', 'ONP-005']);
    expect(s.repeatedIssues[0]).toMatchObject({ status: 'failed', pages: 2, of: 2 });
  });

  it('flags duplicate titles, descriptions, headings and a shared canonical, without touching scores', () => {
    const s = summarizeSite([
      page('https://x.com/a', { title: 'Our Services', desc: 'Same description here', h1: 'Welcome', canonical: 'https://x.com/' }),
      page('https://x.com/b', { title: 'our  services', desc: 'Same description here', h1: 'Welcome', canonical: 'https://x.com/' }),
      page('https://x.com/c', { title: 'Contact', desc: 'Different', h1: 'Contact us', canonical: 'https://x.com/c' }),
    ], kb);
    expect(s.crossPage.map((f) => f.id).sort()).toEqual(['duplicate_h1', 'duplicate_meta_description', 'duplicate_title', 'shared_canonical']);
    const t = s.crossPage.find((f) => f.id === 'duplicate_title')!;
    expect(t.urls).toEqual(['https://x.com/a', 'https://x.com/b']);
    expect(t.source.url).toMatch(/^https:\/\/developers\.google\.com\//);
    expect(s.averageSeoScore).toBe(90);
  });

  it('does not compare error pages for duplicates, and warns when the sample is tiny', () => {
    const s = summarizeSite([page('https://x.com/a', { title: 'Not found', http: 404 }), page('https://x.com/b', { title: 'Not found', http: 404 })], kb);
    expect(s.crossPage).toEqual([]);
    expect(s.notes.join(' ')).toMatch(/Fewer than 3 pages/);
  });
});
