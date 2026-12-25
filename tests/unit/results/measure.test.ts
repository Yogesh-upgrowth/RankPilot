import { describe, expect, it } from 'vitest';
import { pooled, readResult, sum, type Counts } from '../../../src/modules/results/engine/measure';

const c = (clicks: number, impressions: number): Counts => ({ clicks, impressions, position: 8 });
const read = (before: Counts, after: Counts, cb?: Counts, ca?: Counts) => readResult({ days: 28, before, after, comparison: cb && ca ? { pages: 40, before: cb, after: ca } : null });

describe('reading a result', () => {
  it('says there is too little data instead of guessing', () => {
    const r = read(c(1, 30), c(3, 40), c(500, 9000), c(500, 9000));
    expect(r.verdict).toBe('too_little_data');
    expect(r.text).toMatch(/too little to say/);
  });
  it('a rise the whole site shared is not credited to the change', () => {
    expect(read(c(100, 5000), c(200, 10000), c(1000, 50000), c(2000, 100000)).verdict).toBe('no_clear_change');
  });
  it('holding steady while similar pages lost half is a gain, and the text says why', () => {
    const r = read(c(200, 8000), c(200, 8000), c(2000, 90000), c(1000, 45000));
    expect(r.verdict).toBe('better');
    expect(r.expected).toEqual({ clicks: 100, impressions: 4000 });
    expect(r.text).toMatch(/moved -50% in the same days, so about 100 clicks were expected/);
  });
  it('calls a clear loss worse', () => {
    expect(read(c(200, 8000), c(80, 8000), c(2000, 90000), c(2000, 90000)).verdict).toBe('worse');
  });
  it('does not call a small wobble anything', () => {
    expect(read(c(30, 900), c(40, 900), c(2000, 90000), c(2000, 90000)).verdict).toBe('no_clear_change');
  });
  it('uses views when there are too few clicks', () => {
    const r = read(c(1, 500), c(2, 2000), c(5, 4000), c(5, 4000));
    expect(r).toMatchObject({ metric: 'impressions', verdict: 'better' });
    expect(r.text).toMatch(/clearly more views/);
  });
  it('without comparable pages it says that something else can be the reason', () => {
    const r = read(c(100, 5000), c(300, 9000));
    expect(r.expected).toBeNull();
    expect(r.text).toMatch(/no similar unchanged pages.*Google update can be the reason/);
  });
  it('handles a site that fell to nothing without dividing by zero', () => {
    const r = read(c(50, 3000), c(0, 0), c(400, 30000), c(0, 0));
    expect(r.verdict).toBe('no_clear_change');
    expect(Number.isFinite(r.expected!.clicks)).toBe(true);
  });
});

describe('all changed pages together', () => {
  const one = (b: number, a: number) => read(c(b, b * 40), c(a, a * 40), c(2000, 80000), c(2000, 80000));
  it('finds an effect no single page has enough clicks to show', () => {
    const each = Array.from({ length: 12 }, () => one(12, 20));
    expect(new Set(each.map((r) => r.verdict))).toEqual(new Set(['no_clear_change']));
    expect(pooled(each)).toMatchObject({ verdict: 'better', before: { clicks: 144 }, after: { clicks: 240 } });
    expect(pooled(each)!.text).toMatch(/^The 12 changed pages together went from 144 to 240 clicks/);
  });
  it('is nothing without readings', () => {
    expect(pooled([])).toBeNull();
  });
  it('weights positions by views', () => {
    expect(sum([{ clicks: 1, impressions: 100, position: 10 }, { clicks: 1, impressions: 300, position: 2 }]).position).toBe(4);
    expect(sum([]).position).toBeNull();
  });
});
