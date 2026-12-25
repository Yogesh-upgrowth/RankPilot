/**
 * Discover: finds the topics by itself. Takes a couple of starting phrases ("flats in gurgaon"), asks Google's search
 * box what people type after each (the phrase, question forms, then one letter at a time), keeps the real estate
 * searches about Gurgaon, asks Keyword Planner (and the other free volume sources) how many people search each, and
 * returns the strongest ones as topics. The same expansion also feeds every trend run, so the phrases people use end up
 * in the tags and in the brief for the drafts.
 */
import { config } from '../../config';
import { logger } from '../../shared/logger';
import { FreeKeywordChain, SuggestSource, freeKeywordDeps, freeKeywordStatus } from '../seo-research/providers/freeKeywords';
import type { SearchPhrase } from './engine';
import { ExpertPage } from '../expert/models';
import { DISCOVER_SEEDS } from './keywords';
import { siteAbout } from './about';
import { addSighting, rankPhrases, takeDistinct, type Candidate, type Measured } from './phrases';
import { TrendRun, type LeanDoc } from './models';

export const discoverDeps = {
  suggest: (q: string): Promise<string[]> => freeKeywordDeps.suggest('google_suggest').suggest(q, { country: config.competitors.market.country, language: config.competitors.market.language }),
  volumes: async (keywords: string[]): Promise<{ rows: Map<string, Measured>; notes: string[] }> => {
    const chain = new FreeKeywordChain();
    const res = await chain.getKeywordMetrics(keywords, { target: { country: config.competitors.market.country, language: config.competitors.market.language } });
    const rows = new Map<string, Measured>();
    for (const r of res) rows.set(r.keyword.toLowerCase().replace(/\s+/g, ' ').trim(), { volume: r.searchVolume, kind: r.volume?.kind ?? 'none', source: r.volume?.observations.length ? String(r.source ?? '') || null : null });
    return { rows, notes: chain.notes };
  },
  sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
  random: () => Math.random(),
  now: () => Date.now(),
};

/** Google's search box is free and needs no key; this many requests per phrase keeps a run quick and polite. */
export const SUGGEST_REQUESTS_PER_SEED = 27;

/** What Google's search box offers after a phrase, into the candidates. Stops quietly if the box stops answering. */
export async function expandSuggest(seed: string, into: Map<string, Candidate>, maxRequests = SUGGEST_REQUESTS_PER_SEED): Promise<{ requests: number; failed: boolean }> {
  let requests = 0;
  let failures = 0;
  for (const q of SuggestSource.queries(seed).slice(0, maxRequests)) {
    requests++;
    try {
      const list = await discoverDeps.suggest(q);
      list.forEach((k, i) => addSighting(into, k, 'suggest', i));
    } catch (e) {
      failures++;
      logger.warn({ q, err: (e as Error).message }, 'discover: autocomplete failed');
      if (failures >= 3) return { requests, failed: true };
    }
    await discoverDeps.sleep(120);
  }
  return { requests, failed: failures === requests };
}

export interface Measure {
  /** true when at least one volume source (Keyword Planner via Google Ads, an upload, or another) is set up or has stored figures */
  available: boolean;
  rows: Map<string, Measured>;
  note: string | null;
}

/** Monthly searches for the phrases: stored figures first (uploaded Keyword Planner exports), then the free services. Never throws. */
export async function measure(keywords: string[]): Promise<Measure> {
  if (!keywords.length) return { available: false, rows: new Map(), note: null };
  try {
    const status = await freeKeywordStatus().catch(() => null);
    const configured = status ? status.volumes.some((v) => v.configured) : true;
    const { rows, notes } = await discoverDeps.volumes(keywords);
    const got = [...rows.values()].filter((m) => m.volume !== null).length;
    const note = !configured && !got
      ? 'No Keyword Planner source is set up (Google Ads API, DataForSEO credit or Apify), so phrases are ranked by how strongly Google and the other sources show them. Upload a Keyword Planner export under Keywords to add volumes.'
      : got < rows.size
        ? `${got} of ${rows.size} phrases have a monthly figure; the others had too few searches or no source answered.${notes.length ? ` ${notes.slice(0, 2).join('; ')}.` : ''}`
        : null;
    return { available: got > 0, rows, note };
  } catch (e) {
    return { available: false, rows: new Map(), note: `Monthly searches could not be read (${(e as Error).message.slice(0, 120)}). Ranked without them.` };
  }
}

export interface Discovered {
  seeds: string[];
  /** the topics chosen, strongest first */
  topics: SearchPhrase[];
  /** how many phrases that suit the site Google's search box gave in all */
  found: number;
  volumesUsed: boolean;
  notes: string[];
}

/** Random choice without repeats. */
function pick<T>(list: T[], n: number): T[] {
  const a = [...list];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(discoverDeps.random() * (i + 1));
    [a[i], a[j]] = [a[j]!, a[i]!];
  }
  return a.slice(0, n);
}

/** What the site's strongest pages are found for: where to start looking for more. */
async function subjects(siteUrl: string): Promise<string[]> {
  const rows = (await ExpertPage.find({ siteUrl, 'focus.query': { $type: 'string' } }, { 'focus.query': 1 }).sort({ impressions: -1 }).limit(20).lean()) as LeanDoc[];
  return [...new Set(rows.map((r) => r.focus.query as string))];
}

/** Looks the phrases people search up in Google's search box, and returns `count` topics the site has not covered lately. */
export async function discoverTopics(input: { siteUrl: string; count: number; seeds?: string[]; cooldownDays: number }): Promise<Discovered> {
  const about = await siteAbout(input.siteUrl);
  const seeds = input.seeds?.length ? input.seeds.slice(0, 3) : pick(about.property ? DISCOVER_SEEDS : await subjects(input.siteUrl), 2);
  const cands = new Map<string, Candidate>();
  const notes: string[] = [];
  for (const s of seeds) {
    const r = await expandSuggest(s, cands);
    if (r.failed) notes.push(`Google's search box did not answer for "${s}".`);
  }
  const since = new Date(discoverDeps.now() - input.cooldownDays * 86_400_000);
  const recent = (await TrendRun.find({ siteUrl: input.siteUrl, createdAt: { $gte: since } }, { topicKey: 1 }).lean()) as LeanDoc[];
  const seen = new Set(recent.map((r) => r.topicKey as string));
  const topical = [...cands.values()].filter((c) => about.fits(c.keyword) && !seen.has(c.keyword) && !seeds.some((s) => s.toLowerCase() === c.keyword));
  // ask for the figures of the strongest 30 only, so the free allowances last
  const firstPass = rankPhrases(topical).slice(0, 30);
  const m = await measure(firstPass.map((p) => p.keyword));
  if (m.note) notes.push(m.note);
  const ranked = rankPhrases(topical.filter((c) => firstPass.some((p) => p.keyword === c.keyword)), m.rows);
  const topics = takeDistinct(ranked, input.count);
  if (!topics.length) notes.push('No new phrases that suit this website came back, so nothing was chosen.');
  return { seeds, topics, found: topical.length, volumesUsed: m.available, notes };
}
