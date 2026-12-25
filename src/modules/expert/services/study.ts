import { config } from '../../../config';
import { logger } from '../../../shared/logger';
import { defineJob, enqueue, type JobContext } from '../../../shared/jobs/queue';
import { hasTime } from '../../../shared/runtime/background';
import { Campaign } from '../../campaigns/models';
import { campaignDeps } from '../../campaigns/service';
import { compare, featuresOf, pageName, templateLabel, topShare } from '../../campaigns/engine';
import { compareWithCompetitors } from '../../competitor-benchmark/engine/compare';
import { factsFromExtracted, profileOf } from '../../competitor-benchmark/engine/profile';
import { pathKey } from '../../github/editor/overrides';
import { restingPages } from '../../results/services/ledger';
import { RobotsService } from '../../scraper/services/robotsService';
import { freeKeywordDeps } from '../../seo-research/providers/freeKeywords';
import { KeywordVolume } from '../../seo-research/models/keywordVolume';
import { pagesInRange, queryDemand, totalsBy } from '../../search-console/services/gscService';
import { templatePattern } from '../../search-gaps/services/templates';
import { siteOrigin } from '../../site-model/identity';
import { InventoryPage } from '../../url-inventory/models';
import { refreshInventory } from '../../url-inventory/services/siteInventoryService';
import { covers, ctrCurve, groupBy, missingTopics, pageDemand, splits, terms, topicKey, type Curve, type MissingTopic, type QueryRow, type Split, type Weigh } from '../engine/demand';
import { answeredWords, aspect, standing, weigher } from '../engine/value';
import { crawlPulse, partOf, type Refused } from '../engine/access';
import { factsOf, hash, namer, pageKey, spellings, subjectName, twins, visibleText } from '../engine/facts';
import { readHealth, type Day, type Health } from '../engine/health';
import { inOrder, judge, type PageInput, type PageRead, type Verdict } from '../engine/judge';
import { ExpertPage, ExpertStudy, type LeanDoc } from '../models';
import { learned } from './learn';
import { identityProblem } from '../../verification/identity';
import { businessOf, think, type Idea, type Strategy } from './think';
import { botAccess, countryOf, googleUpdates, marketDeps } from './market';

/**
 * The expert's study of a website, once a day and right after a site is attached:
 *   pages        every address of the site, what Google says about it, and what the page itself says
 *   market       is the site as a whole healthy; which country; what AI answers bring; which bots may read it
 *   competitors  weekly: who ranks above us for the most valuable searches, and what their pages have that ours do not
 *   judge        one verdict for every page, with the reason, the next step and who takes it
 *   rest         the pages not read yet, as many a day as the site can bear, and what people type about quiet pages
 *   settle       the verdicts again, with everything found today
 * Every step is saved, so a study goes on where it stopped. Nothing here changes a page: services/act.ts does that.
 */
const DAY = 86_400_000;
const DAYS = 90;
const SEARCHES = 12;
const READS_PER_DAY = 400;
const READ_AGAIN = 14 * DAY;
/** subjects whose searches are looked up a day; all pages about one subject share the answer */
const SUBJECTS_PER_DAY = 300;
const STAGES = ['pages', 'market', 'think', 'competitors', 'judge', 'rest', 'settle'] as const;
type Stage = (typeof STAGES)[number];

const iso = (t: number): string => new Date(t).toISOString().slice(0, 10);
const num = (x: number): string => Math.round(x).toLocaleString('en-US');
const bare = (host: string): string => host.replace(/^www\./, '').toLowerCase();

interface Site {
  s: LeanDoc;
  siteUrl: string;
  origin: string;
  host: string;
  deadline: number;
}
interface Outcome {
  note: string;
  /** there is more of this step to do in a later pass */
  more?: boolean;
}
const save = (siteUrl: string, set: Record<string, unknown>) => ExpertStudy.updateOne({ siteUrl }, { $set: set });

// ------------------------------------------------------------------ what Search Console knows

export interface Demand {
  connected: boolean;
  reason: string | null;
  rows: QueryRow[];
  /** per page key */
  pages: Map<string, { url: string; clicks: number; impressions: number; position: number }>;
  queries: Map<string, QueryRow[]>;
}
/** The searches seen with the eyes of the business: what a click is worth, and how many a position brings here. */
function lens(data: LeanDoc | null | undefined, d: Demand): { weigh: Weigh; curve: Curve } {
  const weigh = weigher(businessOf(data as never, d.rows));
  return { weigh, curve: ctrCurve(d.rows, weigh) };
}
const loaded = new Map<string, Demand>();
/** Read once per study: every search and page of the last 90 days, with the spellings of one address added up. */
async function demandOf({ s, siteUrl }: Site): Promise<Demand> {
  const key = `${siteUrl}|${new Date(s.startedAt ?? 0).getTime()}`;
  const have = loaded.get(key);
  if (have) return have;
  let rows: QueryRow[] = [];
  let metrics: { url: string; clicks: number; impressions: number; position: number }[] = [];
  let reason: string | null = null;
  try {
    const end = Date.now() - 3 * DAY;
    [rows, metrics] = await Promise.all([queryDemand(siteUrl, DAYS), pagesInRange(siteUrl, iso(end - (DAYS - 1) * DAY), iso(end))]);
  } catch (e) {
    reason = (e as Error).message;
  }
  const add = <T extends { clicks: number; impressions: number; position: number }>(list: T[]): T => {
    const impressions = list.reduce((t, r) => t + r.impressions, 0);
    return { ...list[0]!, clicks: list.reduce((t, r) => t + r.clicks, 0), impressions, position: impressions ? list.reduce((t, r) => t + r.position * r.impressions, 0) / impressions : list[0]!.position };
  };
  rows = [...groupBy(rows, (r) => `${r.query}\n${pageKey(r.page)}`).values()].map(add);
  const d: Demand = {
    connected: !reason,
    reason,
    rows,
    pages: new Map([...groupBy(metrics, (m) => pageKey(m.url))].map(([k, list]) => [k, add(list)])),
    queries: groupBy(rows, (r) => pageKey(r.page)),
  };
  loaded.clear();
  loaded.set(key, d);
  return d;
}

// ------------------------------------------------------------------ 1. pages

