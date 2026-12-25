/**
 * The automatic run. It takes a few topics from the Gurgaon list (not looked at lately), and for each one reads Google,
 * Reddit and Quora, then:
 *  - if the site already has a page about the topic, it starts a campaign that improves it (title, description, headings,
 *    sections), and, when asked, opens the pull request once the drafts are checked;
 *  - if it has none, it writes a new guide page that links to the related pages of the site, and (when asked) opens one
 *    pull request with all the new guides, which also adds a "Related guide" link on each related page.
 * Pull requests are never merged by RankPilot.
 */
import { AppError, NotFoundError } from '../../shared/errors';
import { logger } from '../../shared/logger';
import { OutOfTime, hasTime, withDeadline } from '../../shared/runtime/background';
import { pageName } from '../campaigns/engine';
import { setAutoPublish, startDrafts } from '../campaigns/service';
import type { GuideEntry } from '../github/editor/guides';
import { publishGuides, type GuidePublishOutcome } from '../github/services/guidePublishService';
import { followHooks } from '../results/services/follow';
import { SeoChange } from '../results/models';
import { restingPages } from '../results/services/ledger';
import { pathKey } from '../github/editor/overrides';
import { siteOrigin } from '../site-model/identity';
import { InventoryPage } from '../url-inventory/models';
import { ExpertStudy } from '../expert/models';
import { siteAbout } from './about';
import { discoverTopics, type Discovered } from './discover';
import { pageKind, type SearchPhrase, type Tag, type TargetGroup } from './engine';
import { writeGuide } from './guides';
import { ALL_KEYWORDS } from './keywords';
import { pagesAbout } from './match';
import { GuidePage, TrendRun, type LeanDoc } from './models';
import { similar, takeDistinct } from './phrases';
import { createTrendCampaign, keyOf, runTrend } from './service';

export const autoDeps = {
  /** which keywords were looked at, and when (from saved runs) */
  random: () => Math.random(),
  now: () => Date.now(),
};

/** How long a topic is left alone after a run, so a run picks topics not looked at lately. */
export const COOLDOWN_DAYS = 14;
export const MAX_PER_RUN = 5;

export interface PublishTarget {
  installationId: number;
  repo: string;
  base?: string;
  userId: string;
  /** the person who read the new pages and pressed the button; not set for the automatic run */
  readBy?: string | null;
}

export interface AutoInput {
  siteUrl: string;
  /** how many topics to take (each uses about 3 searches of the free Google allowance) */
  count?: number;
  /** topics to use instead of picking from the list */
  keywords?: string[];
  /** find the topics by itself: starting phrases -> what people type in Google's search box -> Keyword Planner volumes */
  discover?: boolean;
  /** starting phrases for discover, instead of picking them from the list */
  seeds?: string[];
  /** when given, pull requests are opened by themselves */
  publish?: PublishTarget | null;
  /** epoch ms by which the run must be finished; topics that do not fit are left for the next run */
  deadline?: number;
}

/** What one topic takes at most: three sources, their questions, and writing a page. */
export const TOPIC_MS = 90_000;
/** What opening the pull request at the end takes. */
export const PUBLISH_MS = 45_000;

export interface AutoItem {
  keyword: string;
  mode: 'update' | 'new' | 'failed';
  trendId: string | null;
  note: string;
  /** monthly searches for the phrase, when discover found it and a Keyword Planner source had a figure */
  searches?: number | null;
  /** update: the campaign started, and how many existing pages it changes */
  campaignId?: string;
  pages?: number;
  /** new: the guide written */
  guideId?: string;
  slug?: string;
  linksTo?: number;
  droppedSentences?: number;
}

export interface AutoResult {
  picked: string[];
  /** topics there was no time for; they are first in line for the next run */
  left: string[];
  /** how the topics were found, when discover was on */
  discovered: (Omit<Discovered, 'topics'> & { topics: SearchPhrase[]; fellBack: boolean }) | null;
  items: AutoItem[];
  pullRequest: GuidePublishOutcome | null;
  pullRequestNote: string | null;
  note: string;
}

