import { describe, expect, it } from 'vitest';
import { articleHtml, evaluate } from '../../auditor-helpers';
import { buildRankingReadiness } from '../../../src/modules/seo-auditor/report/rankingDrivers';
import { nearDuplicateClusters, shingles } from '../../../src/modules/seo-auditor/services/contentSimilarity';

const words = (n: number, seed: string) => Array.from({ length: n }, (_, i) => `${seed}${i}`).join(' ');

describe('ranking drivers', () => {
  it('lists the drivers the audit cannot see, with what each needs', () => {
    const { results } = evaluate(articleHtml());
    const r = buildRankingReadiness(results, {});
    const by = (id: string) => r.drivers.find((d) => d.id === id)!;
    expect(r.totalCount).toBe(10);
    expect(by('indexability').status).toBe('assessed');
    for (const id of ['competitors', 'authority', 'search_console']) expect(by(id).status).toBe('not_assessed');
    expect(by('authority').whatItTakes).toMatch(/Not built yet/);
    expect(by('competitors').whatItTakes).toMatch(/competitor analysis/);
    expect(by('search_console').whatItTakes).toMatch(/Connect Google Search Console/);
    expect(by('content_quality').status).not.toBe('assessed');
    expect(by('content_quality').whatItTakes).toMatch(/AI/);
    expect(by('page_experience').whatItTakes).toMatch(/PAGESPEED_API_KEY/);
    expect(r.summary).toMatch(/does not mean a high ranking/);
    expect(r.assessedCount).toBeLessThan(r.totalCount);
  });

  it('asks for a keyword when search intent could not be assessed', () => {
    const { results } = evaluate(articleHtml());
    const without = buildRankingReadiness(results, {}).drivers.find((d) => d.id === 'search_intent')!;
    expect(without.status).toBe('not_assessed');
    expect(without.whatItTakes).toMatch(/target keyword/);
  });

  it('counts the issues found inside an assessed driver', () => {
    const { results } = evaluate(articleHtml().replace(/<meta name="description"[^>]*>/, ''));
    const onPage = buildRankingReadiness(results, {}).drivers.find((d) => d.id === 'on_page')!;
    expect(onPage.issuesFound).toBeGreaterThan(0);
  });
});

describe('near-duplicate content across pages', () => {
  const shared = words(300, 'shared');
  it('groups pages whose body text largely repeats', () => {
    const pages = [
      { url: 'https://example.test/a', text: `${words(30, 'aa')} ${shared}` },
      { url: 'https://example.test/b', text: `${words(30, 'bb')} ${shared}` },
      { url: 'https://example.test/c', text: `${words(30, 'cc')} ${shared}` },
      { url: 'https://example.test/other', text: words(320, 'different') },
    ];
    const clusters = nearDuplicateClusters(pages);
    expect(clusters).toHaveLength(1);
    expect(clusters[0]!.urls.sort()).toEqual(['https://example.test/a', 'https://example.test/b', 'https://example.test/c']);
    expect(clusters[0]!.minLinkedSimilarity).toBeGreaterThan(0.8);
  });

  it('does not group unrelated pages or pages with too little text', () => {
    expect(nearDuplicateClusters([{ url: 'a', text: words(300, 'x') }, { url: 'b', text: words(300, 'y') }])).toEqual([]);
    expect(nearDuplicateClusters([{ url: 'a', text: 'short text here' }, { url: 'b', text: 'short text here' }])).toEqual([]);
  });

  it('ignores punctuation and case when comparing', () => {
    expect([...shingles('Hello, World! One two three four.')]).toEqual(['hello world one two three', 'world one two three four']);
  });
});