const TRIES = 2;
/**
 * Reads pages the way a search engine first sees them: a few at a time, up to the daily limit, those with the most to gain
 * first (one of each kind while nothing is judged yet). A part of the site that turns RankPilot away is left alone until
 * tomorrow; the rest is read all the same.
 */
async function readPages(site: Site, until: number, max: number): Promise<{ read: number; left: number }> {
  const { siteUrl, s } = site;
  const now = Date.now();
  const used = s.reads?.day === iso(now) ? Number(s.reads.n) : 0;
  const known = s.refused && now - new Date(s.refused.at).getTime() < 20 * 3_600_000 ? (s.refused as Refused) : null;
  if (known?.all) return { read: 0, left: 0 };
  const shut = new Map((known?.parts ?? []).map((p) => [p, TRIES]));
  const isShut = (url: string) => (shut.get(partOf(url)) ?? 0) >= TRIES;
  const judged = new Map(((await ExpertPage.find({ siteUrl }, { url: 1, readAt: 1, order: 1 }).lean()) as LeanDoc[]).map((p) => [p.url as string, { read: p.readAt ? new Date(p.readAt).getTime() : 0, order: (p.order as number) || Infinity }]));
  const seen = (u: string) => judged.get(u)?.read ?? 0;
  const all = (await InventoryPage.find({ siteUrl, missingSince: null }, { url: 1 }).sort({ impressions: -1, url: 1 }).lean()) as LeanDoc[];
  const kinds = new Map<string, number>();
  const rank = new Map<string, number>();
  for (const { url } of all) {
    const nth = (kinds.get(templatePattern(url)) ?? 0) + 1;
    kinds.set(templatePattern(url), nth);
    const order = judged.get(url)?.order ?? Infinity;
    rank.set(url, order < Infinity ? order : 1e6 + nth);
  }
  const queue = all.map((p) => p.url as string).filter((u) => now - seen(u) > READ_AGAIN).sort((a, b) => seen(a) - seen(b) || rank.get(a)! - rank.get(b)!);
  const robots = await new RobotsService().get(site.origin);
  const names = new Set(all.flatMap((p) => { const n = subjectName(p.url); return n ? [hash(n)] : []; }));
  let room = Math.max(0, Math.min(max, READS_PER_DAY - used));
  let read = 0;
  let refusals = 0;
  let last: Omit<Refused, 'parts' | 'all'> | null = null;
  /** pages with a server error; it is the page's own fault only when the rest of the site answers */
  const broken: (() => Promise<unknown>)[] = [];
  /** ms between two pages. A site that once answered "too many" (429) is read slowly and one page at a time from then on. */
  const SLOW = 3_000;
  let alone = robots.crawlDelayMs !== null || Boolean(s.reads?.slow);
  let pace = Math.max(robots.crawlDelayMs ?? 400, s.reads?.slow ? SLOW : 0);
  const nap = (ms: number) => (config.env === 'test' ? Promise.resolve() : new Promise<void>((ok) => setTimeout(ok, ms)));
  const next = (): string | undefined => {
    if (room <= 0 || refusals >= 12 || broken.length >= 5 || !hasTime(until, 8_000)) return undefined;
    for (let url = queue.shift(); url; url = queue.shift()) if (!isShut(url) && robots.isAllowed(url)) return url;
    return undefined;
  };
  const worker = async (n: number): Promise<void> => {
    for (let url = next(); url; url = next()) {
      if (alone && n) return void queue.unshift(url);
      room--;
      const r = await marketDeps.fetch(url).catch(() => null);
      if (!r) continue; // no answer says nothing about the page
      if ([401, 403, 429].includes(r.status)) {
        const check = Boolean(r.headers['x-vercel-mitigated'] || r.headers['cf-mitigated']);
        if (r.status === 429 && !check && !alone) {
          alone = true;
          pace = SLOW;
          s.reads = { ...s.reads, slow: true };
          queue.unshift(url);
          await nap(Math.min(60, Math.max(10, Number(r.headers['retry-after']) || 0)) * 1_000);
          continue;
        }
        refusals++;
        shut.set(partOf(url), (shut.get(partOf(url)) ?? 0) + 1);
        last = { at: new Date(), status: r.status, check, example: url };
        await nap(pace);
        continue;
      }
      shut.delete(partOf(url));
      const { sim, links, mentions, ...facts } = factsOf(r.status < 400 ? r.body : '', r.finalUrl, String(r.headers['x-robots-tag'] ?? ''), names);
      const keep = () => ExpertPage.updateOne({ siteUrl, url }, { $set: { read: { at: new Date().toISOString(), status: r.status, finalUrl: r.finalUrl, ...facts }, readAt: new Date(), sim, links, mentions } }, { upsert: true });
      if (r.status === 402 || r.status >= 500) {
        broken.push(keep);
        continue;
      }
      for (const k of [...broken.splice(0), keep]) {
        await k();
        read++;
      }
      await nap(pace);
    }
  };
  await Promise.all([worker(0), worker(1)]);
  s.reads = { day: iso(now), n: used + read, slow: Boolean(s.reads?.slow), asks: s.reads?.day === iso(now) ? (s.reads.asks ?? 0) : 0 };
  const parts = [...shut].filter(([, n]) => n >= TRIES).map(([p]) => p);
  s.refused = last ? { ...(last as Omit<Refused, 'parts' | 'all'>), parts, all: !known && refusals > 2 * read } : known;
  await save(siteUrl, { reads: s.reads, refused: s.refused });
  return { read, left: s.refused?.all || refusals >= 12 || broken.length >= 5 ? 0 : queue.filter((u) => !isShut(u)).length };
}

async function pages(site: Site): Promise<Outcome> {
  const r = await refreshInventory(site.siteUrl, Math.min(site.deadline, Date.now() + 75_000));
  const p = await readPages(site, Math.min(site.deadline, Date.now() + 45_000), 80);
  return { note: `Google was asked about ${r.inspected} pages; ${p.read} pages were read.` };
}

// ------------------------------------------------------------------ 2. market