/**
 * What people look for that the site has no page about, from the study: searched often enough, not looked at lately, and
 * nothing that needs prices or legal details. None while Google shows the whole site less: more pages do not repair that.
 */
export async function topicsToWrite(siteUrl: string, count: number): Promise<{ keyword: string; volume: number }[]> {
  const study = (await ExpertStudy.findOne({ siteUrl }, { 'data.topics': 1, 'data.health': 1 }).lean()) as LeanDoc | null;
  if (['collapsed', 'falling'].includes(study?.data?.health?.state)) return [];
  const since = new Date(autoDeps.now() - 90 * 86_400_000);
  const seen = ((await TrendRun.find({ siteUrl, createdAt: { $gte: since } }, { topicKey: 1 }).lean()) as LeanDoc[]).map((r) => r.topicKey as string);
  const pool = ((study?.data?.topics ?? []) as { topic: string; impressions: number }[]).map((t) => ({ keyword: keyOf(t.topic), volume: t.impressions })).filter((t) => !/\b(price|prices|cost|rate|rates|rera|emi|loan|tax|legal)\b/i.test(t.keyword) && !seen.some((x) => x === t.keyword || similar(x, t.keyword)));
  return takeDistinct(pool, Math.min(MAX_PER_RUN, count));
}

/** Topics from the list that were not looked at in the cooldown, in random order; or the ones given. */
export async function pickKeywords(siteUrl: string, count: number, given?: string[]): Promise<string[]> {
  const n = Math.max(1, Math.min(MAX_PER_RUN, count));
  if (given?.length) return [...new Set(given.map((k) => k.trim()).filter((k) => k.length >= 3))].slice(0, n);
  if (!(await siteAbout(siteUrl)).property) return (await topicsToWrite(siteUrl, n)).map((t) => t.keyword);
  const since = new Date(autoDeps.now() - COOLDOWN_DAYS * 86_400_000);
  const recent = (await TrendRun.find({ siteUrl, createdAt: { $gte: since } }, { topicKey: 1 }).lean()) as LeanDoc[];
  const seen = new Set(recent.map((r) => r.topicKey as string));
  const pool = ALL_KEYWORDS.filter((k) => !seen.has(keyOf(k.keyword))).map((k) => k.keyword);
  // random order (Fisher-Yates)
  for (let i = pool.length - 1; i > 0; i--) {
    const j = Math.floor(autoDeps.random() * (i + 1));
    [pool[i], pool[j]] = [pool[j]!, pool[i]!];
  }
  return pool.slice(0, n);
}

/** Every topic of the list with when it was last looked at. */
export async function keywordStatus(siteUrl: string) {
  const runs = (await TrendRun.find({ siteUrl }, { topicKey: 1, createdAt: 1 }).sort({ createdAt: -1 }).limit(2000).lean()) as LeanDoc[];
  const last = new Map<string, Date>();
  for (const r of runs) if (!last.has(r.topicKey)) last.set(r.topicKey, r.createdAt as Date);
  const study = (await ExpertStudy.findOne({ siteUrl }, { 'data.topics': 1 }).lean()) as LeanDoc | null;
  const found = ((study?.data?.topics ?? []) as { topic: string }[]).map((x) => ({ group: 'Asked for, and no page about it', keyword: x.topic }));
  const list = (await siteAbout(siteUrl)).property ? ALL_KEYWORDS : [];
  return [...found, ...list].map((k) => ({ ...k, lastRunAt: last.get(keyOf(k.keyword)) ?? null }));
}

const pathOf = (url: string) => {
  try {
    return new URL(url).pathname.replace(/\/+$/, '') || '/';
  } catch {
    return url;
  }
};

/** The pages a new guide links to: the pages the tags named, then, if none, the best pages of the kind the topic is about. */
export function relatedFor(groups: TargetGroup[]): { url: string; label: string }[] {
  const named = groups.flatMap((g) => g.pages).filter((p) => !p.fallback);
  const pool = named.length ? named : groups.filter((g) => g.primary).flatMap((g) => g.pages).slice(0, 3);
  const seen = new Set<string>();
  const out: { url: string; label: string }[] = [];
  for (const p of pool.sort((a, b) => b.score - a.score || b.impressions - a.impressions)) {
    const path = pathOf(p.url);
    if (seen.has(path) || path === '/') continue;
    seen.add(path);
    out.push({ url: path, label: pageName(p.url) });
    if (out.length >= 8) break;
  }
  return out;
}

