/**
 * Trends: for a topic ("Sector 56 Gurgaon"), reads what Google's top 10, Reddit and Quora say people want, counts it into
 * tags, finds the pages of the site those tags point at, and starts a campaign for them with a brief the draft writer
 * uses. The campaign then follows the usual steps: drafts, the checks, and a pull request (never merged by RankPilot).
 */
import { AppError, NotFoundError } from '../../shared/errors';
import { createCampaign, seedCampaign } from '../campaigns/service';
import { InventoryPage } from '../url-inventory/models';
import { buildTrendBrief, extractTags, KIND_LABEL, pageKind, pickTargets, topicKind, type PageKind, type Tag, type TargetGroup } from './engine';
import { TrendRun, type LeanDoc } from './models';
import { measure } from './discover';
import { rankPhrases, takeDistinct } from './phrases';
import { gather } from './sources';

export const keyOf = (t: string) => t.toLowerCase().replace(/\s+/g, ' ').trim();
const hostOf = (siteUrl: string) => (siteUrl.startsWith('sc-domain:') ? siteUrl.slice(10) : siteUrl.replace(/^https?:\/\//i, '').replace(/\/.*$/, '')).replace(/^www\./, '');

function view(d: LeanDoc): Record<string, any> & { id: string } {
  const { _id, ...rest } = d;
  return { id: String(_id), ...rest };
}

/** The site's own pages, with their views, for matching tags to pages. */
/** The same website is stored as sc-domain:host or https://host/ or https://www.host/ depending on where it was added, so match them all. */
function siteForms(siteUrl: string): string[] {
  const host = hostOf(siteUrl);
  return [...new Set([siteUrl, `sc-domain:${host}`, `https://${host}/`, `https://www.${host}/`, `http://${host}/`, `http://www.${host}/`, `https://${host}`, `https://www.${host}`])];
}

async function sitePages(siteUrl: string) {
  const rows = (await InventoryPage.find({ siteUrl: { $in: siteForms(siteUrl) }, missingSince: null }, { _id: 0, url: 1, impressions: 1, clicks: 1 }).limit(20_000).lean()) as LeanDoc[];
  return rows.map((r) => ({ url: r.url as string, impressions: (r.impressions as number) ?? 0, clicks: (r.clicks as number) ?? 0 }));
}

/** "/developer/signature-global" -> "Signature Global": developer names the site already has pages for. */
export const developersOf = (pages: { url: string }[]): string[] =>
  pages
    .filter((p) => pageKind(p.url) === 'developer')
    .map((p) => p.url.split('/').filter(Boolean).pop() ?? '')
    .map((s) => s.replace(/-(limited|ltd|pvt|group|developers?|builders?|realty|properties|infra|infrastructure)$/g, '').replace(/-/g, ' ').trim())
    .filter((s) => s.length >= 2 && s.length <= 40)
    .map((s) => s.replace(/\b\w/g, (c) => c.toUpperCase()));

export interface RunTrend {
  siteUrl: string;
  topic: string;
  /** which kind of page the topic is about; worked out from the topic when left out */
  kind?: PageKind;
}

export async function runTrend(input: RunTrend) {
  const topic = input.topic.trim().replace(/\s+/g, ' ');
  if (topic.length < 3) throw new AppError(400, 'VALIDATION_ERROR', 'Give a topic to look up, for example a place, a product or a question.');
  const pages = await sitePages(input.siteUrl);
  const extraDevelopers = developersOf(pages);
  const g = await gather(topic, hostOf(input.siteUrl));
  const live = Object.values(g.report).filter((r) => r.ok).length;
  if (!live) {
    const why = Object.entries(g.report).map(([k, r]) => `${k}: ${r.note ?? 'nothing came back'}`).join(' ');
    throw new AppError(503, 'NO_TREND_DATA', `None of the sources gave anything. ${why}`);
  }
  const kind = input.kind ?? topicKind(topic, extraDevelopers);
  const result = extractTags(g.signals, { extraDevelopers, topic });
  const groups = pickTargets(pages, result, kind);
  const notes: string[] = [];
  for (const [k, r] of Object.entries(g.report)) if (!r.ok) notes.push(`${k[0]!.toUpperCase()}${k.slice(1)} gave nothing: ${r.note ?? 'no reason given'}`);
  if (!pages.length) notes.push('The site has no pages in the inventory yet, so no page could be matched. Run the URL inventory first.');
  // the phrases people search, with Keyword Planner's monthly figures where a source has them
  const topical = rankPhrases(g.phrases).slice(0, 25);
  const m = await measure(topical.map((p) => p.keyword));
  if (m.note) notes.push(m.note);
  const searches = takeDistinct(rankPhrases(g.phrases.filter((c) => topical.some((p) => p.keyword === c.keyword)), m.rows), 15);
  const sourceNotes = Object.entries(g.report).filter(([, r]) => !r.ok).map(([k]) => `${k} had no data.`);
  const brief = buildTrendBrief({ topic, kind, tags: result.tags, questions: result.questions, titles: g.titles, sourceNotes, searches });
  const doc = await TrendRun.create({
    siteUrl: input.siteUrl,
    topic,
    topicKey: keyOf(topic),
    kind,
    sources: g.report,
    tags: result.tags.slice(0, 30),
    context: result.context,
    questions: result.questions,
    targets: groups,
    brief,
    searches,
    ownRank: g.ownRank,
    notes,
  });
  return view(doc.toObject() as LeanDoc);
}

export async function getTrend(id: string) {
  const d = (await TrendRun.findById(id).lean()) as LeanDoc | null;
  if (!d) throw new NotFoundError('Trend run');
  return view(d);
}

export async function listTrends(siteUrl?: string, limit = 30) {
  const docs = (await TrendRun.find(siteUrl ? { siteUrl } : {}, { tags: 0, context: 0, questions: 0, targets: 0, brief: 0 }).sort({ createdAt: -1 }).limit(Math.max(1, Math.min(100, limit))).lean()) as LeanDoc[];
  return docs.map(view);
}

export interface TrendCampaignInput {
  /** which kinds of page to change; the kind the topic is about when left out */
  kinds?: PageKind[];
  /** or exact pages, which must be among the run's targets */
  urls?: string[];
  /** include pages that were only the best of their kind and matched no tag */
  includeFallback?: boolean;
}

/** The pages a campaign would take, by the choice made: exact pages, or whole kinds. */
export function chooseUrls(targets: TargetGroup[], b: TrendCampaignInput): string[] {
  const all = targets.flatMap((g) => g.pages);
  if (b.urls?.length) {
    const ok = new Set(all.map((p) => p.url));
    return [...new Set(b.urls.filter((u) => ok.has(u)))];
  }
  const kinds = b.kinds?.length ? new Set(b.kinds) : new Set(targets.filter((g) => g.primary).map((g) => g.kind));
  return [...new Set(targets.filter((g) => kinds.has(g.kind)).flatMap((g) => g.pages).filter((p) => b.includeFallback || !p.fallback).map((p) => p.url))];
}

/**
 * Starts a campaign for the pages the tags point at. It stops at step 3 (pick the changes) with the trend brief already
 * attached, so the drafts use what people are asking for. Nothing is published until a person reviews and publishes.
 * `pages` are the ones the topic is about (the automatic run finds them in the whole site, not only among the tags' pages).
 */
export async function createTrendCampaign(id: string, b: TrendCampaignInput, actor: string, pages?: string[]) {
  const run = (await TrendRun.findById(id).lean()) as LeanDoc | null;
  if (!run) throw new NotFoundError('Trend run');
  const urls = pages ?? chooseUrls((run.targets ?? []) as TargetGroup[], b);
  if (!urls.length) throw new AppError(400, 'NO_PAGES', 'No page was chosen. Tick pages that match, or include the best pages of the kind.');
  const camp = await createCampaign({ siteUrl: run.siteUrl, name: `Trending: ${run.topic}`, source: 'paste', urls, useAi: true }, actor);
  const top = ((run.tags ?? []) as Tag[]).slice(0, 8).map((t) => ({ label: t.label, kind: t.kind, score: t.score, sources: t.sources }));
  const out = await seedCampaign(camp.id, { brief: run.brief as string, notes: (run.notes ?? []) as string[], trend: { focus: { topic: run.topic, phrases: ((run.searches ?? []) as { keyword: string }[]).slice(0, 8).map((s) => s.keyword), questions: ((run.questions ?? []) as { text: string }[]).slice(0, 8).map((q) => q.text) }, id: String(run._id), topic: run.topic, kind: run.kind, kindLabel: KIND_LABEL[run.kind as PageKind] ?? run.kind, tags: top, sources: run.sources } });
  await TrendRun.updateOne({ _id: run._id }, { $set: { campaignId: camp.id } });
  return out;
}
