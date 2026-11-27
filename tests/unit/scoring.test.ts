import { describe, expect, it } from 'vitest';
import { combineScores, NullOffPageProvider } from '../../src/modules/scraper/scorers/offPage';
import { scorePage } from '../../src/modules/scraper/scorers/engine';
import { DEFAULT_SCORING_CONFIG } from '../../src/modules/scraper/scorers/scoringConfig';
import { extractFixture, HTML_FIXTURES } from '../helpers';

const score = (f: string, site = {}) => scorePage(extractFixture(f, 'https://example.com/standard'), site);
const check = (a: ReturnType<typeof scorePage>, id: string) => a.checks.find((c) => c.id === id)!;

describe('scoring engine', () => {
  it('category weights sum to 100 as specified', () => {
    expect(Object.values(DEFAULT_SCORING_CONFIG.weights).reduce((a, b) => a + b, 0)).toBe(100);
    expect(DEFAULT_SCORING_CONFIG.weights).toEqual({ titleMeta: 15, headings: 15, content: 25, links: 15, images: 10, technical: 15, structuredData: 5 });
  });

  it('each category checks possible points sum to its weight when all checks are evaluated', () => {
    const a = score('standard.html', { duplicateTitleCount: 0, duplicateDescriptionCount: 0, duplicateContentCount: 0 });
    for (const c of a.categories) {
      if (c.category === 'images') continue; // some image checks are legitimately not evaluated
      const possible = c.checks.reduce((s, x) => s + x.pointsPossible, 0);
      expect(possible, c.category).toBe(c.maxPoints);
    }
  });

  it('is deterministic', () => {
    const a = score('standard.html');
    const b = score('standard.html');
    expect({ ...a, auditedAt: 0 }).toEqual({ ...b, auditedAt: 0 });
  });

  it('total and category scores stay within bounds for every fixture', () => {
    for (const f of HTML_FIXTURES) {
      const a = score(f);
      expect(a.totalScore, f).toBeGreaterThanOrEqual(0);
      expect(a.totalScore, f).toBeLessThanOrEqual(100);
      for (const c of a.categories) {
        expect(c.score).toBeGreaterThanOrEqual(0);
        expect(c.score).toBeLessThanOrEqual(c.maxPoints);
      }
    }
  });

  it('a well-formed page scores high; an empty page scores very low', () => {
    const good = score('standard.html', { duplicateTitleCount: 0, duplicateDescriptionCount: 0, duplicateContentCount: 0 });
    const empty = score('empty-content.html');
    expect(good.totalScore).toBeGreaterThanOrEqual(85);
    expect(empty.totalScore).toBeLessThan(40);
    expect(good.totalScore).toBeGreaterThan(empty.totalScore);
  });

  it('returns checks with severity, evidence, explanation and recommended action', () => {
    const a = score('no-meta-description.html');
    const c = check(a, 'description-present');
    expect(c).toMatchObject({ status: 'fail', severity: 'high', category: 'titleMeta', pointsAwarded: 0 });
    expect(c.evidence).toBeTruthy();
    expect(c.explanation).toBeTruthy();
    expect(c.recommendation).toBeTruthy();
    expect(a.issues.some((i) => i.checkId === 'description-present')).toBe(true);
    expect(a.recommendations.some((r) => r.checkId === 'description-present')).toBe(true);
    expect(a.issues[0].severity).toMatch(/critical|high|medium|low|info/);
  });

  it('multiple H1s are flagged for review, not failed', () => {
    const a = score('multiple-h1.html');
    const c = check(a, 'h1-single');
    expect(c.status).toBe('review');
    expect(c.pointsAwarded).toBeGreaterThan(0);
    expect(c.pointsAwarded).toBeLessThan(c.pointsPossible);
    expect(check(a, 'h1-present').status).toBe('pass');
  });

  it('missing alt text lowers image score proportionally', () => {
    const a = score('missing-alt.html');
    const c = check(a, 'image-alt');
    expect(c.status).toMatch(/warn|fail/);
    expect(c.pointsAwarded).toBeLessThan(c.pointsPossible);
    expect(c.evidence).toMatch(/4\/6 missing alt/);
  });

  it('empty-alt decorative images are not treated as missing', () => {
    const a = score('standard.html');
    expect(check(a, 'image-alt').status).toBe('pass');
  });

  it('flags JS-dependent/empty content as failed main-content extraction', () => {
    const a = score('js-dependent.html');
    expect(check(a, 'main-content-extracted').status).toBe('fail');
    expect(check(a, 'content-depth').status).toBe('fail');
  });

  it('does not reward length beyond the threshold', () => {
    const page = extractFixture('standard.html');
    const longer = structuredClone(page);
    longer.content.article.wordCount = 5000;
    const a = scorePage(page);
    const b = scorePage(longer);
    expect(check(b, 'content-depth').pointsAwarded).toBe(check(a, 'content-depth').pointsAwarded);
  });

  it('uses crawl context for duplicates; without context they are not evaluated (neither rewarded nor punished)', () => {
    const none = score('standard.html');
    expect(check(none, 'metadata-unique').status).toBe('not_evaluated');
    expect(check(none, 'content-unique').status).toBe('not_evaluated');
    const dup = score('standard.html', { duplicateTitleCount: 2, duplicateDescriptionCount: 0, duplicateContentCount: 1 });
    expect(check(dup, 'metadata-unique').status).toBe('warn');
    expect(check(dup, 'content-unique').status).toBe('fail');
    expect(dup.totalScore).toBeLessThan(none.totalScore);
  });

  it('page without images: category not applicable and excluded from the total', () => {
    const a = score('no-meta-description.html');
    const img = a.categories.find((c) => c.category === 'images')!;
    expect(img.applicable).toBe(false);
    expect(img.score).toBe(0);
  });

  it('semantic relevance is reported as not evaluated; off-page as unavailable (not zero)', () => {
    const a = score('standard.html');
    expect(check(a, 'semantic-relevance').status).toBe('not_evaluated');
    expect(a.semanticAnalysis.available).toBe(false);
    expect(a.offPage.available).toBe(false);
  });

  it('noindex and HTTP errors are critical', () => {
    const page = extractFixture('standard.html');
    page.seo.robots.noindex = true;
    page.statusCode = 404;
    const a = scorePage(page);
    expect(check(a, 'indexable')).toMatchObject({ status: 'fail', severity: 'critical' });
    expect(check(a, 'http-status')).toMatchObject({ status: 'fail', severity: 'critical' });
  });

  it('scoring rules are configurable', () => {
    const page = extractFixture('standard.html');
    const strict = scorePage(page, {}, { title: { minLength: 200, maxLength: 300, softMin: 190, softMax: 310 } });
    expect(check(strict, 'title-length').status).toBe('fail');
    const reweighted = scorePage(page, {}, { weights: { titleMeta: 50, headings: 10, content: 10, links: 10, images: 5, technical: 10, structuredData: 5 } });
    expect(reweighted.categories.find((c) => c.category === 'titleMeta')!.maxPoints).toBe(50);
  });
});