/**
 * When the tags named too few pages to link to, the site's most viewed sector, project and developer pages stand in,
 * so a new page is never an island. Said in words in the pull request.
 */
export async function popularPages(siteUrl: string, have: Set<string>, want: number): Promise<{ url: string; label: string }[]> {
  const rows = (await InventoryPage.find({ siteUrl, missingSince: null }, { _id: 0, url: 1, impressions: 1 }).sort({ impressions: -1 }).limit(4000).lean()) as LeanDoc[];
  const quota: Record<string, number> = { sector: 3, project: 2, developer: 1 };
  const out: { url: string; label: string }[] = [];
  for (const r of rows) {
    const k = pageKind(r.url);
    const path = pathOf(r.url);
    if (!quota[k] || have.has(path) || path === '/') continue;
    quota[k]!--;
    have.add(path);
    out.push({ url: path, label: pageName(r.url) });
    if (out.length >= want) break;
  }
  return out;
}

async function takenSlugs(siteUrl: string): Promise<string[]> {
  const rows = (await GuidePage.find({ siteUrl }, { slug: 1 }).lean()) as LeanDoc[];
  const pages = (await InventoryPage.find({ siteUrl, url: /\/guides\// }, { url: 1 }).limit(2000).lean()) as LeanDoc[];
  return [...rows.map((r) => r.slug as string), ...pages.map((p) => String(p.url).split('/').filter(Boolean).pop() ?? '')];
}

/** Writes the guide for one trend run and saves it as a draft. */
export async function createGuideFromTrend(trendId: string) {
  const run = (await TrendRun.findById(trendId).lean()) as LeanDoc | null;
  if (!run) throw new NotFoundError('Trend run');
  const groups = (run.targets ?? []) as TargetGroup[];
  const related = relatedFor(groups);
  let stoodIn = 0;
  if (related.length < 3) {
    const extra = await popularPages(run.siteUrl, new Set(related.map((r) => r.url)), 6 - related.length);
    stoodIn = extra.length;
    related.push(...extra);
  }
  const tags = (run.tags ?? []) as Tag[];
  const res = await writeGuide({ topic: run.topic, kind: run.kind, brief: run.brief, tags, questions: run.questions ?? [], related, takenSlugs: await takenSlugs(run.siteUrl), site: await siteAbout(run.siteUrl) });
  const src = Object.entries((run.sources ?? {}) as Record<string, { ok: boolean; count: number }>).filter(([, s]) => s.ok).map(([k, s]) => `${k} (${s.count} texts)`);
  const evidence = [
    `People look for this: ${src.join(', ') || 'no source gave data'}.`,
    `No page of the site matched the trending tags, so a new page was written.`,
    ...(stoodIn ? [`Few pages matched the tags, so it also links to ${stoodIn} of the site's most viewed pages.`] : []),
    ...(tags.length ? [`Trending: ${tags.slice(0, 6).map((t) => t.label).join(', ')}.`] : []),
    ...(res.dropped.length ? [`${res.dropped.length} sentence${res.dropped.length === 1 ? ' was' : 's were'} left out by the safety checks (prices, RERA, figures, praise, offers).`] : []),
  ];
  const doc = await GuidePage.create({ siteUrl: run.siteUrl, slug: res.guide.slug, topic: run.topic, trendId: String(run._id), entry: res.guide, evidence, dropped: res.dropped, ai: res.ai });
  return { id: String(doc._id), slug: res.guide.slug, entry: res.guide as GuideEntry, linksTo: related.length, dropped: res.dropped.length };
}

/**
 * One topic: read the three sources, then change existing pages or write a new one. Never throws; a failure is the item's
 * note. Null when the time ran out: the topic is as if it was never looked at, and comes up again.
 */
async function oneTopic(input: AutoInput, keyword: string): Promise<AutoItem | null> {
  let trendId: string | null = null;
  try {
    const run = await runTrend({ siteUrl: input.siteUrl, topic: keyword });
    trendId = run.id;
    const about = await pagesAbout(input.siteUrl, keyword);
    const resting = about.length ? await restingPages(input.siteUrl) : new Map();
    const existing = about.filter((u) => !resting.has(pathKey(u)));
    if (about.length && !existing.length) return { keyword, mode: 'update', trendId, pages: 0, note: `The site has a page about this (${new URL(about[0]!).pathname}). It was changed lately, so it is left alone until its result is known.` };
    if (existing.length) {
      const camp = await createTrendCampaign(run.id, {}, 'autorun', existing);
      if (input.publish) await setAutoPublish(camp.id, input.publish);
      await startDrafts(camp.id);
      return { keyword, mode: 'update', trendId, campaignId: camp.id, pages: existing.length, note: `${existing.length} existing page${existing.length === 1 ? '' : 's'} matched, so their titles, descriptions, headings and sections are being reworded.${input.publish ? ' The pull request opens when the drafts are checked.' : ' Review them under Campaigns.'}` };
    }
    const g = await createGuideFromTrend(run.id);
    return { keyword, mode: 'new', trendId, guideId: g.id, slug: g.slug, linksTo: g.linksTo, droppedSentences: g.dropped, note: `No page of the site matched, so a new page was written at /guides/${g.slug}, linking to ${g.linksTo} related page${g.linksTo === 1 ? '' : 's'}.` };
  } catch (e) {
    if (e instanceof OutOfTime) {
      if (trendId) await TrendRun.deleteOne({ _id: trendId }).catch(() => undefined);
      return null;
    }
    logger.warn({ keyword, err: (e as Error).message }, 'autorun: a topic failed');
    return { keyword, mode: 'failed', trendId, note: (e as Error).message.slice(0, 300) };
  }
}

export async function runAuto(input: AutoInput): Promise<AutoResult> {
  let discovered: AutoResult['discovered'] = null;
  let picked: string[] = [];
  if (input.discover && !input.keywords?.length) {
    const d = await discoverTopics({ siteUrl: input.siteUrl, count: Math.max(1, Math.min(MAX_PER_RUN, input.count ?? 3)), seeds: input.seeds, cooldownDays: COOLDOWN_DAYS });
    picked = d.topics.map((t) => t.keyword);
    discovered = { ...d, fellBack: !picked.length };
    if (!picked.length) {
      picked = await pickKeywords(input.siteUrl, input.count ?? 3);
      discovered.notes.push('Discover found nothing, so topics were taken from the list instead.');
    }
  } else picked = await pickKeywords(input.siteUrl, input.count ?? 3, input.keywords);
  if (!picked.length) throw new AppError(409, 'NOTHING_TO_RUN', `Every topic in the list was looked at in the last ${COOLDOWN_DAYS} days. Add topics, or try again later.`);
  const items: AutoItem[] = [];
  const left: string[] = [];
  for (const k of picked) {
    const { deadline } = input;
    const item = deadline === undefined ? await oneTopic(input, k) : hasTime(deadline, TOPIC_MS + PUBLISH_MS) ? await withDeadline(deadline - PUBLISH_MS, () => oneTopic(input, k)) : null;
    if (item) items.push(item);
    else left.push(k);
  }
  const out: AutoResult = { picked, left, discovered, items, pullRequest: null, pullRequestNote: null, note: '' };
  const guides = items.filter((i) => i.mode === 'new' && i.guideId).map((i) => i.guideId!);
  if (guides.length && input.publish) {
    try {
      out.pullRequest = await publishNewGuides({ siteUrl: input.siteUrl, ids: guides, publish: input.publish, dryRun: false });
    } catch (e) {
      out.pullRequestNote = `The pull request for the new pages could not be opened: ${(e as Error).message}`;
    }
  } else if (guides.length) out.pullRequestNote = 'New pages are saved as drafts. Open the pull request from "New pages" below.';
  if (discovered && !discovered.fellBack) {
    const vol = new Map(discovered.topics.map((t) => [t.keyword, t.volume]));
    for (const i of items) i.searches = vol.get(i.keyword.toLowerCase()) ?? null;
  }
  const n = (m: string) => items.filter((i) => i.mode === m).length;
  out.note = `${items.length} topic${items.length === 1 ? '' : 's'}: ${n('update')} changed existing pages, ${n('new')} new page${n('new') === 1 ? '' : 's'}, ${n('failed')} failed.${left.length ? ` No time was left for ${left.length} more; the next run takes ${left.length === 1 ? 'it' : 'them'}.` : ''}`;
  return out;
}

export async function listGuides(siteUrl?: string) {
  const rows = (await GuidePage.find(siteUrl ? { siteUrl } : {}, { 'entry.sections': 0, 'entry.faqs': 0, 'entry.intro': 0 }).sort({ createdAt: -1 }).limit(100).lean()) as LeanDoc[];
  return rows.map(({ _id, ...r }) => ({ id: String(_id), ...r }));
}

export async function getGuide(id: string) {
  const d = (await GuidePage.findById(id).lean()) as LeanDoc | null;
  if (!d) throw new NotFoundError('Guide');
  const { _id, ...r } = d;
  return { id: String(_id), ...r };
}

/** Opens one pull request with the given draft guides (all drafts of the site when no ids are given). */
export async function publishNewGuides(i: { siteUrl: string; ids?: string[]; publish: PublishTarget; dryRun: boolean }): Promise<GuidePublishOutcome> {
  const q: Record<string, unknown> = { siteUrl: i.siteUrl, status: 'draft' };
  if (i.ids?.length) q._id = { $in: i.ids };
  const docs = (await GuidePage.find(q).sort({ createdAt: 1 }).limit(10).lean()) as LeanDoc[];
  if (!docs.length) throw new AppError(409, 'NO_GUIDES', 'There are no new pages waiting for a pull request.');
  const host = i.siteUrl.startsWith('sc-domain:') ? i.siteUrl.slice(10) : i.siteUrl.replace(/^https?:\/\//i, '').replace(/\/.*$/, '');
  const out = await publishGuides({
    installationId: i.publish.installationId,
    repo: i.publish.repo,
    base: i.publish.base,
    guides: docs.map((d) => ({ entry: d.entry as GuideEntry, evidence: (d.evidence ?? []) as string[] })),
    dryRun: i.dryRun,
    siteHost: host.replace(/^www\./, ''),
    origin: await siteOrigin(i.siteUrl),
    siteUrl: i.siteUrl,
    readBy: i.publish.readBy ?? null,
    evidenceOf: async (slugs) => new Map(((await GuidePage.find({ siteUrl: i.siteUrl, slug: { $in: slugs } }, { slug: 1, evidence: 1 }).lean()) as LeanDoc[]).map((g) => [g.slug as string, (g.evidence ?? []) as string[]])),
  });
  if (out.pullRequest) {
    const slugs = new Set(out.added);
    await GuidePage.updateMany({ _id: { $in: docs.filter((d) => slugs.has(d.slug)).map((d) => d._id) } }, { $set: { status: 'in_pr', pr: { number: out.pullRequest.number, url: out.pullRequest.url } } });
  }
  return out;
}

/** The new pages learn what became of their pull request. One a person turned down is not proposed again. */
followHooks.settled.push(async (e) => {
  const docs = (await GuidePage.find({ status: 'in_pr', 'pr.number': e.number }, { slug: 1 }).lean()) as LeanDoc[];
  if (!docs.length) return;
  const rows = (await SeoChange.find({ repo: e.repo, 'pr.number': e.number, 'source.kind': 'guide' }, { status: 1, 'source.id': 1 }).lean()) as LeanDoc[];
  const status = new Map(rows.map((r) => [r.source.id as string, r.status as string]));
  for (const d of docs) if (status.has(d.slug)) await GuidePage.updateOne({ _id: d._id }, { $set: { status: status.get(d.slug) === 'merged' ? 'merged' : 'declined' } });
});
