import { logger } from '../../../shared/logger';
import type { PageFocus } from '../../autopilot/types';
import { DEFAULT_FIXES, createCampaign, seedCampaign, setAutoPublish, startDrafts, updateCampaign } from '../../campaigns/service';
import { pathKey } from '../../github/editor/overrides';
import { publishLinks } from '../../github/services/publishService';
import { MAX_PAGES_PER_PR } from '../../github/services/rollingService';
import { restingPages, waitingFor } from '../../results/services/ledger';
import { terms } from '../engine/demand';
import { hash, pageKey } from '../engine/facts';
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
}

/** Titles and descriptions decide clicks. They are not why Google stopped showing a whole site, so they wait until it does again. */
const WORDING = ['replace_title', 'replace_meta_description'];

/**
 * The pages to work on next, in the order of the clicks they can bring, each with what it needs. Null while the site has
 * no finished study.
 */
export async function picks(siteUrl: string, limit: number, leaveOut: string[] = []): Promise<Picks | null> {
  const study = (await ExpertStudy.findOne({ siteUrl, 'data.judgedAt': { $exists: true } }, { 'data.health': 1, 'data.learned': 1 }).lean()) as LeanDoc | null;
  if (!study) return null;
  const down = ['collapsed', 'falling'].includes((study.data.health as Health | null)?.state ?? '');
  const hold = [
    ...((study.data.learned ?? []) as Lesson[]).filter((l) => l.stopped).map((l) => ({ change: l.change, why: `it did worse on ${l.worse} pages of this site and better on ${l.better}` })),
    ...(down ? WORDING.map((change) => ({ change, why: 'the whole site is shown less by Google, and new wording does not repair that' })) : []),
  ];
  const rows = (await ExpertPage.find({ siteUrl, who: 'rankpilot', focus: { $ne: null }, url: { $nin: leaveOut }, verdict: { $nin: down ? ['click', 'unseen'] : ['unseen'] } }).sort({ order: 1 }).limit(limit).lean()) as LeanDoc[];
  return { hold, pages: rows.map((r) => ({ url: r.url, name: r.name, type: r.type, verdict: r.verdict, gain: r.gain, why: r.why, ...(r.focus as Focus) })) };
}

/** Pages that Google ignores or ranks low get links from pages of the site it already shows, the closest ones first. */
export async function linksFor(siteUrl: string, targets: { url: string; name: string; type: string; linkTo: string | null }[]): Promise<{ from: string; to: string; text: string }[]> {
  if (!targets.length) return [];
  const [pages, resting] = await Promise.all([
    ExpertPage.find({ siteUrl, verdict: { $nin: ['fix', 'off', 'working', 'not_in_google', 'unseen', 'merge'] } }, { url: 1, name: 1, type: 1, impressions: 1, links: 1 }).sort({ impressions: -1, order: 1 }).limit(3000).lean() as Promise<LeanDoc[]>,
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
    const own = [...words.get(t.url)!].filter((w) => (spread.get(w) ?? 0) <= Math.max(3, pages.length * 0.3));
    const close = pages
      .filter((p) => pageKey(p.url) !== key && !(p.links as number[] | undefined)?.includes(hash(key)) && !resting.has(pathKey(p.url)) && (given.get(p.url) ?? 0) < 3)
      .map((p) => {
        const parent = key.startsWith(`${pageKey(p.url)}/`) && pageKey(p.url).includes('/') ? 1 : 0;
        const shared = own.filter((w) => words.get(p.url)!.has(w)).length / Math.max(1, own.length);
        const sibling = p.type === t.type ? 0.2 : 0;
        return { p, score: (parent + shared + sibling) * Math.log10(10 + Number(p.impressions)) };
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
/**
 * Takes up the next pages: one campaign that drafts what each page needs, checks it and adds it to the open pull request.
 * Nothing is merged. Stops while 100 pages wait for an answer.
 */
export async function act(siteUrl: string, publish: { installationId: number; repo: string; base?: string; userId: string }): Promise<Acted | null> {
  const room = MAX_PAGES_PER_PR - (await waitingFor(siteUrl)).pages;
  const next = await picks(siteUrl, Math.min(PER_TURN, Math.max(0, room)));
  if (!next) return null;
  if (!next.pages.length) return { pages: 0, campaignId: null, links: 0, note: room <= 0 ? `${MAX_PAGES_PER_PR} changed pages wait for your answer.` : 'Every page RankPilot can improve is being worked on or measured.' };
  const c = await createCampaign({ siteUrl, source: 'paste', name: `Expert: ${next.pages.length} pages, ${new Date().toISOString().slice(0, 10)}`, urls: next.pages.map((p) => p.url) }, 'expert');
  if (next.hold.length) await updateCampaign(c.id, { fixes: { ...DEFAULT_FIXES, ...Object.fromEntries(next.hold.map((h) => [h.change, false])) } });
  await seedCampaign(c.id, { brief: '', notes: next.hold.map((h) => `Not used now: ${h.change.replace(/_/g, ' ')} (${h.why}).`), trend: null, pages: next.pages.map(({ verdict: _v, gain: _g, type: _t, linkTo: _l, ...p }) => p) });
  await setAutoPublish(c.id, publish);
  await startDrafts(c.id);
  // links need no writing, so they are in the pull request within the minute
  let links = 0;
  let linkNote = '';
  const wanted = await linksFor(siteUrl, next.pages.filter((p) => ['not_in_google', 'grow', 'merge'].includes(p.verdict)).slice(0, 10));
  if (wanted.length) {
    try {
      const o = await publishLinks({ ...publish, links: wanted });
      links = o.pullRequest ? o.counts.applied : 0;
      linkNote = links ? ` ${links} links to pages Google overlooks were added to pull request #${o.pullRequest!.number}.` : '';
    } catch (e) {
      logger.warn({ siteUrl, err: (e as Error).message }, 'expert: the links could not be published');
    }
  }
  await ExpertStudy.updateOne({ siteUrl }, { $set: { 'data.acted': { at: new Date(), campaignId: c.id, pages: next.pages.length, links } } });
  return { pages: next.pages.length, campaignId: c.id, links, note: `${next.pages.length} pages are being improved, those with the most to gain first.${linkNote}` };
}