async function market(site: Site): Promise<Outcome> {
  const { siteUrl, origin, host } = site;
  const now = Date.now();
  const end = now - 3 * DAY;
  const soft = async <T,>(f: () => Promise<T>): Promise<T | null> => f().catch(() => null);
  const [byDay, countries, ai, updates, bots, home] = await Promise.all([
    soft(() => totalsBy(siteUrl, 'date', iso(end - 119 * DAY), iso(end))),
    soft(() => totalsBy(siteUrl, 'country', iso(end - 27 * DAY), iso(end))),
    soft(() => totalsBy(siteUrl, 'page', iso(end - 27 * DAY), iso(end), 'generativeAi')),
    googleUpdates(),
    botAccess(origin),
    // an error or a robot check is not the start page
    soft(async () => { const r = await marketDeps.fetch(`${origin}/`); return r.status < 400 ? r.body : null; }),
  ]);
  const visits = (await InventoryPage.find({ siteUrl, inspected: true, inspectedAt: { $gte: new Date(Date.now() - 21 * DAY) } }, { lastCrawlTime: 1, inspectedAt: 1 }).lean()) as LeanDoc[];
  // Search Console leaves out days without a single view
  const days: Day[] = [];
  if (byDay?.length) {
    const by = new Map(byDay.map((d) => [d.key, d]));
    const first = Math.min(...byDay.map((d) => Date.parse(d.key)));
    for (let t = first; iso(t) <= iso(end); t += DAY) days.push({ date: iso(t), clicks: by.get(iso(t))?.clicks ?? 0, impressions: by.get(iso(t))?.impressions ?? 0 });
  }
  const facts = home ? factsOf(home, `${origin}/`) : null;
  const sum = (rows: { clicks: number; impressions: number }[] | null, k: 'clicks' | 'impressions') => (rows ?? []).reduce((t, r) => t + r[k], 0);
  await save(siteUrl, {
    'data.health': readHealth(days, updates),
    'data.crawl': crawlPulse(visits.map((p) => ({ last: p.lastCrawlTime, askedAt: p.inspectedAt }))),
    'data.days': days.slice(-90),
    ...(home ? { 'data.spelling': spellings([visibleText(home)]) } : {}),
    'data.profile': { name: facts?.siteName || (home ? null : site.s.data?.profile?.name) || host, about: [facts?.title, facts?.description].filter(Boolean).join('. ').slice(0, 400) || site.s.data?.profile?.about || null, country: countryOf(countries ?? [], host) ?? config.competitors.market.country },
    'data.ai': { bots, clicks: ai ? sum(ai, 'clicks') : null, impressions: ai ? sum(ai, 'impressions') : null, days: 28, pages: (ai ?? []).sort((a, b) => b.impressions - a.impressions).slice(0, 20).map((r) => ({ url: r.key, clicks: r.clicks, impressions: r.impressions })) },
  });
  return { note: 'The site as a whole was checked.' };
}

// ------------------------------------------------------------------ 3. what the business lives from

const DAYS_OF_THOUGHT = 7;
async function thought(site: Site): Promise<Outcome> {
  const { siteUrl, host } = site;
  const before = (site.s.data?.strategy ?? null) as Strategy | null;
  if (before?.by === 'ai' && Date.now() - new Date(before.at).getTime() < DAYS_OF_THOUGHT * DAY) return { note: 'The business was thought through this week.' };
  const d = await demandOf(site);
  const kinds = (await InventoryPage.aggregate([{ $match: { siteUrl, missingSince: null } }, { $group: { _id: '$template', n: { $sum: 1 } } }, { $sort: { n: -1 } }, { $limit: 25 }])) as { _id: string }[];
  const s = await think({ profile: site.s.data?.profile ?? {}, kinds: kinds.map((k) => templateLabel(k._id)), rows: d.rows, host, before });
  await save(siteUrl, { 'data.strategy': s });
  return { note: s.by === 'ai' ? 'The business and its customers were thought through.' : 'The searches were weighed by plain rules; with an AI service RankPilot also thinks the business through.' };
}

// ------------------------------------------------------------------ 4. competitors

interface Search {
  query: string;
  type: string;
  url: string;
  position: number | null;
}
/** The searches worth looking at: the most valuable ones, but from every kind of page, because each kind has its own winners. */
async function searchesToCheck(site: Site): Promise<Search[]> {
  const d = await demandOf(site);
  const { weigh, curve } = lens(site.s.data, d);
  const all: (Search & { value: number })[] = [];
  for (const [key, queries] of d.queries) {
    const url = d.pages.get(key)?.url ?? queries[0]!.page;
    const p = pageDemand(queries, curve, site.host, DAYS, weigh);
    if (p.main && p.main.impressions >= 20 && p.main.position > 3) all.push({ query: p.main.query, type: templatePattern(url), url, position: p.main.position, value: p.value });
  }
  if (!all.length) {
    // nothing is known about the demand yet: look at one page of each of the biggest kinds, by its name
    const inv = (await InventoryPage.find({ siteUrl: site.siteUrl, missingSince: null }, { url: 1, template: 1 }).sort({ impressions: -1, url: 1 }).limit(5000).lean()) as LeanDoc[];
    for (const list of [...groupBy(inv, (p) => p.template as string).values()].sort((a, b) => b.length - a.length).slice(0, 6)) all.push({ query: pageName(list[0]!.url), type: list[0]!.template, url: list[0]!.url, position: null, value: list.length });
  }
  const out: Search[] = [];
  const topics = new Set<string>();
  for (const perType of [1, 3]) {
    for (const { value: _, ...x } of [...all].sort((a, b) => b.value - a.value)) {
      const k = topicKey(x.query);
      if (out.length >= SEARCHES || topics.has(k) || out.filter((o) => o.type === x.type).length >= perType) continue;
      topics.add(k);
      out.push(x);
    }
  }
  return out;
}

