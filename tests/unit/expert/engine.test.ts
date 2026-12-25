import { describe, expect, it } from 'vitest';
import { ctrCurve, isBrand, missingTopics, pageDemand, splits, topicKey } from '../../../src/modules/expert/engine/demand';
import { answeredWords, searchGroups, standing, valueOf, weigher } from '../../../src/modules/expert/engine/value';
import { crawlPulse, partOf, shutPages } from '../../../src/modules/expert/engine/access';
import { factsOf, hash, namer, spellings, subjectName, twins, visibleText } from '../../../src/modules/expert/engine/facts';
import { rankingUpdates, readHealth, type Day } from '../../../src/modules/expert/engine/health';
import { inOrder, judge, type PageInput } from '../../../src/modules/expert/engine/judge';
import { focusRecommendations } from '../../../src/modules/autopilot/services/trendRecs';
import { identityProblem } from '../../../src/modules/verification/identity';

const usual = ctrCurve([]);
const q = (query: string, impressions: number, clicks: number, position: number) => ({ query, impressions, clicks, position });
const row = (query: string, page: string, impressions: number, clicks: number, position: number) => ({ ...q(query, impressions, clicks, position), page });
const page = (over: Partial<PageInput> = {}, queries: ReturnType<typeof q>[] = []): PageInput => {
  const impressions = queries.reduce((t, x) => t + x.impressions, 0);
  const position = impressions ? queries.reduce((t, x) => t + x.position * x.impressions, 0) / impressions : null;
  return {
    url: 'https://shop.test/bikes/heron', type: '/bikes/*', name: 'Heron gravel bike', inSitemap: true, gone: false,
    clicks: queries.reduce((t, x) => t + x.clicks, 0), impressions, position, days: 90,
    demand: pageDemand(queries, usual, 'shop.test', 90), usualCtr: usual(position ?? 50),
    google: { asked: true, indexed: true, state: 'Submitted and indexed', fetch: 'SUCCESSFUL', canonical: null, lastVisit: null },
    read: null, work: null, split: null, wanted: [], askedFor: false, missing: [], typeClicks: 4, potential: 0, ...over,
  };
};
const read = (over: object = {}) => ({ at: '2026-12-01', status: 200, finalUrl: 'https://shop.test/bikes/heron', title: 'Heron', h1: 'Heron', words: 600, tables: 0, questions: 2, noindex: false, canonical: null, twin: null, linksIn: 9, answerGaps: [], ...over });

