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
import { answeredWords, ctrCurve, groupBy, missingTopics, pageDemand, splits, terms, topicKey, type Curve, type MissingTopic, type QueryRow, type Split } from '../engine/demand';
import { factsOf, hash, pageKey, twins } from '../engine/facts';
import { readHealth, type Day, type Health } from '../engine/health';
import { inOrder, judge, type PageInput, type PageRead, type Verdict } from '../engine/judge';
import { ExpertPage, ExpertStudy, type LeanDoc } from '../models';
import { learned } from './learn';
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
const SUGGESTIONS_PER_DAY = 40;
const STAGES = ['pages', 'market', 'competitors', 'judge', 'rest', 'settle'] as const;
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
  curve: Curve;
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
    curve: ctrCurve(rows),
  };
  loaded.clear();
  loaded.set(key, d);
  return d;
}

// ------------------------------------------------------------------ 1. pages

/** Reads pages the way a search engine first sees them. Stops at the daily limit, and at once when the site turns RankPilot away. */
async function readPages(site: Site, until: number, max: number): Promise<{ read: number; left: number }> {
  const { siteUrl, s } = site;
  const now = Date.now();
  const used = s.reads?.day === iso(now) ? Number(s.reads.n) : 0;
  if (s.refused && now - new Date(s.refused.at).getTime() < 20 * 3_600_000) return { read: 0, left: 0 };
  const seen = new Map(((await ExpertPage.find({ siteUrl, readAt: { $ne: null } }, { url: 1, readAt: 1 }).lean()) as LeanDoc[]).map((p) => [p.url as string, new Date(p.readAt).getTime()]));
  const all = (await InventoryPage.find({ siteUrl, missingSince: null }, { url: 1 }).sort({ impressions: -1, url: 1 }).lean()) as LeanDoc[];
  const due = all.map((p) => p.url as string).filter((u) => now - (seen.get(u) ?? 0) > READ_AGAIN);
  const queue = due.sort((a, b) => (seen.get(a) ?? 0) - (seen.get(b) ?? 0)).slice(0, Math.max(0, Math.min(max, READS_PER_DAY - used)));
  const robots = await new RobotsService().get(site.origin);
  let read = 0;
  let refusals = 0;
  const worker = async (): Promise<void> => {
    for (let url = queue.shift(); url && refusals < 3 && hasTime(until, 8_000); url = queue.shift()) {
      if (!robots.isAllowed(url)) continue;
      const r = await marketDeps.fetch(url).catch(() => null);
      if (!r) continue; // no answer says nothing about the page
      if ([401, 403, 429].includes(r.status)) {
        refusals++;
        s.refused = { at: new Date(), status: r.status };
        continue;
      }
      refusals = 0;
      const { sim, links, ...facts } = factsOf(r.status < 400 ? r.body : '', r.finalUrl, String(r.headers['x-robots-tag'] ?? ''));
      await ExpertPage.updateOne({ siteUrl, url }, { $set: { read: { at: new Date().toISOString(), status: r.status, finalUrl: r.finalUrl, ...facts }, readAt: new Date(), sim, links } }, { upsert: true });
      read++;
      if (config.env === 'production') await new Promise((ok) => setTimeout(ok, robots.crawlDelayMs ?? 250));
    }
  };
  await Promise.all(Array.from({ length: robots.crawlDelayMs ? 1 : 4 }, worker));
  s.reads = { day: iso(now), n: used + read };
  if (refusals < 3) s.refused = null;
  await save(siteUrl, { reads: s.reads, refused: s.refused });
  return { read, left: refusals >= 3 ? 0 : due.length - read };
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
    soft(async () => (await marketDeps.fetch(`${origin}/`)).body),
  ]);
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
    'data.days': days.slice(-90),
    'data.profile': { name: facts?.siteName || host, about: [facts?.title, facts?.description].filter(Boolean).join('. ').slice(0, 400) || null, country: countryOf(countries ?? [], host) ?? config.competitors.market.country },
    'data.ai': { bots, clicks: ai ? sum(ai, 'clicks') : null, impressions: ai ? sum(ai, 'impressions') : null, days: 28, pages: (ai ?? []).sort((a, b) => b.impressions - a.impressions).slice(0, 20).map((r) => ({ url: r.key, clicks: r.clicks, impressions: r.impressions })) },
  });
  return { note: 'The site as a whole was checked.' };
}

// ------------------------------------------------------------------ 3. competitors