async function lookAt(site: Site, x: Search, country: string) {
  const provider = campaignDeps.serp(site.host)!;
  const res = await provider.getSearchResults({ keyword: x.query, target: { country, language: config.competitors.market.language }, depth: 10 });
  const results = res.results.slice(0, 10).map((r) => ({ position: r.position, url: r.url, domain: bare(r.domain) }));
  const mine = (d: string) => d === site.host || d.endsWith(`.${site.host}`);
  const ours = results.find((r) => mine(r.domain)) ?? null;
  const above = [...groupBy(results.filter((r) => !mine(r.domain) && (!ours || r.position < ours.position)), (r) => r.domain).values()].map((l) => l[0]!).slice(0, 3);
  const [us, ...them] = await Promise.all([x.url, ...above.map((r) => r.url)].map((u) => campaignDeps.scrape(u).catch(() => null)));
  const read = above.map((r, i) => ({ ...r, page: them[i] })).filter((r) => r.page);
  const lacks: { id: string; text: string; have: number }[] = [];
  if (us && read.length >= 2) {
    for (const i of compare(x.query, featuresOf(x.url, us), read.map((r) => featuresOf(r.url, r.page!)))) if (i.on) lacks.push({ id: i.id, text: i.signal, have: i.have.filter((h) => h.has !== 'no').length });
    const { gaps } = compareWithCompetitors(
      {
        keyword: x.query,
        own: profileOf(factsFromExtracted(us)),
        ownText: us.content.article.text,
        ownTextTruncated: false,
        serp: null,
        pageType: { type: 'other', inferred: true, basis: '' },
        competitors: read.map((r) => ({ url: r.url, finalUrl: r.url, domain: r.domain, source: 'serp' as const, alsoAddedByUser: false, position: r.position, serpTitle: null, serpSnippet: null, format: null, fetch: { status: 'ok' as const, detail: null, provider: null, httpStatus: 200, fetchedAt: null, cached: false }, profile: profileOf(factsFromExtracted(r.page!)) })),
      },
      { minAnalyzed: 2 },
    );
    for (const g of gaps) if (g.kind === 'subtopic') lacks.push({ id: g.id, text: `A section about ${g.label.replace(/^["“]|["”]$/g, '').toLowerCase()}`, have: g.coverage.count });
  }
  return { ...x, ours: ours?.position ?? null, results, read: us ? read.length : 0, lacks };
}

async function competitors(site: Site): Promise<Outcome> {
  const { siteUrl } = site;
  const have = site.s.data?.competitors ?? {};
  if (have.at && Date.now() - new Date(have.at).getTime() < 7 * DAY && !have.todo?.length) return { note: 'Competitors were checked this week.' };
  if (!campaignDeps.serp(site.host)) {
    await save(siteUrl, { 'data.competitors': { ...have, unavailable: true } });
    return { note: 'No source of Google results is connected, so competitors were not checked.' };
  }
  const country = String(((await ExpertStudy.findOne({ siteUrl }, { 'data.profile': 1 }).lean()) as LeanDoc | null)?.data?.profile?.country ?? config.competitors.market.country);
  const todo: Search[] = have.todo?.length ? have.todo : await searchesToCheck(site);
  const searches: Awaited<ReturnType<typeof lookAt>>[] = have.todo?.length ? (have.searches ?? []) : [];
  const notes: string[] = [];
  let failed = 0;
  while (todo.length && failed < 3) {
    if (!hasTime(site.deadline, 50_000)) break;
    const x = todo.shift()!;
    try {
      searches.push(await lookAt(site, x, country));
    } catch (e) {
      failed++;
      notes.push(`“${x.query}” could not be checked: ${(e as Error).message}`.slice(0, 200));
    }
    await save(siteUrl, { 'data.competitors.todo': todo, 'data.competitors.searches': searches });
  }
  if (failed >= 3) todo.length = 0;
  const byType = [...groupBy(searches.filter((x) => x.read >= 2), (x) => x.type)].map(([type, list]) => {
    const pagesRead = list.reduce((t, x) => t + x.read, 0);
    const lacks = [...groupBy(list.flatMap((x) => x.lacks), (l) => l.id).values()].map((l) => ({ text: l[0]!.text, have: l.reduce((t, y) => t + y.have, 0), of: pagesRead }));
    return { type, label: templateLabel(type), searches: list.length, read: pagesRead, lacks: lacks.sort((a, b) => b.have - a.have).slice(0, 8) };
  });
  const c = { at: searches.length ? new Date() : (have.at ?? null), todo, searches, byType, rivals: topShare(searches, site.host).slice(0, 10), country, notes, unavailable: false };
  await save(siteUrl, { 'data.competitors': c });
  site.s.data = { ...site.s.data, competitors: c };
  return { note: `${searches.length} searches were compared with the pages above ours.`, more: todo.length > 0 };
}

// ------------------------------------------------------------------ 5. a verdict for every page

/** Keywords someone uploaded from Google's Keyword Planner: real monthly searches, as far as they fit this site's words. */
async function uploads(vocabulary: Set<string>): Promise<{ query: string; views: number }[]> {
  const rows = (await KeywordVolume.find({ source: /^import:/, value: { $gte: 10 } }, { keyword: 1, value: 1 }).sort({ value: -1 }).limit(5000).lean()) as LeanDoc[];
  return rows.map((r) => ({ query: String(r.keyword), views: Number(r.value) })).filter((r) => { const t = terms(r.query); return t.length > 1 && t.filter((w) => !vocabulary.has(w)).length <= (t.length > 3 ? 1 : 0); });
}

