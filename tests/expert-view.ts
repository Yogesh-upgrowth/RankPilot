/** What /api/v1/expert answers for a site: used by the page's test. */
export const VIEW = {
  siteUrl: 'sc-domain:acme.test',
  study: {
    stage: 'done', note: '12 pages were judged.', finishedAt: '2026-12-25T06:00:00Z', judgedAt: '2026-12-25T06:00:00Z', profile: { name: 'Acme', country: 'GB' },
    headline: 'Google shows the whole site almost not at all since 14 December: about 4,000 views a day before, 39 now. That comes first, because it hits every page at once. All 812 pages were judged: RankPilot can improve 640, worth about 300 more clicks a month; 24 need a developer.',
    counts: { improve: 120, click: 40, grow: 300, not_in_google: 180, fix: 24, winning: 30, quiet: 118 }, gain: 300,
    totals: { pages: 812, clicks: 232, impressions: 108000, days: 90, connected: true },
    strategy: { by: 'ai', at: '2026-12-25T06:00:00Z', business: 'It makes and sells wooden lamps.', customers: 'People who furnish a home and want a lamp that lasts.', ideas: [], groups: [{ words: 'floor lamp', value: 3, why: 'about to choose a lamp', impressions: 9000, clicks: 80, examples: ['wooden floor lamp', 'floor lamp oak'] }, { words: 'watt chart', value: 0, why: 'they only want a figure', impressions: 54000, clicks: 9, examples: ['watt chart'] }] },
    standing: { searches: 4701, top: 0.03, first: 0.11, second: 0.1, further: 0.76, text: 'For 76% of the searches that can bring customers, Google shows this site on page 3 or further.' },
    strengths: [{ type: '/repairs/*', label: 'Repairs', pages: 12, clicks: 40, impressions: 900 }],
    ai: { clicks: 4, impressions: 70, days: 28, bots: [{ bot: 'Googlebot', what: 'Google Search, AI Overviews and AI Mode', allowed: true }, { bot: 'PerplexityBot', what: 'Perplexity', allowed: false }], pages: [] },
    answerGaps: [{ text: 'a short, direct answer in the first lines that can be quoted', pages: 500, of: 700 }],
    competitors: { at: '2026-12-25T06:00:00Z', country: 'GB', rivals: [{ domain: 'one.test', top3: 5, top10: 9, ours: false }], byType: [{ type: '/homes/*', label: 'Homes', searches: 3, read: 9, lacks: [{ text: 'A price or data table', have: 8, of: 9 }] }], searches: [{ query: 'wooden floor lamp', type: '/homes/*', url: 'https://www.acme.test/homes/floor-lamp', ours: 8, position: 8, read: 3, lacks: [], results: [{ position: 1, url: 'https://one.test/lamps', domain: 'one.test' }, { position: 8, url: 'https://www.acme.test/homes/floor-lamp', domain: 'acme.test' }] }] },
    fixes: [{ type: 'Homes', why: 'The page answers with an error (404).', next: 'Bring the page back.', pages: 24, examples: ['https://www.acme.test/homes/gone-lamp'] }],
    topics: [{ topic: 'lamp repair near me', impressions: 240 }], answered: [{ word: 'watt chart', impressions: 6000, clicks: 2 }], splits: [], learned: [{ change: 'replace_title', better: 6, worse: 1, same: 2, stopped: false }],
  },
  days: [],
  needs: [{ id: 'health', where: 'Search Console', text: 'Open Search Console and read three pages RankPilot has no access to: Manual actions, Security issues and Removals.' }, { id: 'merge', where: 'GitHub', text: 'Answer pull request #101: 20 improved pages wait since 24 December. Nothing is live before you merge.' }],
  results: {
    counts: { in_pr: 20, merged: 1, live: 3, measured: 2 },
    recent: [
      { url: 'https://www.acme.test/homes/desk-lamp', pr: { number: 101, url: 'https://github.com/acme/site/pull/101' }, status: 'in_pr', changes: ['replace_title', 'insert_section'], openedAt: '2026-12-24T06:00:00Z', mergedAt: null, liveAt: null, readByGoogleAt: null, nextCheckAt: null, note: null, results: [] },
      { url: 'https://www.acme.test/homes/wall-lamp', pr: { number: 99, url: 'https://github.com/acme/site/pull/99' }, status: 'live', changes: ['replace_title'], openedAt: '2026-12-01T06:00:00Z', mergedAt: '2026-12-02T06:00:00Z', liveAt: '2026-12-02T06:10:00Z', readByGoogleAt: '2026-12-04T06:00:00Z', nextCheckAt: '2026-12-30T00:00:00Z', note: null, results: [{ days: 7, verdict: 'better', text: 'Clicks rose from 4 to 11 while similar pages stayed the same.' }] },
    ],
  },
};
const row = (name: string, verdict: string, who: string, why: string, next: string, gain: number, impressions = 0) => ({ url: `https://www.acme.test/homes/${name.toLowerCase().replace(/ /g, '-')}`, name, type: '/homes/*', verdict, who, why, next, gain, order: 1, clicks: impressions ? 12 : 0, impressions, position: impressions ? 8.4 : null });
export const ROWS = [
  row('Floor lamp', 'improve', 'rankpilot', 'Close to the clicks: 1,200 views and 20 clicks in 90 days at position 8.0, mostly for “wooden floor lamp”.', 'RankPilot makes it the better answer for “wooden floor lamp”. It also gets what the winning pages have and this one does not: a price or data table (8 of 9 pages above have it).', 38, 1200),
  row('Ship lamp', 'not_in_google', 'rankpilot', 'Google read the page and decided not to keep it. Likely reasons: it has only 90 words of its own; only 1 page of the site links to it.', 'RankPilot adds facts that only this page has and links to it from pages Google already trusts.', 3),
  row('Gone lamp', 'fix', 'developer', 'The page answers with an error (404). It is in the sitemap, so Google is told to come', 'Bring the page back, or take it out of the sitemap and send visitors to the closest page.', 0),
  row('York shop', 'quiet', 'nobody', 'Google has the page but showed it only 0 times in 90 days, and no searches for its subject were found.', 'Kept for visitors. RankPilot looks for searches about it again every month and picks it up as soon as there are any.', 0),
];
