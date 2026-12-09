import { describe, expect, it } from 'vitest';
import { batchSize, compare, coverage, mainQuery, pageName, statusOf, templateLabel, topShare, type PageFeatures } from '../../../src/modules/campaigns/engine';

const f = (o: Partial<PageFeatures>): PageFeatures => ({ url: 'https://x.test/a', words: 300, faq: false, questions: 0, tables: 0, images: 2, h2: 2, internalLinks: 10, breadcrumb: false, reviews: false, title: '', description: '', ...o });

describe('names', () => {
  it('turns URL groups and pages into words', () => {
    expect(templateLabel('/buy-property/gurgaon/*')).toBe('Buy Property · Gurgaon');
    expect(templateLabel('/*')).toBe('Home and top-level pages');
    expect(pageName('https://homzrealtor.com/buy-property/gurgaon/sector-57')).toBe('Sector 57');
    expect(pageName('https://homzrealtor.com/projects/3-bhk-flats')).toBe('3 BHK Flats');
    expect(pageName('https://homzrealtor.com/')).toBe('Home page');
  });

  it('says whether Google has a page from its inventory bucket', () => {
    expect(statusOf('A')).toBe('in');
    expect(statusOf('B')).toBe('in');
    expect(statusOf('C')).toBe('out');
    expect(statusOf('D')).toBe('out');
    expect(statusOf('unknown')).toBe('unchecked');
    expect(statusOf(undefined)).toBe('unchecked');
  });
});

describe('main search of a page', () => {
  it('uses the Search Console query with the most impressions', () => {
    expect(mainQuery('https://h.test/buy-property/gurgaon/sector-57', [{ query: 'sector 57 flats', impressions: 40 }, { query: 'sector 57 gurgaon', impressions: 90 }])).toEqual({ query: 'sector 57 gurgaon', from: 'search_console' });
  });
  it('otherwise guesses from the address, and says so', () => {
    expect(mainQuery('https://h.test/buy-property/gurgaon/sector-57', [])).toEqual({ query: 'property for sale in sector 57 gurgaon', from: 'address' });
    expect(mainQuery('https://h.test/rent/noida/sector-62', null)).toEqual({ query: 'property for rent in sector 62 noida', from: 'address' });
  });
});

describe('comparison with the top pages', () => {
  it('lists what two or more of the top pages have and we lack, switched on, with the figure behind each', () => {
    const us = f({ url: 'https://ours.test/p', words: 250, tables: 0, title: 'Sector 57' });
    const them = [
      f({ url: 'https://a.test/1', words: 900, tables: 1, faq: true, questions: 5, title: 'Flats in Sector 57 Gurgaon for sale' }),
      f({ url: 'https://b.test/2', words: 800, tables: 2, title: 'Sector 57 Gurgaon property' }),
      f({ url: 'https://c.test/3', words: 260 }),
    ];
    const ideas = compare('sector 57 gurgaon', us, them);
    const byId = Object.fromEntries(ideas.map((i) => [i.id, i]));
    expect(byId.depth).toMatchObject({ on: true, us: 'no', changeType: 'insert_section' });
    expect(byId.depth!.have.map((h) => h.has)).toEqual(['yes', 'yes', 'no']);
    expect(byId.depth!.have[0]!.detail).toBe('900 words');
    expect(byId.table).toMatchObject({ on: true, changeType: 'add_table' });
    expect(byId.faq).toMatchObject({ on: false }); // only one of three has it: listed, not switched on
    expect(byId.title).toMatchObject({ on: true, changeType: 'replace_title' });
    expect(byId.breadcrumb).toBeUndefined(); // nobody has it
  });

  it('leaves out what we already have, and works when our page could not be read', () => {
    const ideas = compare('x', f({ tables: 3 }), [f({ tables: 1 }), f({ tables: 1 })]);
    expect(ideas.find((i) => i.id === 'table')).toBeUndefined();
    const unread = compare('x', null, [f({ tables: 1 }), f({ tables: 1 })]);
    expect(unread.find((i) => i.id === 'table')).toMatchObject({ us: 'no', usDetail: 'not read', on: true });
    expect(compare('x', null, [])).toEqual([]);
  });

  it('measures how much of a search a text covers', () => {
    expect(coverage('flats in sector 57 gurgaon', 'Sector 57 Gurgaon flats for sale')).toBe(1);
    expect(coverage('flats in sector 57 gurgaon', 'Gurgaon homes')).toBeCloseTo(0.25);
  });
});

describe('who holds the top 3', () => {
  it('counts each site once per search, top 3 and top 10, and marks ours', () => {
    const s = topShare(
      [
        { results: [{ position: 1, domain: 'www.a.test' }, { position: 2, domain: 'a.test' }, { position: 3, domain: 'b.test' }, { position: 7, domain: 'ours.test' }] },
        { results: [{ position: 1, domain: 'b.test' }, { position: 4, domain: 'a.test' }, { position: 11, domain: 'c.test' }] },
      ],
      'ours.test',
    );
    expect(s).toEqual([
      { domain: 'b.test', top3: 2, top10: 2, ours: false },
      { domain: 'a.test', top3: 1, top10: 2, ours: false },
      { domain: 'ours.test', top3: 0, top10: 1, ours: true },
    ]);
  });
});

it('drafts small batches when AI writes', () => {
  expect(batchSize(true, 5)).toBe(5);
  expect(batchSize(false, 5)).toBe(20);
});