describe('one verdict for every page, with a reason and a next step', () => {
  const cases: [string, PageInput, string, string, RegExp][] = [
    ['waits in a pull request', page({ work: { status: 'in_pr', pr: 7, since: new Date('2026-12-01'), until: null } }), 'working', 'you', /waited in pull request #7 since 2026-12-01/],
    ['is being measured', page({ work: { status: 'live', pr: 7, since: new Date('2026-12-01'), until: new Date('2026-12-29') } }), 'working', 'nobody', /would hide what the change did/],
    ['answers with an error', page({ read: read({ status: 404 }) }), 'fix', 'developer', /error \(404\)/],
    ['is listed but moved', page({ read: read({ finalUrl: 'https://shop.test/bikes' }) }), 'fix', 'developer', /sends visitors to/],
    ['asks to be shown and hidden at once', page({ read: read({ noindex: true }) }), 'fix', 'developer', /noindex/],
    ['is hidden on purpose', page({ inSitemap: false, read: read({ noindex: true }) }), 'off', 'nobody', /on purpose/],
    ['is a copy for Google', page({ google: { asked: true, indexed: false, state: 'Duplicate, Google chose different canonical than user', fetch: null, canonical: 'https://shop.test/bikes/egret', lastVisit: null } }), 'merge', 'rankpilot', /copy of https:\/\/shop\.test\/bikes\/egret/],
    ['competes with a stronger page', page({ split: { query: 'gravel bike', main: 'https://shop.test/bikes', others: ['https://shop.test/bikes/heron'], impressions: 400 } }, [q('gravel bike', 150, 1, 14)]), 'merge', 'rankpilot', /competes with https:\/\/shop\.test\/bikes/],
    ['was read and refused', page({ google: { asked: true, indexed: false, state: 'Crawled - currently not indexed', fetch: null, canonical: null, lastVisit: null }, read: read({ words: 90, linksIn: 1 }) }), 'not_in_google', 'rankpilot', /decided not to keep it.*only 90 words.*only 1 page of the site links to it/],
    ['was not asked about yet', page({ google: { asked: false, indexed: null, state: null, fetch: null, canonical: null, lastVisit: null } }), 'unseen', 'rankpilot', /has not been asked/],
    ['only brings people who look something up', page({}, [q('tyre size chart', 5000, 3, 3)]), 'answered', 'nobody', /only look something up \(“tyre size chart”\).*answer on its own results page/],
    ['wins', page({}, [q('heron gravel bike', 1000, 200, 1.4)]), 'winning', 'nobody', /gets the clicks it should/],
    ['is seen but not clicked', page({}, [q('gravel bike for commuting', 2000, 40, 5)]), 'click', 'rankpilot', /do not click/],
    ['is close', page({ missing: ['a table of sizes (3 of 3 pages above have it)'] }, [q('gravel bike', 900, 25, 8)]), 'improve', 'rankpilot', /Close to the clicks.*“gravel bike”/],
    ['is far down', page({}, [q('gravel bike', 300, 0, 34)]), 'grow', 'rankpilot', /far down/],
    ['could be found', page({ wanted: ['heron bike review'] }), 'grow', 'rankpilot', /people do search for it: “heron bike review”/],
    ['has no searches', page({ askedFor: true }), 'quiet', 'nobody', /no searches for its subject/],
    ['was not looked into yet', page(), 'quiet', 'rankpilot', /has not looked up yet whether people search/],
    ['weighs the site down', page({ askedFor: true, read: read({ words: 60 }) }), 'thin', 'developer', /only 60 words of its own.*lower how Google rates the whole site/],
    ['is a further page of a list', page({ url: 'https://shop.test/bikes/page/3' }, [q('gravel bikes', 300, 0, 30)]), 'off', 'nobody', /further page of a list/],
    ['was taken down on purpose', page({ inSitemap: false, read: read({ status: 410 }) }), 'off', 'nobody', /taken down \(410\)/],
  ];
  it.each(cases)('a page that %s', (_what, input, verdict, who, why) => {
    const j = judge(input);
    expect(j).toMatchObject({ verdict, who });
    expect(j.why).toMatch(why);
    expect(j.next.length).toBeGreaterThan(10);
    expect(`${j.why} ${j.next}`).not.toMatch(/undefined|NaN|null/);
  });

  it('tells the writer the search, the missing parts and the questions of that very page', () => {
    const j = judge(cases[13]![1]);
    expect(j.focus).toMatchObject({ query: 'gravel bike', add: ['a table of sizes (3 of 3 pages above have it)'], linkTo: null });
    expect(j.next).toContain('a table of sizes');
    expect(judge(cases[7]![1]).focus).toMatchObject({ query: null, linkTo: 'https://shop.test/bikes' });
  });

  it('puts what is worth the most to the business first, not what is seen the most', () => {
    const near = judge(cases[13]![1]);
    const far = judge(cases[14]![1]);
    expect(near.gain).toBeGreaterThan(far.gain);
    expect(far.gain).toBeGreaterThan(0);
    expect(inOrder([{ url: 'b', impressions: 1, gain: 1, value: 1 }, { url: 'a', impressions: 1, gain: 1, value: 1 }, { url: 'seen', impressions: 9000, gain: 5, value: 0 }, { url: 'c', impressions: 9, gain: 3, value: 6 }]).map((p) => p.url)).toEqual(['c', 'a', 'b', 'seen']);
  });
});

describe('what people search', () => {
  it('learns how many clicks a position brings here, once there is enough to learn from', () => {
    expect(usual(1)).toBeCloseTo(0.28);
    const here = ctrCurve([q('x', 50_000, 4000, 1)]);
    expect(here(1)).toBeLessThan(0.1);
    expect(here(2)).toBeLessThanOrEqual(here(1));
    expect(usual(4.5)).toBeGreaterThan(usual(5));
    // searches Google answers itself say nothing about the others
    expect(ctrCurve([q('pin code', 50_000, 20, 1)])(1)).toBeCloseTo(0.28);
  });
  it('knows searches Google answers itself, by their words, and never blames the words of the business', () => {
    const rows = [q('tyre chart of heronville', 900, 0, 4), q('heronville tyre chart', 800, 1, 5), q('heronville bike', 600, 0, 34), q('heron bike', 1500, 0, 6), q('buy heron saddle', 2000, 0, 5)];
    // "heronville" is only seen with the chart or far down; "bike" is what the shop lives from; who wants to buy is never given up
    expect(answeredWords(rows, 'Heron: bikes made in Leeds')).toEqual([{ word: 'tyre chart', impressions: 1700, clicks: 1 }]);
  });
  it('weighs a search by what it brings the business: the same look-up is nothing to one and everything to another', () => {
    const agent = weigher({ about: 'Flats and plots for sale and rent in Leeds', ratings: [], answered: ['tyre chart'] });
    expect(['leeds zip code', '20 acres to square feet', 'tyre chart 28', 'leeds park', 'how to sell a flat', 'best flats in leeds', 'flats in leeds price'].map(agent)).toEqual([0, 0, 0, 1, 0.5, 1.5, 2]);
    expect(weigher({ about: 'Every zip code of England', ratings: [], answered: [] })('leeds zip code')).toBe(1);
    // what the analysis of this business says counts more than plain rules, except that nobody writes off a buyer
    const rated = weigher({ about: 'Flats in Leeds', ratings: [{ words: 'leed park', value: 0 }, { words: 'stamp duty', value: 3 }, { words: 'mill', value: 1 }], answered: [] });
    expect(['leeds park opening', 'stamp duty', 'mill road', 'mill road flats price'].map(rated)).toEqual([0, 2, 0.5, 1]);
    expect([0, 0.5, 1, 1.5, 2].map(valueOf)).toEqual([0, 1, 2, 2, 3]);
  });
  it('a page is worked on for the searches that bring customers, however few they are', () => {
    const weigh = weigher({ about: 'Flats in Leeds', ratings: [], answered: [] });
    const d = pageDemand([q('mill road zip code', 5000, 2, 9), q('flats mill road price', 40, 0, 14), q('ls1 4ab', 300, 0, 9)], usual, 'x.test', 90, weigh);
    expect(d).toMatchObject({ main: { query: 'flats mill road price' }, lookup: 'mill road zip code' });
    expect(d.worth).toHaveLength(1);
    expect(d.value).toBeCloseTo(d.gain * 2);
  });
  it('says where the site stands for its customers, which decides what kind of work helps', () => {
    const at = (position: number, n: number) => Array.from({ length: n }, (_, i) => q(`bike ${position} model ${i}`, 10, 0, position));
    const all = () => 1;
    expect(standing([...at(2, 5), ...at(30, 20)], all, 'x.test')).toMatchObject({ searches: 25, top: 0.2, further: 0.8, text: expect.stringMatching(/^For 80% .* page 3 or further\. New titles do not change that/) });
    expect(standing([...at(6, 20), ...at(30, 5)], all, 'x.test')!.text).toMatch(/on the first page already/);
    expect(standing([...at(14, 20), ...at(30, 5)], all, 'x.test')!.text).toMatch(/on page 2: the closest gains/);
    expect(standing(at(5, 10), all, 'x.test')).toBeNull();
  });
  it('groups what a site is found for, so the business can be thought through as a whole', () => {
    const g = searchGroups([q('heron pin code', 900, 1, 4), q('pin code 122001', 500, 0, 4), q('gravel bike hire', 300, 9, 4), q('gravel bike', 200, 4, 8), q('egret', 90, 4, 8)]);
    expect(g.map((x) => [x.words, x.impressions])).toEqual([['pin code', 1400], ['gravel bike', 500], ['egret', 90]]);
    expect(g[0]!.examples).toEqual(['heron pin code', 'pin code 122001']);
  });
  it('finds pages that compete, and topics without a page', () => {
    const rows = [row('brake pads', '/a', 200, 3, 9), row('brake pads', '/b', 180, 1, 11), row('e-bike hire leeds', '/a', 120, 0, 41), row('hire e bike leeds', '/a', 60, 0, 44), row('acmebikes login', '/c', 300, 100, 30)];
    expect(splits(rows, 'x.test')).toEqual([{ query: 'brake pads', main: '/a', others: ['/b'], impressions: 380 }]);
    expect(missingTopics(rows, (query) => /brake/.test(query), 'acmebikes.test')).toEqual([expect.objectContaining({ topic: 'e-bike hire leeds', impressions: 180, searches: ['e-bike hire leeds', 'hire e bike leeds'] })]);
    expect(topicKey('flats in sector 65')).toBe(topicKey('Sector 65 flat'));
  });
  it('a common word as a name is no brand search', () => {
    expect(isBrand('homzrealtor sector 65', 'www.homzrealtor.com')).toBe(true);
    expect(isBrand('road bikes', 'bikes.test')).toBe(false);
    expect(isBrand('bikes uk', 'bikes.test')).toBe(true);
  });
});

describe('the site as a whole', () => {
  const days = (values: number[]): Day[] => values.map((impressions, i) => ({ date: new Date(Date.UTC(2026, 10, 1) + i * 86_400_000).toISOString().slice(0, 10), clicks: 0, impressions }));
  const feed = [
    { service_name: 'Ranking', external_desc: 'January 2027 core update', begin: '2026-12-16T18:00:00+00:00', updates: [{ text: 'Preannounced the January 2027 core update, which focuses on content.' }] },
    { service_name: 'Ranking', external_desc: 'December 2026 core update', begin: '2026-11-24T15:02:00+00:00', end: '2026-12-18T10:10:00+00:00', updates: [{ text: 'The rollout was complete.' }, { text: 'Released the December 2026 core update on December 2, 2026. This applies to all.' }, { text: 'Preannounced the December 2026 core update.' }] },
    { service_name: 'Crawling', external_desc: 'x', updates: [] },
  ];
  it('sees a collapse, its first day, and the Google update around it; an announced update is not a released one', () => {
    const updates = rankingUpdates(feed);
    expect(updates).toMatchObject([{ name: 'January 2027 core update', from: null }, { name: 'December 2026 core update', from: '2026-12-02T00:00:00.000Z' }]);
    const h = readHealth(days([...Array(43).fill(4000), 90, 60, 40, 39, 41, 39, 38, 40]), updates);
    expect(h).toMatchObject({ state: 'collapsed', since: '2026-12-14', before: 4000, now: 39, updates: [{ name: 'December 2026 core update' }], announced: [{ name: 'January 2027 core update' }] });
  });
  it('a weekend, a slow day or a new site is no collapse', () => {
    expect(readHealth(days(Array.from({ length: 60 }, (_, i) => (i % 7 > 4 ? 700 : 1000)))).state).toBe('ok');
    expect(readHealth(days([...Array(50).fill(1000), 100, 1000, 1000])).state).toBe('ok');
    expect(readHealth(days(Array(12).fill(1000))).state).toBe('unknown');
    expect(readHealth(days(Array.from({ length: 60 }, (_, i) => i * 10))).state).toBe('ok');
  });
});

describe('reading a page', () => {
  const html = (body: string, head = '') => `<html><head><title>Heron gravel bike | Shop</title>${head}</head><body><nav><a href="/bikes">Bikes</a></nav><main><h1>Heron gravel bike</h1>${body}</main><footer>Terms</footer></body></html>`;
  const long = (extra: string) => `<p>The Heron gravel bike is a light bike for rough roads, made of steel, with room for wide tyres and bags. ${extra}</p><h2>Which size fits me?</h2>${'<p>Every frame is measured by hand before it leaves the workshop in Leeds, and comes with a note about its geometry and paint.</p>'.repeat(4)}`;
  it('takes the title, the words, the links and what an answer engine misses', () => {
    const f = factsOf(html(long('')), 'https://www.shop.test/bikes/heron');
    expect(f).toMatchObject({ title: 'Heron gravel bike | Shop', h1: 'Heron gravel bike', noindex: false, questions: 1, answerGaps: [] });
    expect(f.links).toHaveLength(1);
    expect(factsOf('<html><body><div id="root"></div></body></html>', 'https://shop.test/').answerGaps[0]).toMatch(/without JavaScript/);
    expect(factsOf(html(long(''), '<meta name="robots" content="noindex,follow">'), 'https://shop.test/').noindex).toBe(true);
    expect(factsOf(html(long('')), 'https://shop.test/', 'noindex').noindex).toBe(true);
  });
  it('finds pages that say almost the same', () => {
    const many = '<p>'.concat(Array.from({ length: 300 }, (_, i) => `word${i % 97} sentence${i}`).join(' '), '</p>');
    const sim = (extra: string) => factsOf(html(many + extra), 'https://shop.test/x').sim;
    const t = twins([{ url: 'a', sim: sim('<p>Leeds</p>') }, { url: 'b', sim: sim('<p>York</p>') }, { url: 'c', sim: factsOf(html(long('A page of its own.')), 'https://shop.test/x').sim }, { url: 'd', sim: null }]);
    expect([...t]).toEqual([['b', 'a']]);
  });
});

describe('pages that talk about another page', () => {
  it('names a page the way the site writes, because the name is what a link to it says', () => {
    const urls: Record<string, string> = { a: 'https://shop.test/homes/dlf-the-crest', b: 'https://shop.test/homes/dlf-the-crest/flat', c: 'https://shop.test/', d: 'https://shop.test/buy/2-bhk', e: 'https://shop.test/x' };
    const h1: Record<string, string> = { e: 'Homes in York', c: 'A very long main heading that goes on and on about everything there is to say here' };
    const name = namer(['DLF One', 'New DLF homes', 'the crest'], (k) => ({ h1: h1[k], url: urls[k]! }), spellings([visibleText('<body><p>2 BHK homes</p><script>var bhk = 1, bhk, bhk</script></body>')]));
    expect(['a', 'b', 'c', 'd', 'e'].map(name)).toEqual(['DLF The Crest', 'DLF The Crest Flat', h1.c, 'Buy 2 BHK', 'Homes in York']);
  });
  it('knows what a text would call a page, and finds that name in the text', () => {
    expect(['/homes/the-crest-tower', '/areas/sector-42', '/homes/crest/flat', '/shops', '/news/2026-12', '/a%zz'].map((p) => subjectName(`https://shop.test${p}`))).toEqual(['crest tower', 'sector 42', null, null, null, null]);
    const names = new Set(['crest tower', 'sector 42', 'sector 4'].map((x) => hash(x)));
    const f = factsOf('<main><h1>Zip code 122018</h1><p>It covers Sector 42 and the Crest Tower. Sector 43 has its own.</p></main>', 'https://shop.test/zip/122018', '', names);
    expect(new Set(f.mentions)).toEqual(new Set([hash('sector 42'), hash('crest tower')]));
  });
});

describe('wording that fits its own page only', () => {
  const tower = { url: 'https://x.test/commercial/infinity-tower-sector-28', title: 'Infinity Tower', h1: 'Infinity Tower, Sector 28', text: 'Commercial offices in Infinity Tower, Sector 28, pin code 122002.' };
  it.each([
    ['Infinity Tower, Sector 76 offices', /names another place or number/],
    ['Infinity Tower residential project in Sector 28', /wrong kind/],
    ['Offices for rent in Gurgaon at low rents', /does not name the page/],
    ['Infinity Tower, Sector 28: offices and', /cut off/],
  ])('refuses “%s”', (title, why) => expect(identityProblem(title, tower, true)!.title).toMatch(why));
  it('accepts a title about the page, and any wording that names nothing wrong', () => {
    expect(identityProblem('Infinity Tower, Sector 28: commercial offices', tower, true)).toBeNull();
    expect(identityProblem('Offices with parking, near the metro.', tower, false)).toBeNull();
    expect(identityProblem('Flats for sale and rent in Sector 5', { url: 'https://x.test/sector-5', title: null, h1: null, text: '' }, true)).toBeNull();
  });
});

describe('what the writer is asked for', () => {
  it('is different for every page: its own name first, then its own search', () => {
    const focus = ['heron', 'egret'].map((n) => ({ url: `https://shop.test/${n}`, name: `${n} bike`, why: 'Close to the clicks.', query: `${n} gravel bike`, searches: [], questions: [`what is the ${n} for`], add: ['a table of sizes (3 of 3 pages above have it)'] }));
    const recs = focusRecommendations([], focus.map((f) => f.url), focus);
    const titles = recs.filter((r) => r.affectedComponent === '<title>');
    expect(titles.map((r) => r.recommendedAction)).toEqual([expect.stringContaining('(heron bike) and then uses the words of "heron gravel bike"'), expect.stringContaining('(egret bike)')]);
    expect(recs.filter((r) => r.category === 'content_addition').map((r) => r.guidance.requiredPoints)).toEqual([['a table of sizes (3 of 3 pages above have it)', 'Answer: what is the heron for'], ['a table of sizes (3 of 3 pages above have it)', 'Answer: what is the egret for']]);
    expect(new Set(recs.map((r) => r.id)).size).toBe(6);
  });
});

describe('access', () => {
  it('knows the shut part of a site by its address', () => {
    const r = { at: new Date(), status: 429, check: true, example: 'https://x.com/homes/a', parts: ['/homes', '/c++'], all: false };
    const shut = shutPages(r)!;
    expect(['https://x.com/homes', 'https://www.x.com/homes/a/flat', 'https://x.com/c++/a'].map((u) => shut.test(u))).toEqual([true, true, true]);
    expect(['https://x.com/homes-for-rent', 'https://x.com/blog/homes', 'https://x.com/'].map((u) => shut.test(u))).toEqual([false, false, false]);
    expect(shutPages({ ...r, parts: [] })).toBeNull();
    expect(shutPages({ ...r, parts: [], all: true })!.test('https://x.com/anything')).toBe(true);
    expect([partOf('https://x.com/homes/a/flat'), partOf('https://x.com')]).toEqual(['/homes', '/']);
  });

  it('sees that Google comes by less and less, before the views fall', () => {
    const now = new Date('2026-12-25T00:00:00Z');
    const pages = (n: number, daysAgo: number) => Array.from({ length: n }, () => ({ last: new Date(now.getTime() - daysAgo * 86_400_000).toISOString(), askedAt: now }));
    expect(crawlPulse([...pages(40, 5), ...pages(20, 40)])).toEqual({ checked: 60, weeks: 4, recent: 40, before: 20, state: 'fine' });
    expect(crawlPulse([...pages(8, 5), ...pages(40, 40), ...pages(30, 90)])).toEqual({ checked: 78, weeks: 4, recent: 8, before: 40, state: 'fading' });
    // two weeks are enough to notice
    expect(crawlPulse([...pages(10, 5), ...pages(50, 20)])).toEqual({ checked: 60, weeks: 2, recent: 10, before: 50, state: 'fading' });
    // an old, quiet site and a handful of answers prove nothing
    expect(crawlPulse([...pages(2, 5), ...pages(5, 40), ...pages(60, 90)]).state).toBe('fine');
    expect(crawlPulse([...pages(1, 5), ...pages(22, 40), { last: null, askedAt: now }]).state).toBe('unknown');
  });
});
