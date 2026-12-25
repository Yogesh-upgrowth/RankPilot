import { logger } from '../../../shared/logger';
import { Campaign } from '../../campaigns/models';
import { shutPages, type Refused } from '../engine/access';
import type { PageFocus } from '../../autopilot/types';
import { DEFAULT_FIXES, createCampaign, seedCampaign, setAutoPublish, startDrafts, updateCampaign } from '../../campaigns/service';
import { pathKey } from '../../github/editor/overrides';
import { publishLinks } from '../../github/services/publishService';
import { MAX_PAGES_PER_PR } from '../../github/services/rollingService';
import { SeoChange } from '../../results/models';
import { restingPages, waitingFor } from '../../results/services/ledger';
import { terms } from '../engine/demand';
import { hash, pageKey, subjectName } from '../engine/facts';
import type { Focus, Verdict } from '../engine/judge';
import type { Health } from '../engine/health';
import { ExpertPage, ExpertStudy, type LeanDoc } from '../models';
import type { Lesson } from './learn';

/** Pages taken up in one turn: they are drafted, checked and added to the open pull request before the next turn. */
export const PER_TURN = 20;

export interface Picks {
  pages: (PageFocus & { verdict: Verdict; gain: number; type: string; linkTo: string | null })[];
  /** kinds of change this site should not get now, and why */
  hold: { change: string; why: string }[];
  /** pages that wait because the website does not show them to RankPilot: nobody can improve what they cannot read */
  shut: Picks['pages'];
}

/** Titles and descriptions decide clicks. They are not why Google stopped showing a whole site, so they wait until it does again. */
const WORDING = ['replace_title', 'replace_meta_description'];

/**
 * The pages to work on next, in the order of the clicks they can bring, each with what it needs. Null while the site has
 * no finished study. `leaveOut` holds the paths of pages that are not to be taken now.
 */
export async function picks(siteUrl: string, limit: number, leaveOut: Set<string> = new Set()): Promise<Picks | null> {
  const study = (await ExpertStudy.findOne({ siteUrl, 'data.judgedAt': { $exists: true } }, { refused: 1, 'data.health': 1, 'data.learned': 1 }).lean()) as LeanDoc | null;
  if (!study) return null;
  const down = ['collapsed', 'falling'].includes((study.data.health as Health | null)?.state ?? '');
  const hold = [
    ...((study.data.learned ?? []) as Lesson[]).filter((l) => l.stopped).map((l) => ({ change: l.change, why: `it did worse on ${l.worse} pages of this site and better on ${l.better}` })),
    ...(down ? WORDING.map((change) => ({ change, why: 'the whole site is shown less by Google, and new wording does not repair that' })) : []),
  ];
  const shut = shutPages(study.refused as Refused | null);
  const find = async (where: object, n: number): Promise<Picks['pages']> => {
    const rows = (await ExpertPage.find({ siteUrl, $and: [where], who: 'rankpilot', focus: { $ne: null }, verdict: { $nin: down ? ['click', 'unseen'] : ['unseen'] } }, { url: 1, name: 1, type: 1, verdict: 1, gain: 1, why: 1, focus: 1 }).sort({ order: 1 }).limit(n + leaveOut.size).lean()) as LeanDoc[];
    return rows.filter((r) => !leaveOut.has(pathKey(r.url))).slice(0, n).map((r) => ({ url: r.url, name: r.name, type: r.type, verdict: r.verdict, gain: r.gain, why: r.why, reword: r.verdict === 'click', ...(r.focus as Focus) }));
  };
  return { hold, pages: limit > 0 && !study.refused?.all ? await find(shut ? { url: { $not: shut } } : {}, limit) : [], shut: shut ? await find({ url: shut }, PER_TURN) : [] };
}

/**
 * Pages that Google ignores or ranks low get links from pages of the site it already shows: first from those that talk
 * about them without a link, then from the closest ones. Only pages RankPilot has read give links, so none is there twice.
 */