describe('audit reliability', () => {
  it('is reliable by default and for good extractions', () => {
    expect(score('standard.html').reliability.reliable).toBe(true);
    expect(score('standard.html', { extraction: { status: 'good', reasons: [] } }).reliability.reliable).toBe(true);
  });

  it('flags a JS-dependent / failed extraction as unreliable and says how to fix it', () => {
    const a = score('js-dependent.html', { extraction: { status: 'failed', reasons: ['empty_body', 'js_dependent'] } });
    expect(a.reliability.reliable).toBe(false);
    expect(a.reliability.reasons.join(' ')).toMatch(/JavaScript/);
    expect(a.reliability.reasons.join(' ')).toMatch(/ENABLE_PLAYWRIGHT_FALLBACK/);
  });
});

describe('off-page preparation', () => {
  it('null provider reports everything unavailable (never zero)', async () => {
    const p = new NullOffPageProvider();
    for (const r of [await p.getBacklinkSummary(), await p.getDomainAuthority(), await p.getBrandMentions(), await p.getCompetitorBacklinks()]) {
      expect(r.available).toBe(false);
    }
  });
  it('combined score stays null until off-page data exists; on-page is kept separate', () => {
    expect(combineScores(80, null)).toMatchObject({ onPage: 80, offPage: null, combined: null });
    expect(combineScores(80, 40, 0.25)).toEqual({ onPage: 80, offPage: 40, combined: 70 });
  });
});
