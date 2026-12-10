import { describe, expect, it } from 'vitest';
import { pickToRead, winnerProfile } from '../../../src/modules/serp-snapshots/pages';
import type { PageFeatures } from '../../../src/modules/campaigns/engine';

const f = (o: Partial<PageFeatures>): PageFeatures => ({ url: 'https://x.test/a', words: 300, faq: false, questions: 0, tables: 0, images: 2, h2: 2, internalLinks: 10, breadcrumb: false, reviews: false, title: '', description: '', ...o });
const r = (position: number, domain: string) => ({ position, url: `https://${domain}/p${position}`, domain });

describe('which results get read', () => {
  it('skips our own site and takes one page per site, best first', () => {
    const out = pickToRead([r(4, 'c.test'), r(1, 'www.homzrealtor.com'), r(2, 'a.test'), r(3, 'a.test'), r(5, 'blog.homzrealtor.com'), r(6, 'd.test')], 'homzrealtor.com', 10);
    expect(out.map((x) => x.position)).toEqual([2, 4, 6]);
  });
  it('stops at the number asked for', () => {
    expect(pickToRead([r(1, 'a.test'), r(2, 'b.test'), r(3, 'c.test')], null, 2)).toHaveLength(2);
  });
});

describe('what the winners share', () => {
  it('gives medians and shares as whole numbers', () => {
    const p = winnerProfile([f({ words: 1000, faq: true, tables: 1 }), f({ words: 600 }), f({ words: 800, faq: true, breadcrumb: true }), f({ words: 400, reviews: true })]);
    expect(p.pages).toBe(4);
    expect(p.medianWords).toBe(700);
    expect(p.shareWithFaq).toBe(50);
    expect(p.shareWithTables).toBe(25);
    expect(p.shareWithBreadcrumb).toBe(25);
    expect(p.shareWithReviews).toBe(25);
  });
  it('does not divide by zero with no pages', () => {
    expect(winnerProfile([])).toMatchObject({ pages: 0, medianWords: 0, shareWithFaq: 0 });
  });
});