export async function linksFor(siteUrl: string, targets: { url: string; name: string; type: string; linkTo: string | null }[]): Promise<{ from: string; to: string; text: string }[]> {
  if (!targets.length) return [];
  const [pages, resting] = await Promise.all([
    ExpertPage.find({ siteUrl, 'read.status': 200, verdict: { $nin: ['fix', 'off', 'working', 'not_in_google', 'unseen', 'merge', 'thin'] } }, { url: 1, name: 1, type: 1, impressions: 1, links: 1, mentions: 1 }).sort({ impressions: -1, order: 1 }).limit(3000).lean() as Promise<LeanDoc[]>,
    restingPages(siteUrl),
  ]);
  const words = new Map([...pages, ...targets].map((p) => [p.url as string, new Set(terms(String(p.name)))]));
  const spread = new Map<string, number>();
  for (const w of words.values()) for (const t of w) spread.set(t, (spread.get(t) ?? 0) + 1);
  const given = new Map<string, number>();
  const out: { from: string; to: string; text: string }[] = [];
  const nameOf = new Map(pages.map((p) => [pageKey(p.url), String(p.name)]));
  for (const t of targets) {
    if (t.linkTo) out.push({ from: t.url, to: t.linkTo, text: nameOf.get(pageKey(t.linkTo)) || t.linkTo.split('/').filter(Boolean).pop()!.replace(/-/g, ' ') });
    const key = pageKey(t.url);
    const called = subjectName(t.url);
    const own = [...words.get(t.url)!].filter((w) => (spread.get(w) ?? 0) <= Math.max(3, pages.length * 0.3));
    const close = pages
      .filter((p) => pageKey(p.url) !== key && !(p.links as number[] | undefined)?.includes(hash(key)) && !resting.has(pathKey(p.url)) && (given.get(p.url) ?? 0) < 3)
      .map((p) => {
        const parent = key.startsWith(`${pageKey(p.url)}/`) && pageKey(p.url).includes('/') ? 1 : 0;
        const shared = own.filter((w) => words.get(p.url)!.has(w)).length / Math.max(1, own.length);
        const sibling = p.type === t.type ? 0.2 : 0;
        const mentions = called && (p.mentions as number[] | undefined)?.includes(hash(called)) ? 1.5 : 0;
        return { p, score: (parent + shared + sibling + mentions) * Math.log10(10 + Number(p.impressions)) };
      })
      .filter((x) => x.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 2);
    for (const { p } of close) {
      given.set(p.url, (given.get(p.url) ?? 0) + 1);
      out.push({ from: p.url, to: t.url, text: t.name });
    }
  }
  return out;
}

export interface Acted {
  pages: number;
  campaignId: string | null;
  /** links between pages of the site, in the pull request at once */
  links: number;
  note: string;
}
type Publish = { installationId: number; repo: string; base?: string; userId: string };
/** Links need no writing, so they are in the pull request within the minute. Each target gets them once. */
async function addLinks(siteUrl: string, publish: Publish, pages: Picks['pages']): Promise<{ n: number; note: string }> {
  const study = (await ExpertStudy.findOne({ siteUrl }, { linked: 1 }).lean()) as LeanDoc | null;
  const done = new Set((study?.linked ?? []) as string[]);
  const targets = pages.filter((p) => ['not_in_google', 'grow', 'merge'].includes(p.verdict) && !done.has(p.url)).slice(0, 10);
  const wanted = await linksFor(siteUrl, targets);
  if (!wanted.length) return { n: 0, note: '' };
  try {
    const o = await publishLinks({ ...publish, links: wanted });
    const n = o.pullRequest ? o.counts.applied : 0;
    if (n) await ExpertStudy.updateOne({ siteUrl }, { $set: { linked: [...done, ...targets.map((t) => t.url)].slice(-5000) } });
    return { n, note: n ? ` ${n} links to pages Google overlooks were added to pull request #${o.pullRequest!.number}.` : '' };
  } catch (e) {
    logger.warn({ siteUrl, err: (e as Error).message }, 'expert: the links could not be published');
    return { n: 0, note: '' };
  }
}

