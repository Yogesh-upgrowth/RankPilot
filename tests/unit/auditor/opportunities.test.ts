import { describe, expect, it } from 'vitest';
import { articleHtml, evaluate } from '../../auditor-helpers';
import { buildPageOpportunities } from '../../../src/modules/seo-auditor/report/opportunities';
import { buildSiteOpportunities } from '../../../src/modules/seo-auditor/services/siteOpportunities';
import type { RuleResult, SeoAuditReport } from '../../../src/modules/seo-auditor/types';

const rr = (ruleId: string, status: RuleResult['status'], extra: Partial<RuleResult> = {}) => ({ ruleId, status, reason: 'r', severity: 'medium', ...extra }) as RuleResult;

describe('page opportunities', () => {
  it('gives a clean page a to-do list: target query and Search Console, high impact first', () => {
    const { results } = evaluate(articleHtml());
    const o = buildPageOpportunities(results, { wordCount: 900, hasKeyword: false, indexable: true });
    expect(o.map((x) => x.id)).toEqual(expect.arrayContaining(['target-query', 'search-console']));
    expect(o.every((x, i) => i === 0 || ['high', 'medium', 'low'].indexOf(x.impact) >= ['high', 'medium', 'low'].indexOf(o[i - 1]!.impact))).toBe(true);
    expect(o.find((x) => x.id === 'target-query')!.kind).toBe('needs_data');
  });

  it('does not ask for a target query when one was supplied, and points to indexing when the page is not indexable', () => {
    const results = [rr('CQ-001', 'passed')];
    const o = buildPageOpportunities(results, { wordCount: 900, hasKeyword: true, indexable: false });
    expect(o.some((x) => x.id === 'target-query')).toBe(false);
    expect(o.find((x) => x.id === 'search-console')!.title).toMatch(/not indexed/);
  });

  it('notes optional structured-data gaps and short-but-passing content, never as failures', () => {
    const results = [rr('SD-005', 'passed', { reason: 'All required properties are present. Some optional (recommended) ones are absent: Organization (email).' }), rr('CQ-001', 'passed')];
    const o = buildPageOpportunities(results, { wordCount: 120, hasKeyword: true, indexable: true });
    expect(o.find((x) => x.id === 'optional-structured-data')!.kind).toBe('optional');
    expect(o.find((x) => x.id === 'content-depth')!.impact).toBe('medium');
    expect(buildPageOpportunities([rr('CQ-001', 'warning')], { wordCount: 60, hasKeyword: true, indexable: true }).some((x) => x.id === 'content-depth')).toBe(false); // already a finding
  });
});

describe('site opportunities', () => {
  const page = (path: string, o: { words?: number; links?: string[]; rules?: RuleResult[] } = {}) => ({
    url: `https://example.test${path}`,
    report: {
      ruleResults: o.rules ?? [],
      extracted: { mainContent: { wordCount: o.words ?? 800 }, links: { items: (o.links ?? []).map((href) => ({ href, anchorText: 'x', isInternal: true, rel: [] })) } },
    } as unknown as SeoAuditReport,
  });
  const src = { id: 's', title: 't', url: 'https://developers.google.com/', section: 's' };

  it('lists indexing blockers first, then near-duplicates, thin pages and broken links, each with its pages', () => {
    const pages = [
      page('/', { links: ['/a', '/b', '/c', '/d'] }),
      page('/a', { rules: [rr('TECH-003', 'failed')] }),
      page('/b', { words: 60 }),
      page('/c', { rules: [rr('LNK-004', 'warning')] }),
      page('/d'),
    ];
    const cross = [{ id: 'near_duplicate_content' as const, severity: 'high' as const, value: '2 pages, at least 70% shared text', urls: ['https://example.test/c', 'https://example.test/d'], explanation: 'x', source: src }];
    const o = buildSiteOpportunities(pages, cross);
    const ids = o.map((x) => x.id);
    expect(ids[0]).toBe('indexing-blockers');
    expect(ids).toEqual(expect.arrayContaining(['near-duplicate-content', 'thin-pages', 'broken-links', 'search-console']));
    expect(o.find((x) => x.id === 'thin-pages')!.urls).toEqual(['https://example.test/b']);
    expect(o.find((x) => x.id === 'indexing-blockers')!.urls).toEqual(['https://example.test/a']);
    expect(o.find((x) => x.id === 'search-console')!.kind).toBe('needs_data');
  });

  it('finds pages that no other audited page links to, only with enough pages in the sample', () => {
    const pages = [page('/', { links: ['/a', '/b', '/c'] }), page('/a'), page('/b'), page('/c'), page('/orphan')];
    const w = buildSiteOpportunities(pages, []).find((x) => x.id === 'weakly-linked')!;
    expect(w.urls).toEqual(['https://example.test/orphan']);
    expect(w.kind).toBe('optional');
    expect(buildSiteOpportunities(pages.slice(0, 3), []).some((x) => x.id === 'weakly-linked')).toBe(false);
  });

  it('names a shared canonical as a high-impact fix and combines duplicate titles into one item', () => {
    const cross = [
      { id: 'shared_canonical' as const, severity: 'high' as const, value: 'https://example.test/', urls: ['https://example.test/a', 'https://example.test/b'], explanation: 'x', source: src },
      { id: 'duplicate_title' as const, severity: 'medium' as const, value: 't', urls: ['https://example.test/a', 'https://example.test/b'], explanation: 'x', source: src },
      { id: 'duplicate_h1' as const, severity: 'low' as const, value: 'h', urls: ['https://example.test/b', 'https://example.test/c'], explanation: 'x', source: src },
    ];
    const o = buildSiteOpportunities([page('/a'), page('/b'), page('/c')], cross);
    expect(o.find((x) => x.id === 'shared-canonical')!.impact).toBe('high');
    expect(o.find((x) => x.id === 'unique-titles')!.urls).toHaveLength(3);
  });
});