interface Search {
  query: string;
  type: string;
  url: string;
  position: number | null;
}
/** The searches worth looking at: the most valuable ones, but from every kind of page, because each kind has its own winners. */
async function searchesToCheck(site: Site): Promise<Search[]> {
  const d = await demandOf(site);
  const all: (Search & { value: number })[] = [];
  for (const [key, queries] of d.queries) {
    const url = d.pages.get(key)?.url ?? queries[0]!.page;
    const p = pageDemand(queries, d.curve, site.host, DAYS);
    if (p.main && p.main.impressions >= 20 && p.main.position > 3) all.push({ query: p.main.query, type: templatePattern(url), url, position: p.main.position, value: p.gain });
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

// ------------------------------------------------------------------ 4. a verdict for every page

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
  const allSplits = splits(d.rows, host);
  for (const x of allSplits) for (const o of x.others) if (!compete.has(pageKey(o))) compete.set(pageKey(o), x);
  const typeOf = new Map(keys.map((k) => [k, templatePattern(list.get(k)!.url)]));
  const byType = groupBy(keys, (k) => typeOf.get(k)!);
  const typeClicks = new Map([...byType].map(([t, ks]) => [t, (ks.reduce((n, k) => n + (d.pages.get(k)?.clicks ?? 0), 0) / ks.length / DAYS) * 30]));
  const missing = new Map(((study?.data?.competitors?.byType ?? []) as { type: string; lacks: { text: string; have: number; of: number }[] }[]).map((t) => [t.type, t.lacks.filter((l) => l.have >= l.of * 0.4).map((l) => `${l.text.charAt(0).toLowerCase()}${l.text.slice(1)} (${l.have} of ${l.of} pages above have it)`)]));
  const busy = new Map(drafting.flatMap((c) => (c.urls as string[]).map((u) => [pageKey(u), c.createdAt as Date] as const)));

  // what people type about the subject of each page, from the whole site's searches and the uploaded keywords
  const nameOf = (k: string) => String(before.get(k)?.read?.h1 || pageName(list.get(k)!.url));
  const names = new Map(keys.map((k) => [k, [...new Set(terms(nameOf(k)))]]));
  const spread = new Map<string, number>();
  for (const t of names.values()) for (const w of t) spread.set(w, (spread.get(w) ?? 0) + 1);
  const about = new Map(keys.map((k) => [k, `${nameOf(k)} ${pageName(list.get(k)!.url)} ${before.get(k)?.read?.title ?? ''}`]));
  const vocabulary = new Set([...about.values()].flatMap(terms));
  const uploaded = await uploads(vocabulary);
  const asked = [...groupBy(d.rows, (r) => r.query)].map(([query, rs]) => ({ query, views: rs.reduce((t, r) => t + r.impressions, 0) }));
  const byWord = new Map<string, { query: string; words: Set<string> }[]>();
  for (const x of [...asked, ...uploaded].sort((a, b) => b.views - a.views)) {
    const w = { query: x.query, words: new Set(terms(x.query)) };
    for (const t of w.words) {
      const l = byWord.get(t);
      if (!l) byWord.set(t, [w]);
      else if (l.length < 400) l.push(w);
    }
  }
  // the words that tell this page from the others; a place or product word most pages share says nothing
  const common = Math.max(2, keys.length * 0.3);
  const wantedFor = (k: string): string[] => {
    const own = names.get(k)!.filter((w) => (spread.get(w) ?? 0) <= common).sort((a, b) => spread.get(a)! - spread.get(b)!);
    if (!own.length) return [];
    const mine = new Set((d.queries.get(k) ?? []).map((q) => q.query));
    const found = (byWord.get(own[0]!) ?? []).filter((x) => own.filter((w) => x.words.has(w)).length >= own.length / 2 && !mine.has(x.query)).map((x) => x.query);
    return [...new Set([...found, ...((before.get(k)?.wanted as string[] | undefined) ?? [])])].slice(0, 8);
  };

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
      demand: pageDemand(d.queries.get(k) ?? [], d.curve, host, DAYS),
      usualCtr: d.curve(m?.position ?? 50),
      google: { asked: Boolean(inv?.inspected), indexed: inv?.inspected ? Boolean(inv.indexed) : null, state: inv?.coverageState ?? null, fetch: inv?.pageFetchState ?? null, canonical: inv?.googleCanonical ?? null, lastVisit: inv?.lastCrawlTime ?? null },
      read,
      work: busy.has(k) ? { status: 'drafting', pr: null, since: busy.get(k)!, until: null } : r ? { status: r.status, pr: r.number, since: r.since, until: r.until } : null,
      split: compete.get(k) ?? null,
      wanted,
      missing: missing.get(typeOf.get(k)!) ?? [],
      typeClicks: typeClicks.get(typeOf.get(k)!) ?? 0,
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
  const covered = (q: string): boolean => {
    const words = [...new Set(terms(q))];
    const need = Math.ceil(words.length * 0.75);
    return keys.some((k) => { const t = names.get(k)!; return words.filter((w) => t.includes(w)).length >= need; });
  };
  const gaps: MissingTopic[] = missingTopics(d.rows, (u) => about.get(pageKey(u)) ?? '', host).filter((t) => !covered(t.topic));
  for (const u of uploaded.slice(0, 300)) if (gaps.length < 40 && u.views >= 100 && !covered(u.query) && !gaps.some((g) => topicKey(g.topic) === topicKey(u.query))) gaps.push({ topic: u.query, searches: [u.query], impressions: u.views, shown: '', position: 0 });
  const readPagesList = out.filter((p) => p.readAnswerGaps);
  const answerGaps = [...groupBy(readPagesList.flatMap((p) => p.readAnswerGaps!), (g) => g)].map(([text, l]) => ({ text, pages: l.length, of: readPagesList.length })).sort((a, b) => b.pages - a.pages);
  const fixes = [...groupBy(ordered.filter((p) => p.verdict === 'fix'), (p) => `${p.type}|${p.why.replace(/https?:\/\/\S+/g, '…')}`).values()].map((l) => ({ type: templateLabel(l[0]!.type), why: l[0]!.why, next: l[0]!.next, pages: l.length, examples: l.slice(0, 3).map((p) => p.url) })).sort((a, b) => b.pages - a.pages);
  const kinds = [...byType].map(([type, ks]) => ({ type, label: templateLabel(type), pages: ks.length, clicks: ks.reduce((t, k) => t + (d.pages.get(k)?.clicks ?? 0), 0), impressions: ks.reduce((t, k) => t + views(k), 0) })).sort((a, b) => b.clicks - a.clicks || b.pages - a.pages).slice(0, 25);
  const totals = { pages: out.length, clicks: out.reduce((t, p) => t + p.clicks, 0), impressions: out.reduce((t, p) => t + p.impressions, 0), days: DAYS, read: readPagesList.length, asked: inventory.filter((i) => i.inspected && !i.missingSince).length, connected: d.connected, reason: d.reason };
  const patch = { counts, gain, totals, kinds, fixes: fixes.slice(0, 20), answerGaps, topics: gaps.slice(0, 40), answered: answeredWords(d.rows), splits: allSplits.slice(0, 20), learned: await learned(siteUrl), headline: headline(study?.data?.health ?? null, { pages: out.length, gain, rankpilot: count((p) => p.who === 'rankpilot'), developer: counts.fix ?? 0, waiting: count((p) => p.who === 'you'), connected: d.connected }), judgedAt: now };
  await save(siteUrl, Object.fromEntries(Object.entries(patch).map(([k, v]) => [`data.${k}`, v])));
  return { note: `${out.length} pages were judged.` };
}

const longDay = (d: string): string => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });
/** The one thing to know about the site today. */
export function headline(h: Health | null, x: { pages: number; gain: number; rankpilot: number; developer: number; waiting: number; connected: boolean }): string {
  const work = [x.rankpilot ? `RankPilot can improve ${num(x.rankpilot)}${x.gain ? `, worth about ${num(x.gain)} more clicks a month` : ''}` : '', x.waiting ? `${num(x.waiting)} wait for your answer` : '', x.developer ? `${num(x.developer)} need a developer` : ''].filter(Boolean).join('; ');
  const pagesSay = `All ${num(x.pages)} pages were judged${work ? `: ${work}` : ''}.`;
  if (h && (h.state === 'collapsed' || h.state === 'falling')) return `Google shows the whole site ${h.state === 'collapsed' ? 'almost not at all' : 'much less'} since ${longDay(h.since!)}: about ${num(h.before)} views a day before, ${num(h.now)} now. That comes first, because it hits every page at once. ${pagesSay}`;
  return x.connected ? pagesSay : `${pagesSay} Without Search Console, RankPilot cannot see what people search and how the pages do.`;
}