async function verdicts(site: Site): Promise<Outcome> {
  const { siteUrl, host } = site;
  const [inventory, known, d, resting, drafting, study] = await Promise.all([
    InventoryPage.find({ siteUrl }, { url: 1, sources: 1, missingSince: 1, inspected: 1, indexed: 1, coverageState: 1, pageFetchState: 1, googleCanonical: 1, lastCrawlTime: 1 }).lean() as Promise<LeanDoc[]>,
    ExpertPage.find({ siteUrl }).lean() as Promise<LeanDoc[]>,
    demandOf(site),
    restingPages(siteUrl),
    Campaign.find({ siteUrl, stage: 'drafting' }, { urls: 1, createdAt: 1 }).lean() as Promise<LeanDoc[]>,
    ExpertStudy.findOne({ siteUrl }).lean() as Promise<LeanDoc | null>,
  ]);
  const before = new Map(known.map((p) => [pageKey(p.url), p]));
  const { weigh, curve } = lens(study?.data, d);
  const list = new Map<string, { url: string; inv: LeanDoc | null }>();
  for (const i of inventory) if (!i.missingSince || d.pages.has(pageKey(i.url))) list.set(pageKey(i.url), { url: i.url, inv: i });
  for (const [k, m] of d.pages) if (!list.has(k) && bare(k.split('/')[0]!).endsWith(host)) list.set(k, { url: m.url.replace(/#.*$/, ''), inv: null });

  // the site seen as a whole: which pages say the same, which link to which, which compete, what is usual for a kind of page
  const views = (k: string) => d.pages.get(k)?.impressions ?? 0;
  const keys = [...list.keys()].sort((a, b) => views(b) - views(a) || a.localeCompare(b));
  const copies = twins(keys.map((k) => ({ url: list.get(k)!.url, sim: (before.get(k)?.sim as string | null) ?? null })));
  const linksIn = new Map<number, number>();
  for (const p of known) for (const l of (p.links ?? []) as number[]) linksIn.set(l, (linksIn.get(l) ?? 0) + 1);
  const readShare = keys.filter((k) => before.get(k)?.readAt).length / Math.max(1, keys.length);
  const compete = new Map<string, Split>();
  const allSplits = splits(d.rows.filter((r) => weigh(r.query)), host);
  for (const x of allSplits) for (const o of x.others) if (!compete.has(pageKey(o))) compete.set(pageKey(o), x);
  const typeOf = new Map(keys.map((k) => [k, templatePattern(list.get(k)!.url)]));
  const byType = groupBy(keys, (k) => typeOf.get(k)!);
  const typeClicks = new Map([...byType].map(([t, ks]) => [t, (ks.reduce((n, k) => n + (d.pages.get(k)?.clicks ?? 0), 0) / ks.length / DAYS) * 30]));
  const missing = new Map(((study?.data?.competitors?.byType ?? []) as { type: string; lacks: { text: string; have: number; of: number }[] }[]).map((t) => [t.type, t.lacks.filter((l) => l.have >= l.of * 0.4).map((l) => `${l.text.charAt(0).toLowerCase()}${l.text.slice(1)} (${l.have} of ${l.of} pages above have it)`)]));
  const busy = new Map(drafting.flatMap((c) => (c.urls as string[]).map((u) => [pageKey(u), c.createdAt as Date] as const)));

  // what people type about the subject of each page, from the whole site's searches and the uploaded keywords
  const nameOf = namer([...before.values()].flatMap((p) => [p.read?.h1, p.read?.title].filter(Boolean) as string[]), (k) => ({ h1: before.get(k)?.read?.h1 as string | undefined, url: list.get(k)!.url }), study?.data?.spelling);
  // the last two parts of the address belong to the name: "flat" alone says nothing, "as-tower/flat" does; the front page is about the business itself
  const names = new Map(keys.map((k) => [k, [...new Set(terms(k.split('/').slice(1).join('') ? `${nameOf(k)} ${k.split('/').slice(1).slice(-2).join(' ').replace(/[-_]+/g, ' ')}` : `${nameOf(k)} ${businessOf(study?.data as never, []).about}`))]]));
  const spread = new Map<string, number>();
  for (const t of names.values()) for (const w of t) spread.set(w, (spread.get(w) ?? 0) + 1);
  const about = new Map(keys.map((k) => [k, `${nameOf(k)} ${pageName(list.get(k)!.url)} ${before.get(k)?.read?.title ?? ''}`]));
  const vocabulary = new Set([...about.values()].flatMap(terms));
  const uploaded = await uploads(vocabulary);
  const asked = [...groupBy(d.rows, (r) => r.query)].map(([query, rs]) => ({ query, views: rs.reduce((t, r) => t + r.impressions, 0) }));
  const byWord = new Map<string, { query: string; words: Set<string> }[]>();
  // what the analysis thought of and Google's suggestions confirmed: nobody knows how often it is searched, so it counts little
  const ideas = ((study?.data?.strategy?.ideas ?? []) as Idea[]).filter((i) => i.asked).map((i) => ({ query: i.query, views: 20 }));
  for (const x of [...asked, ...uploaded, ...ideas].filter((x) => weigh(x.query)).sort((a, b) => b.views * weigh(b.query) - a.views * weigh(a.query))) {
    const w = { query: x.query, words: new Set(terms(x.query)) };
    for (const t of w.words) {
      const l = byWord.get(t);
      if (!l) byWord.set(t, [w]);
      else if (l.length < 400) l.push(w);
    }
  }
  // the subject of a page or a search: without the words most pages or searches of this site share, and without "price", "best", "near me"
  const inSearches = new Map<string, number>();
  for (const x of asked) for (const w of new Set(terms(x.query))) inSearches.set(w, (inSearches.get(w) ?? 0) + 1);
  const said = (w: string): boolean => (spread.get(w) ?? 0) > Math.max(2, keys.length * 0.1) || (inSearches.get(w) ?? 0) > Math.max(5, asked.length * 0.08) || aspect(w);
  const subjectOf = (text: string): string[] => [...new Set(terms(text))].filter((w) => !said(w));
  const own = new Map(keys.map((k) => {
    const t = names.get(k)!.filter((w) => !said(w));
    // a bare number needs its word: "2 bhk", "sector 57"
    return [k, !t.length || t.some((w) => /\p{L}{2}/u.test(w)) ? t : names.get(k)!.filter((w) => (spread.get(w) ?? 0) <= keys.length * 0.5)] as const;
  }));
  const pagesWith = new Map<string, string[]>();
  for (const [k, t] of own) {
    // under its rarest word, so a search meets only the pages that could be about it
    const w = [...t].sort((x, y) => spread.get(x)! - spread.get(y)!)[0];
    if (w) pagesWith.set(w, [...(pagesWith.get(w) ?? []), k]);
  }
  /** How many words of a page's subject a search names, if it names the whole subject: "adani aangan arcade" beats "adani aangan". */
  const best = new Map<string, number>();
  const bestFor = (query: string): number => {
    let n = best.get(query);
    if (n === undefined) {
      const t = new Set(terms(query));
      n = Math.max(0, ...[...t].flatMap((w) => pagesWith.get(w) ?? []).map((k) => own.get(k)!).filter((o) => o.every((w) => t.has(w))).map((o) => o.length));
      best.set(query, n);
    }
    return n;
  };
  const shares = (k: string, query: string): number => { const t = new Set(terms(query)); return own.get(k)!.filter((w) => t.has(w)).length; };
  /** A search belongs to a page unless another page is about just that and this one is less so. */
  const belongs = (k: string, query: string): boolean => (!bestFor(query) || shares(k, query) > bestFor(query) || (shares(k, query) === bestFor(query) && shares(k, query) === own.get(k)!.length)) && !identityProblem(query, { url: list.get(k)!.url, title: null, h1: nameOf(k), text: '' }, false);
  const volume = new Map(uploaded.map((u) => [u.query, u.views]));
  // Google's suggestions also name other places and things ("3 bhk in sector 85 faridabad"): only words that searches or pages
  // of this site use count, once there are enough of them to tell
  const used = new Map<string, number>();
  for (const query of new Set(d.rows.map((r) => r.query))) for (const w of new Set(terms(query))) used.set(w, (used.get(w) ?? 0) + 1);
  const familiar = (w: string) => used.size < 300 || pagesWith.has(w) || (used.get(w) ?? 0) >= 3;
  const wantedFor = (k: string): string[] => {
    const o = [...own.get(k)!].sort((x, y) => spread.get(x)! - spread.get(y)!);
    if (!o.length) return [];
    const mine = new Set((d.queries.get(k) ?? []).map((q) => q.query));
    const strange = (query: string) => subjectOf(query).filter((w) => !o.includes(w)).length;
    const at = new Set(terms(k.replace(/[-_/.]+/g, ' ')));
    const near = (x: string) => terms(x).filter((w) => at.has(w)).length;
    const suggested = ((before.get(k)?.wanted as string[] | undefined) ?? []).filter((x) => terms(x).length > 1 && weigh(x) && terms(x).every(familiar)).sort((x, y) => near(y) - near(x));
    const found = [...(byWord.get(o[0]!) ?? []).map((x) => x.query), ...suggested];
    return [...new Set(found)].filter((x) => !mine.has(x) && shares(k, x) >= Math.ceil(o.length * 0.75) && strange(x) <= 1 && belongs(k, x)).slice(0, 8);
  };
  // kinds of pages people only come to for a look-up: there, a bare number is one too
  const lookupKinds = new Set([...byType].filter(([, ks]) => { const rs = ks.flatMap((k) => d.queries.get(k) ?? []); const all = rs.reduce((t, r) => t + r.impressions, 0); return all >= 100 && rs.filter((r) => !weigh(r.query)).reduce((t, r) => t + r.impressions, 0) >= all * 0.6; }).map(([t]) => t));

  const out = keys.map((k) => {
    const { url, inv } = list.get(k)!;
    const p = before.get(k);
    const m = d.pages.get(k);
    const r = resting.get(pathKey(url));
    const links = linksIn.get(hash(k)) ?? 0;
    const read = p?.read ? ({ ...p.read, twin: copies.get(url) ?? null, linksIn: readShare >= 0.6 ? links : null } as PageRead) : null;
    const wanted = wantedFor(k);
    const input: PageInput = {
      url,
      type: typeOf.get(k)!,
      name: nameOf(k),
      inSitemap: Boolean(inv && !inv.missingSince && (inv.sources ?? []).includes('sitemap')),
      gone: Boolean(inv?.missingSince),
      clicks: m?.clicks ?? 0,
      impressions: m?.impressions ?? 0,
      position: m ? m.position : null,
      days: DAYS,
      demand: pageDemand((d.queries.get(k) ?? []).filter((q) => belongs(k, q.query)), curve, host, DAYS, weigh, lookupKinds.has(typeOf.get(k)!)),
      usualCtr: curve(m?.position ?? 50),
      google: { asked: Boolean(inv?.inspected), indexed: inv?.inspected ? Boolean(inv.indexed) : null, state: inv?.coverageState ?? null, fetch: inv?.pageFetchState ?? null, canonical: inv?.googleCanonical ?? null, lastVisit: inv?.lastCrawlTime ?? null },
      read,
      work: busy.has(k) ? { status: 'drafting', pr: null, since: busy.get(k)!, until: null } : r ? { status: r.status, pr: r.number, since: r.since, until: r.until } : null,
      split: compete.get(k) ?? null,
      wanted,
      askedFor: Boolean(p?.wantedAt),
      missing: missing.get(typeOf.get(k)!) ?? [],
      typeClicks: typeClicks.get(typeOf.get(k)!) ?? 0,
      potential: wanted.reduce((t, w) => t + (volume.get(w) ?? 0) * curve(12) * 0.15, 0),
    };
    return { url, type: input.type, name: input.name, clicks: input.clicks, impressions: input.impressions, position: input.position, wanted, readAnswerGaps: read?.answerGaps ?? null, ...judge(input) };
  });

  const now = new Date();
  const ordered = inOrder(out);
  for (let i = 0; i < ordered.length; i += 500) {
    await ExpertPage.bulkWrite(
      ordered.slice(i, i + 500).map(({ readAnswerGaps: _, ...p }, j) => {
        const was = before.get(pageKey(p.url));
        const changed = !was?.judgedAt || was.verdict !== p.verdict;
        return { updateOne: { filter: { siteUrl, url: was?.url ?? p.url }, update: { $set: { ...p, url: was?.url ?? p.url, order: i + j + 1, judgedAt: now, ...(changed ? { since: now, before: was?.judgedAt ? was.verdict : null } : {}) } }, upsert: true } };
      }),
    );
  }
  await ExpertPage.deleteMany({ siteUrl, judgedAt: { $lt: now }, readAt: null });
  await ExpertPage.updateMany({ siteUrl, judgedAt: { $lt: now } }, { $set: { verdict: 'off', who: 'nobody', gain: 0, focus: null, why: 'The page is no longer part of the site.', next: 'Nothing to do.', judgedAt: now } });

  // what is about the site as a whole
  const count = (f: (p: (typeof out)[number]) => boolean) => out.filter(f).length;
  const counts = Object.fromEntries([...groupBy(out, (p) => p.verdict)].map(([v, l]) => [v, l.length])) as Partial<Record<Verdict, number>>;
  const gain = Math.round(out.filter((p) => p.who === 'rankpilot').reduce((t, p) => t + p.gain, 0));
  const subjects = [...own.values()].filter((t) => t.length);
  const covered = (query: string, shown = ''): boolean => {
    const words = subjectOf(query);
    // a page about just this, a broader one ("commercial" for "commercial property in gurgaon"), or one Google shows that is at least half about it
    return !words.length || subjects.some((t) => words.filter((w) => t.includes(w)).length >= Math.ceil(words.length * 0.75) || t.every((w) => words.includes(w))) || words.filter((w) => (names.get(shown ? pageKey(shown) : '') ?? []).includes(w)).length >= words.length / 2;
  };
  const gaps: MissingTopic[] = missingTopics(d.rows.filter((r) => weigh(r.query)), covered, host).sort((x, y) => y.impressions * weigh(y.topic) - x.impressions * weigh(x.topic));
  for (const u of uploaded.slice(0, 300)) if (gaps.length < 40 && u.views >= 100 && weigh(u.query) && !covered(u.query) && !gaps.some((g) => topicKey(g.topic) === topicKey(u.query))) gaps.push({ topic: u.query, searches: [u.query], impressions: u.views, shown: '', position: 0 });
  for (const i of ideas) if (gaps.length < 40 && !covered(i.query) && !gaps.some((g) => topicKey(g.topic) === topicKey(i.query))) gaps.push({ topic: i.query, searches: [i.query], impressions: 0, shown: '', position: 0 });
  const readPagesList = out.filter((p) => p.readAnswerGaps);
  const answerGaps = [...groupBy(readPagesList.flatMap((p) => p.readAnswerGaps!), (g) => g)].map(([text, l]) => ({ text, pages: l.length, of: readPagesList.length })).sort((a, b) => b.pages - a.pages);
  const fixes = [...groupBy(ordered.filter((p) => p.verdict === 'fix' || p.verdict === 'thin'), (p) => `${p.type}|${p.why.replace(/https?:\/\/\S+|\d+/g, '…')}`).values()].map((l) => ({ type: templateLabel(l[0]!.type), why: l[0]!.why, next: l[0]!.next, pages: l.length, examples: l.slice(0, 3).map((p) => p.url) })).sort((a, b) => b.pages - a.pages);
  const allKinds = [...byType].map(([type, ks]) => ({ type, label: templateLabel(type), pages: ks.length, clicks: ks.reduce((t, k) => t + (d.pages.get(k)?.clicks ?? 0), 0), impressions: ks.reduce((t, k) => t + views(k), 0) })).sort((a, b) => b.clicks - a.clicks || b.pages - a.pages);
  const kinds = allKinds.slice(0, 25);
  // what already works here better than the rest: worth doing more of
  const usual = allKinds.reduce((t, k) => t + k.clicks, 0) / Math.max(1, allKinds.reduce((t, k) => t + k.impressions, 0));
  const strengths = allKinds.filter((k) => k.impressions >= 100 && k.clicks >= 5 && k.clicks / k.impressions >= 2 * usual).sort((a, b) => b.clicks / b.impressions - a.clicks / a.impressions).slice(0, 4);
  const totals = { pages: out.length, clicks: out.reduce((t, p) => t + p.clicks, 0), impressions: out.reduce((t, p) => t + p.impressions, 0), days: DAYS, read: readPagesList.length, asked: inventory.filter((i) => i.inspected && !i.missingSince).length, connected: d.connected, reason: d.reason };
  const patch = { standing: standing(d.rows, weigh, host), strengths, counts, gain, totals, kinds, fixes: fixes.slice(0, 20), answerGaps, topics: gaps.slice(0, 40), answered: answeredWords(d.rows, businessOf(study?.data as never, []).about), splits: allSplits.slice(0, 20), learned: await learned(siteUrl), headline: headline(study?.data?.health ?? null, { pages: out.length, gain, rankpilot: count((p) => p.who === 'rankpilot' && Boolean(p.focus) && p.verdict !== 'unseen'), checking: count((p) => p.who === 'rankpilot' && (!p.focus || p.verdict === 'unseen')), developer: count((p) => p.who === 'developer'), waiting: count((p) => p.who === 'you'), connected: d.connected }), judgedAt: now };
  await save(siteUrl, Object.fromEntries(Object.entries(patch).map(([k, v]) => [`data.${k}`, v])));
  return { note: `${out.length} pages were judged.` };
}

const longDay = (d: string): string => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
/** The one thing to know about the site today. */
export function headline(h: Health | null, x: { pages: number; gain: number; rankpilot: number; checking?: number; developer: number; waiting: number; connected: boolean }): string {
  const work = [x.rankpilot ? `RankPilot can improve ${num(x.rankpilot)}${x.gain ? `, worth about ${num(x.gain)} more clicks a month` : ''}` : '', x.checking ? `it is still looking into ${num(x.checking)}` : '', x.waiting ? `${num(x.waiting)} wait for your answer` : '', x.developer ? `${num(x.developer)} need a developer` : ''].filter(Boolean).join('; ');
  const pagesSay = `All ${num(x.pages)} pages were judged${work ? `: ${work}` : ''}.`;
  if (h && (h.state === 'collapsed' || h.state === 'falling')) return `Google shows the whole site ${h.state === 'collapsed' ? 'almost not at all' : 'much less'} since ${longDay(h.since!)}: about ${num(h.before)} views a day before, ${num(h.now)} now. That comes first, because it hits every page at once. ${pagesSay}`;
  return x.connected ? pagesSay : `${pagesSay} Without Search Console, RankPilot cannot see what people search and how the pages do.`;
}

// ------------------------------------------------------------------ 6. the rest

/** What people type about pages nobody finds yet, from Google's own suggestions. */
/** Do people search for the subjects of the pages nobody sees? Asked once per subject, the best pages first. */
async function suggestions(site: Site): Promise<{ n: number; left: number }> {
  const { siteUrl, s } = site;
  const target = { country: String(s.data?.profile?.country ?? config.competitors.market.country), language: config.competitors.market.language };
  const room = SUBJECTS_PER_DAY - Number(s.reads?.asks ?? 0);
  let n = 0;
  let silent = false;
  const ask = async (q: string): Promise<string[] | null> => {
    if (silent || n >= room || !hasTime(site.deadline, 15_000)) return null;
    const list = await freeKeywordDeps.suggest('google_suggest').suggest(q, target).catch(() => null);
    if (!list) silent = true; // Google does not answer now; tomorrow again
    else n++;
    if (config.env !== 'test') await new Promise((ok) => setTimeout(ok, 150));
    return list;
  };
  const ideas = (((await ExpertStudy.findOne({ siteUrl }, { 'data.strategy.ideas': 1 }).lean()) as LeanDoc | null)?.data?.strategy?.ideas ?? []) as Idea[];
  for (const i of ideas.filter((x) => x.asked === null)) {
    const list = await ask(i.query);
    if (!list) break;
    i.asked = list.some((q: string) => covers(i.query, q) >= 0.75);
  }
  if (n) await save(siteUrl, { 'data.strategy.ideas': ideas });
  const rows = (await ExpertPage.find({ siteUrl, verdict: { $in: ['quiet', 'not_in_google'] }, wanted: { $size: 0 }, $or: [{ wantedAt: null }, { wantedAt: { $lt: new Date(Date.now() - 30 * DAY) } }] }, { url: 1 }).sort({ wantedAt: 1, order: 1 }).lean()) as LeanDoc[];
  const subjects = [...groupBy(rows, (p) => pageName(p.url))];
  let done = 0;
  for (const [name, pages] of subjects) {
    const list = await ask(name);
    if (!list) break;
    done++;
    const own = terms(name);
    const wanted = list.filter((q: string) => { const t = new Set(terms(q)); return own.filter((w) => t.has(w)).length >= Math.max(1, own.length * 0.6); }).slice(0, 8);
    await ExpertPage.updateMany({ _id: { $in: pages.map((p) => p._id) } }, { $set: { wantedAt: new Date(), wanted } });
  }
  s.reads = { ...s.reads, asks: Number(s.reads?.asks ?? 0) + n };
  await save(siteUrl, { reads: s.reads });
  return { n, left: silent || n >= room ? 0 : subjects.length - done };
}
async function rest(site: Site): Promise<Outcome> {
  const r = await readPages(site, site.deadline, READS_PER_DAY);
  if (r.left && r.read && Number(site.s.reads?.n ?? 0) < READS_PER_DAY) return { note: `${r.read} more pages were read; ${num(r.left)} are left.`, more: true };
  const a = await suggestions(site);
  return { note: `${r.read} more pages were read; the searches for ${a.n} subjects were looked up.`, more: a.n > 0 && a.left > 0 };
}

// ------------------------------------------------------------------ the study

const STEP: Record<Stage, { run: (site: Site) => Promise<Outcome>; ms: number }> = {
  pages: { run: pages, ms: 60_000 },
  market: { run: market, ms: 30_000 },
  think: { run: thought, ms: 60_000 },
  competitors: { run: competitors, ms: 60_000 },
  judge: { run: verdicts, ms: 30_000 },
  rest: { run: rest, ms: 30_000 },
  settle: { run: verdicts, ms: 30_000 },
};

/** Attaches a site: from now on it is studied every day. */
export const attach = (siteUrl: string): Promise<unknown> => ExpertStudy.updateOne({ siteUrl }, { $setOnInsert: { siteUrl } }, { upsert: true });

/** Goes on with a site's study until it is done or the time is up. */
export async function runStudy(siteUrl: string, deadline: number): Promise<{ stage: Stage | 'done'; done: boolean; note: string }> {
  await attach(siteUrl);
  let s = (await ExpertStudy.findOne({ siteUrl }).lean()) as LeanDoc;
  if (s.stage === 'done' || !s.startedAt) {
    await save(siteUrl, { stage: 'pages', startedAt: new Date(), error: null });
    s = (await ExpertStudy.findOne({ siteUrl }).lean()) as LeanDoc;
  }
  const origin = await siteOrigin(siteUrl);
  const host = bare(new URL(origin).hostname);
  let note = String(s.note ?? '');
  for (let i = Math.max(0, STAGES.indexOf(s.stage)); i < STAGES.length; i++) {
    const stage = STAGES[i]!;
    if (!hasTime(deadline, STEP[stage].ms)) return { stage, done: false, note };
    s = (await ExpertStudy.findOne({ siteUrl }).lean()) as LeanDoc;
    const site: Site = { s, siteUrl, origin, host, deadline };
    try {
      const o = await STEP[stage].run(site);
      note = o.note;
      if (o.more) {
        await save(siteUrl, { note });
        return { stage, done: false, note };
      }
    } catch (e) {
      // the verdicts are the study: without them there is nothing to show. Any other step may fail and be tried tomorrow.
      logger.warn({ siteUrl, stage, err: (e as Error).message }, 'expert: a step failed');
      await save(siteUrl, { error: `${stage}: ${(e as Error).message}`.slice(0, 300) });
      if (stage === 'judge' || stage === 'settle') throw e;
    }
    const next = STAGES[i + 1];
    await save(siteUrl, next ? { stage: next, note } : { stage: 'done', note, finishedAt: new Date() });
  }
  return { stage: 'done', done: true, note };
}

defineJob<{ siteUrl: string }>({
  kind: 'expert.study',
  reserveMs: 90_000,
  maxAttempts: 3,
  run: async ({ siteUrl }, ctx: JobContext) => {
    const first = !((await ExpertStudy.findOne({ siteUrl }, { finishedAt: 1 }).lean()) as LeanDoc | null)?.finishedAt;
    const r = await runStudy(siteUrl, ctx.deadline);
    if (!r.done) ctx.later(5_000, r.note);
    // the first study is followed by the first changes at once, if the automatic schedule is on
    else if (first) await enqueue('trends.auto', {}, { key: `trends.auto:first:${siteUrl}` });
    return r;
  },
});

/** Starts today's study now. */
export async function requestStudy(siteUrl: string): Promise<{ jobId: string; created: boolean }> {
  await attach(siteUrl);
  const j = await enqueue('expert.study', { siteUrl }, { key: `expert.study:${siteUrl}:manual:${new Date().toISOString().slice(0, 13)}` });
  return { jobId: j.id, created: j.created };
}