const DAY = 86_400_000;
/**
 * Pages that had a turn lately. A week, so that every page gets one before any gets its second: the study runs once a day and
 * its order would otherwise bring the same pages back every few hours. A day when the turn came to nothing because something
 * failed, and no wait at all when RankPilot took back what that turn proposed.
 */
export async function hadTurn(siteUrl: string): Promise<string[]> {
  const since = new Date(Date.now() - 7 * DAY);
  const back = (await SeoChange.find({ siteUrl, status: 'withdrawn', closedAt: { $gte: since } }, { path: 1, openedAt: 1 }).lean()) as LeanDoc[];
  const rows = (await Campaign.find({ siteUrl, createdAt: { $gte: since } }, { urls: 1, createdAt: 1, 'batches.urls': 1, 'batches.status': 1, 'batches.note': 1 }).lean()) as LeanDoc[];
  return rows.flatMap((c) => {
    const failed = new Set(((c.batches ?? []) as LeanDoc[]).filter((b) => b.status === 'failed' || /AI stage failed/.test(b.note ?? '')).flatMap((b) => (b.urls ?? []) as string[]).map(pathKey));
    const today = Date.now() - new Date(c.createdAt).getTime() < DAY;
    return ((c.urls ?? []) as string[]).map(pathKey).filter((p) => (today || !failed.has(p)) && !back.some((r) => r.path === p && new Date(r.openedAt) >= new Date(c.createdAt)));
  });
}

/**
 * Takes up the next pages: one campaign that drafts what each page needs, checks it and adds it to the open pull request.
 * Nothing is merged. Stops while 100 pages wait for an answer.
 */
export async function act(siteUrl: string, publish: Publish): Promise<Acted | null> {
  const room = MAX_PAGES_PER_PR - (await waitingFor(siteUrl)).pages;
  const [turns, resting] = await Promise.all([hadTurn(siteUrl), restingPages(siteUrl)]);
  const next = await picks(siteUrl, Math.min(PER_TURN, Math.max(0, room)), new Set([...turns, ...resting.keys()]));
  if (!next) return null;
  const waits = next.shut.length ? ' The pages your website does not show to RankPilot wait until you let it in (see “What only you can do”).' : '';
  const links = await addLinks(siteUrl, publish, [...next.pages, ...next.shut]);
  if (!next.pages.length) return { pages: 0, campaignId: null, links: links.n, note: `${room <= 0 ? `${MAX_PAGES_PER_PR} changed pages wait for your answer.` : 'Every page RankPilot can improve is being worked on or measured.'}${links.note}${waits}` };
  const c = await createCampaign({ siteUrl, source: 'paste', name: `Expert: ${next.pages.length} pages, ${new Date().toISOString().slice(0, 10)}`, urls: next.pages.map((p) => p.url) }, 'expert');
  if (next.hold.length) await updateCampaign(c.id, { fixes: { ...DEFAULT_FIXES, ...Object.fromEntries(next.hold.map((h) => [h.change, false])) } });
  await seedCampaign(c.id, { brief: '', notes: next.hold.map((h) => `Not used now: ${h.change.replace(/_/g, ' ')} (${h.why}).`), trend: null, pages: next.pages.map(({ verdict: _v, gain: _g, type: _t, linkTo: _l, ...p }) => p) });
  await setAutoPublish(c.id, publish);
  await startDrafts(c.id);
  await ExpertStudy.updateOne({ siteUrl }, { $set: { 'data.acted': { at: new Date(), campaignId: c.id, pages: next.pages.length, links: links.n } } });
  return { pages: next.pages.length, campaignId: c.id, links: links.n, note: `${next.pages.length} pages are being improved, those with the most to gain first.${links.note}${waits}` };
}