// ------------------------------------------------------------------ 5. the rest

/** What people type about pages nobody finds yet, from Google's own suggestions. */
async function suggestions(site: Site): Promise<number> {
  const rows = (await ExpertPage.find({ siteUrl: site.siteUrl, verdict: { $in: ['quiet', 'not_in_google'] }, wanted: { $size: 0 }, $or: [{ wantedAt: null }, { wantedAt: { $lt: new Date(Date.now() - 30 * DAY) } }] }, { url: 1, name: 1 }).sort({ wantedAt: 1, order: 1 }).limit(SUGGESTIONS_PER_DAY).lean()) as LeanDoc[];
  const country = String(site.s.data?.profile?.country ?? config.competitors.market.country);
  let n = 0;
  for (const p of rows) {
    if (!hasTime(site.deadline, 15_000)) break;
    const name = pageName(p.url);
    const list = await freeKeywordDeps.suggest('google_suggest').suggest(name, { country, language: config.competitors.market.language }).catch(() => null);
    if (!list) break; // Google does not answer now; tomorrow again
    const own = terms(name);
    await ExpertPage.updateOne({ _id: p._id }, { $set: { wantedAt: new Date(), wanted: list.filter((q: string) => { const t = new Set(terms(q)); return own.filter((w) => t.has(w)).length >= Math.max(1, own.length * 0.6); }).slice(0, 8) } });
    n++;
  }
  return n;
}
async function rest(site: Site): Promise<Outcome> {
  const r = await readPages(site, site.deadline, READS_PER_DAY);
  if (r.left && r.read && Number(site.s.reads?.n ?? 0) < READS_PER_DAY) return { note: `${r.read} more pages were read; ${num(r.left)} are left.`, more: true };
  const n = await suggestions(site);
  return { note: `${r.read} more pages were read; Google's suggestions were asked for ${n} quiet pages.` };
}

// ------------------------------------------------------------------ the study

const STEP: Record<Stage, { run: (site: Site) => Promise<Outcome>; ms: number }> = {
  pages: { run: pages, ms: 60_000 },
  market: { run: market, ms: 30_000 },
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
