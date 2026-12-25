/**
 * Campaigns: the five steps of the analyze page. A person picks pages (a URL group from the inventory, Search
 * Console's page-2 pages, or a pasted list), sees who ranks above them and what those pages have, switches kinds of
 * change on or off, checks the drafts (made by autopilot in small batches, then checked like the closed loop's), and
 * publishes: the changes join the site's open pull request. Once it is merged and the pages show the change, search
 * engines are told and the results are measured for 28 days (results/services/follow.ts).
 * Every figure shown comes from Search Console, the inventory, Google's results or a page that was read; nothing is
 * estimated without saying so.
 */
import { config } from '../../config';
import { logger } from '../../shared/logger';
import { AppError, NotFoundError } from '../../shared/errors';
import { hasTime } from '../../shared/runtime/background';
import { Approval } from '../approvals/models';
import { holdSensitiveChanges, unapprovedChanges } from '../approvals/services/approvalService';
import { autopilotHooks, getRun, startAutopilot } from '../autopilot/services/autopilotService';
import { autopilotBody, type PageFocus } from '../autopilot/types';
import { linkGap, referringDomains } from '../backlinks/services/core';
import { publishHandoff } from '../github/services/publishService';
import { createHandoff, decideMany, getHandoff } from '../handoff/services/handoffService';
import type { HandoffPack } from '../handoff/types';
import { ExpertStudy } from '../expert/models';
import { followHooks } from '../results/services/follow';
import { PageDraftDoc } from '../page-draft-generator/models';
import { AI_MAX_PAGES } from '../page-draft-generator/services/draftService';
import { CHANGE_TYPES } from '../page-draft-generator/types';
import { services as scraperServices } from '../scraper/services/container';
import type { ExtractedPage } from '../scraper/types';
import { latestSnapshot } from '../search-console/services/gscService';
import { normUrl } from '../seo-improvement-strategist/engine/searchConsole';
import { competitorSerpStatus, createCompetitorSerp } from '../competitor-benchmark/services/serpSource';
import { UsageTracker } from '../seo-research/providers/instrument';
import { MongoCacheStore } from '../seo-research/models';
import type { SerpProvider } from '../seo-research/providers/interfaces';
import { InventoryPage, InventorySite } from '../url-inventory/models';
import { summarize } from '../url-inventory/services/siteInventoryService';
import { verifyHandoff } from '../verification/service';
import { batchSize, buildBrief, compare, featuresOf, mainQuery, pageName, pathOf, statusOf, templateLabel, topShare, type Idea, type PageFeatures, type PageStatus } from './engine';
import { analyzeSnapshot, crawlSnapshot } from '../serp-snapshots/pages';
import { captureSnapshot } from '../serp-snapshots/service';
import { Campaign, type LeanDoc } from './models';
import type { StepResult } from './notify';

export const MAX_CAMPAIGN_PAGES = 1000;

export const campaignDeps = {
  scrape: async (url: string): Promise<ExtractedPage> => (await scraperServices.scrape.scrape(url, { timeoutMs: 25_000, minWords: 30 })).page,
  /**
   * Real Google results only, from the same source as the competitor analysis (the free search chain, or DataForSEO if
   * chosen). Never the research module's sample provider: without a service, step 2 says so instead of showing results.
   */
  serp: (_domain: string): SerpProvider | undefined => createCompetitorSerp({ tracker: new UsageTracker(), cache: new MongoCacheStore(), maxSerpRequests: 10 }) ?? undefined,
  /** searches checked in step 2 (the free Google-results allowance is small) */
  maxSearches: 5,
  /** competitor pages read and compared with ours */
  maxCompare: 3,
  now: () => Date.now(),
};

/** The kinds of change a campaign can switch on, in the order the page shows them. */
export const FIX_GROUPS: { title: string; note: string; items: { type: string; name: string; scope: string }[] }[] = [
  {
    title: 'What Google shows in search',
    note: 'The title and description people see before they click. Short, specific, with the search words.',
    items: [
      { type: 'replace_title', name: 'Search title', scope: 'Every page; written per page' },
      { type: 'replace_meta_description', name: 'Search description', scope: 'Every page; written per page' },
      { type: 'replace_h1', name: 'Main heading (H1)', scope: 'When it does not match the search' },
    ],
  },
  {
    title: 'Content on the page',
    note: 'New text only uses figures from your own data; a sentence with a figure we cannot find is left out.',
    items: [
      { type: 'insert_section', name: 'New sections (more detail, questions and answers)', scope: 'Where the top pages cover more' },
      { type: 'rewrite_text', name: 'Clearer text in existing sections', scope: 'Thin or unclear paragraphs' },
      { type: 'rename_heading', name: 'Headings that match the search', scope: 'Vague headings' },
      { type: 'add_table', name: 'Tables of prices and listings', scope: 'Filled from your feed' },
    ],
  },
  {
    title: 'Links and images',
    note: 'Links help Google find pages it has not crawled. Images: your own or licensed, never from other portals.',
    items: [
      { type: 'insert_link', name: 'Links to related pages', scope: 'Nearby sectors, projects and guides' },
      { type: 'add_visual_spec', name: 'Image briefs', scope: 'What photo to add and its alt text (a person adds the photo)' },
    ],
  },
  {
    title: 'Page template',
    note: 'One change in the code fixes every page of the group at once. A developer reviews it in the pull request.',
    items: [{ type: 'developer_task', name: 'Template tasks (markup, breadcrumbs, speed)', scope: 'Listed for a developer; never merged on its own' }],
  },
];

export const DEFAULT_FIXES: Record<string, boolean> = Object.fromEntries(CHANGE_TYPES.map((t) => [t, t !== 'developer_task']));
export const DEFAULT_SUBMIT = { github: true, sitemap: true, indexnow: true, inspect: true, track: true };

const hostOf = (siteUrl: string): string => {
  if (siteUrl.startsWith('sc-domain:')) return siteUrl.slice('sc-domain:'.length).toLowerCase();
  try {
    return new URL(siteUrl).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return siteUrl.toLowerCase();
  }
};

// ------------------------------------------------------------------ step 1: pages

interface SnapPage {
  url: string;
  clicks: number;
  impressions: number;
  position: number;
  prev: { clicks: number } | null;
  queries?: { query: string; impressions: number; position: number; clicks: number }[];
}

async function snapshotIndex(siteUrl: string): Promise<{ at: string | null; days: number | null; byUrl: Map<string, SnapPage> }> {
  const s = await latestSnapshot(siteUrl).catch(() => null);
  const pages = ((s?.pages ?? []) as SnapPage[]).filter((p) => p?.url);
  return { at: s?.createdAt ? new Date(s.createdAt).toISOString() : null, days: (s?.days as number | undefined) ?? null, byUrl: new Map(pages.map((p) => [normUrl(p.url), p])) };
}

/** URL groups with how many of their pages Google has, from the inventory. */
export async function categories(siteUrl: string) {
  const site = (await InventorySite.findOne({ siteUrl }, { summary: 1, lastRunAt: 1 }).lean()) as LeanDoc | null;
  const summary = site?.summary ?? (await summarize(siteUrl));
  const templates = ((summary?.templates ?? []) as { template: string; total: number; impressions: number; A: number; B: number; C: number; D: number; unknown: number }[]).filter((t) => t.total > 0);
  return {
    siteUrl,
    total: summary?.total ?? 0,
    inspected: summary?.inspected ?? 0,
    lastRunAt: site?.lastRunAt ?? null,
    groups: templates.map((t) => ({ template: t.template, label: templateLabel(t.template), total: t.total, inGoogle: t.A + t.B, notInGoogle: t.C + t.D, unchecked: t.unknown, impressions: t.impressions })),
  };
}

export type CandidateFilter = 'all' | 'in' | 'out' | 'unchecked' | 'p2' | 'few' | 'falling';

export interface CandidateRow {
  url: string;
  name: string;
  path: string;
  status: PageStatus;
  reason: string;
  needs: string;
  position: number | null;
  clicks: number | null;
  impressions: number | null;
  falling: boolean;
}

/** The pages of one source, best chance first, with Search Console figures where Google has any. */
export async function candidates(q: { siteUrl: string; source: 'template' | 'gsc' | 'paste'; template?: string; urls?: string[]; filter: CandidateFilter; page: number; limit: number }) {
  const snap = await snapshotIndex(q.siteUrl);
  let inv: LeanDoc[] = [];
  let urls: string[] = [];
  if (q.source === 'template') {
    if (!q.template) throw new AppError(400, 'TEMPLATE_REQUIRED', 'Choose a group of pages.');
    inv = (await InventoryPage.find({ siteUrl: q.siteUrl, template: q.template, missingSince: null }, { _id: 0, url: 1, bucket: 1, reason: 1, action: 1, impressions: 1, clicks: 1 }).limit(5000).lean()) as LeanDoc[];
    urls = inv.map((p) => p.url as string);
  } else if (q.source === 'gsc') {
    // Google's page 2: positions 8 to 20 with real impressions, the pages a small push moves onto page 1
    urls = [...snap.byUrl.values()].filter((p) => p.position >= 8 && p.position <= 20 && p.impressions >= 50).sort((a, b) => b.impressions - a.impressions).slice(0, 500).map((p) => p.url);
    inv = (await InventoryPage.find({ siteUrl: q.siteUrl, url: { $in: urls } }, { _id: 0, url: 1, bucket: 1, reason: 1, action: 1, impressions: 1, clicks: 1 }).lean()) as LeanDoc[];
  } else {
    urls = [...new Set((q.urls ?? []).map((u) => u.trim()).filter(Boolean))].slice(0, MAX_CAMPAIGN_PAGES);
    inv = (await InventoryPage.find({ siteUrl: q.siteUrl, url: { $in: urls } }, { _id: 0, url: 1, bucket: 1, reason: 1, action: 1, impressions: 1, clicks: 1 }).lean()) as LeanDoc[];
  }
  const invBy = new Map(inv.map((p) => [normUrl(p.url), p]));
  const all: CandidateRow[] = urls.map((u) => {
    const i = invBy.get(normUrl(u));
    const s = snap.byUrl.get(normUrl(u));
    // a page with impressions is in Google whatever the inventory has not checked yet
    const status: PageStatus = s && s.impressions > 0 ? 'in' : statusOf(i?.bucket);
    return {
      url: u,
      name: pageName(u),
      path: pathOf(u),
      status,
      reason: i?.reason ?? (s ? 'Shown in Google search.' : 'Not checked with URL Inspection yet.'),
      needs: i?.action ?? '',
      position: s ? Math.round(s.position * 10) / 10 : null,
      clicks: s ? s.clicks : null,
      impressions: s ? s.impressions : null,
      falling: Boolean(s?.prev && s.prev.clicks > 0 && s.clicks < s.prev.clicks * 0.8),
    };
  });
  // best chance first: page 2 (8-20) with impressions, then other pages Google shows, then the rest
  const chance = (r: CandidateRow) => (r.position !== null && r.position >= 4 && r.position <= 20 ? 2 : r.impressions ? 1 : 0) * 1e9 + (r.impressions ?? 0);
  all.sort((a, b) => chance(b) - chance(a) || a.path.localeCompare(b.path));
  const counts = { in: 0, out: 0, unchecked: 0 };
  for (const r of all) counts[r.status]++;
  const keep = (r: CandidateRow): boolean => {
    switch (q.filter) {
      case 'in':
      case 'out':
      case 'unchecked':
        return r.status === q.filter;
      case 'p2':
        return r.position !== null && r.position >= 8 && r.position <= 20;
      case 'few':
        return r.impressions !== null && r.impressions >= 100 && (r.clicks ?? 0) < 10;
      case 'falling':
        return r.falling;
      default:
        return true;
    }
  };
  const filtered = all.filter(keep);
  const start = (q.page - 1) * q.limit;
  return { total: all.length, shown: filtered.length, counts, page: q.page, limit: q.limit, snapshotAt: snap.at, snapshotDays: snap.days, rows: filtered.slice(start, start + q.limit) };
}

// ------------------------------------------------------------------ create, read, update

export interface CreateCampaign {
  siteUrl: string;
  name?: string;
  source: 'template' | 'gsc' | 'paste';
  template?: string;
  urls?: string[];
  /** all pages of the source except these */
  allExcept?: string[];
  useAi?: boolean;
}

export async function createCampaign(b: CreateCampaign, actor: string) {
  let urls: string[];
  if (b.allExcept) {
    const all = await candidates({ siteUrl: b.siteUrl, source: b.source, template: b.template, urls: b.urls, filter: 'all', page: 1, limit: MAX_CAMPAIGN_PAGES });
    const out = new Set(b.allExcept.map(normUrl));
    urls = all.rows.map((r) => r.url).filter((u) => !out.has(normUrl(u)));
  } else urls = [...new Set((b.urls ?? []).map((u) => u.trim()).filter(Boolean))];
  if (!urls.length) throw new AppError(400, 'NO_PAGES', 'Choose at least one page.');
  if (urls.length > MAX_CAMPAIGN_PAGES) throw new AppError(400, 'TOO_MANY_PAGES', `A campaign takes at most ${MAX_CAMPAIGN_PAGES} pages. Untick some, or split the group.`);
  const name = b.name?.trim() || (b.source === 'template' && b.template ? templateLabel(b.template) : b.source === 'gsc' ? 'Page 2 in Google' : 'My list of pages');
  const doc = await Campaign.create({ siteUrl: b.siteUrl, name, source: b.source, template: b.template ?? null, urls, stage: 'competitors', fixes: { ...DEFAULT_FIXES }, submit: { ...DEFAULT_SUBMIT }, useAi: b.useAi ?? true, actor });
  return serialize(doc.toObject() as LeanDoc);
}

const STEP_OF: Record<string, number> = { pages: 1, competitors: 2, fixes: 3, drafting: 4, review: 4, published: 5 };
const stepOf = (stage: string) => STEP_OF[stage] ?? 1;

export function serialize(c: LeanDoc) {
  const batches = (c.batches ?? []) as LeanDoc[];
  return {
    id: String(c._id),
    siteUrl: c.siteUrl,
    name: c.name,
    source: c.source,
    template: c.template,
    pages: (c.urls ?? []).length,
    urls: c.urls ?? [],
    stage: c.stage,
    step: stepOf(c.stage),
    useAi: c.useAi,
    fixes: { ...DEFAULT_FIXES, ...(c.fixes ?? {}) },
    submit: { ...DEFAULT_SUBMIT, ...(c.submit ?? {}) },
    competitors: c.competitors ?? null,
    batches: batches.map((b) => ({ runId: b.runId, pages: (b.urls ?? []).length, status: b.status, handoffId: b.handoffId ?? null, held: (b.held ?? []).length, blocked: (b.blocked ?? []).length, note: b.note ?? null })),
    drafting: {
      batches: batches.length,
      pagesDone: batches.filter((b) => b.status === 'done' || b.status === 'failed').reduce((n, b) => n + (b.urls ?? []).length, 0),
      pagesStarted: batches.reduce((n, b) => n + (b.urls ?? []).length, 0),
    },
    published: c.published ?? null,
    notes: c.notes ?? [],
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
  };
}

export async function listCampaigns(siteUrl?: string) {
  const rows = (await Campaign.aggregate([
    { $match: siteUrl ? { siteUrl } : {} },
    { $sort: { updatedAt: -1 } },
    { $limit: 50 },
    { $addFields: { pageCount: { $size: { $ifNull: ['$urls', []] } } } },
    { $project: { urls: 0, competitors: 0 } },
  ])) as LeanDoc[];
  return rows.map((c) => {
    const s = serialize(c);
    const out = { ...s, pages: c.pageCount as number, urls: undefined };
    return { ...out, line: stageLine(out) };
  });
}

async function load(id: string): Promise<LeanDoc> {
  const c = (await Campaign.findById(id).lean()) as LeanDoc | null;
  if (!c) throw new NotFoundError('Campaign');
  return c;
}

export async function getCampaign(id: string) {
  await advanceCampaign(id).catch((err) => logger.warn({ err: (err as Error).message, campaignId: id }, 'campaign could not move on'));
  return serialize(await load(id));
}

export interface UpdateCampaign {
  name?: string;
  urls?: string[];
  fixes?: Record<string, boolean>;
  ideas?: Record<string, boolean>;
  submit?: Partial<typeof DEFAULT_SUBMIT>;
  useAi?: boolean;
  stage?: 'pages' | 'competitors' | 'fixes';
}

export async function updateCampaign(id: string, b: UpdateCampaign) {
  const c = await load(id);
  const locked = ['drafting', 'review', 'published'].includes(c.stage);
  if (locked && (b.urls || b.fixes || b.ideas || b.useAi !== undefined || b.stage)) throw new AppError(409, 'CAMPAIGN_LOCKED', 'The drafts are already being made; pages and changes can no longer be edited. Start a new campaign for other pages.');
  const set: Record<string, unknown> = {};
  if (b.name) set.name = b.name.trim().slice(0, 120);
  if (b.urls) {
    const urls = [...new Set(b.urls.map((u) => u.trim()).filter(Boolean))];
    if (!urls.length) throw new AppError(400, 'NO_PAGES', 'A campaign needs at least one page.');
    set.urls = urls.slice(0, MAX_CAMPAIGN_PAGES);
  }
  if (b.fixes) {
    const fixes = { ...DEFAULT_FIXES, ...(c.fixes ?? {}) };
    for (const [k, v] of Object.entries(b.fixes)) if ((CHANGE_TYPES as readonly string[]).includes(k)) fixes[k] = Boolean(v);
    set.fixes = fixes;
  }
  if (b.ideas && c.competitors?.ideas) {
    set['competitors.ideas'] = (c.competitors.ideas as Idea[]).map((i) => (i.id in b.ideas! ? { ...i, on: Boolean(b.ideas![i.id]) } : i));
  }
  if (b.submit) set.submit = { ...DEFAULT_SUBMIT, ...(c.submit ?? {}), ...Object.fromEntries(Object.entries(b.submit).map(([k, v]) => [k, Boolean(v)])), github: true };
  if (b.useAi !== undefined) set.useAi = b.useAi;
  if (b.stage) set.stage = b.stage;
  await Campaign.updateOne({ _id: c._id }, { $set: set });
  return serialize(await load(id));
}

export async function deleteCampaign(id: string) {
  const c = await load(id);
  if (c.stage === 'drafting') throw new AppError(409, 'CAMPAIGN_BUSY', 'Drafts are being made right now. Wait until they are done.');
  await Campaign.deleteOne({ _id: c._id });
  return { deleted: true };
}

// ------------------------------------------------------------------ step 2: who wins

interface Search {
  page: string;
  query: string;
  queryFrom: 'search_console' | 'address';
  ourPosition: number | null;
  ourPositionFrom: 'search_console' | 'results' | null;
  results: { position: number; title: string; url: string; domain: string }[];
  engine: string | null;
  error: string | null;
}

/**
 * Checks Google's top 10 for the main search of the campaign's strongest pages, reads the three best competitor pages
 * of the first search and compares them with ours, and lists the sites that link to those competitors but not to us.
 */
export async function runCompetitors(id: string) {
  const c = await load(id);
  if (['drafting', 'review', 'published'].includes(c.stage)) throw new AppError(409, 'CAMPAIGN_LOCKED', 'This campaign is past this step.');
  const ours = hostOf(c.siteUrl);
  const snap = await snapshotIndex(c.siteUrl);
  const notes: string[] = [];
  const pages = [...(c.urls as string[])]
    .map((u) => ({ url: u, s: snap.byUrl.get(normUrl(u)) }))
    .sort((a, b) => (b.s?.impressions ?? 0) - (a.s?.impressions ?? 0))
    .slice(0, campaignDeps.maxSearches);
  const serp = campaignDeps.serp(ours);
  const study = (await ExpertStudy.findOne({ siteUrl: c.siteUrl }, { 'data.profile.country': 1 }).lean()) as LeanDoc | null;
  const country = String(study?.data?.profile?.country ?? config.competitors.market.country);
  const searches: Search[] = [];
  if (!serp) notes.push(`The top 10 could not be checked: ${competitorSerpStatus().reason ?? 'no Google results service is set up.'}`);
  for (const p of pages) {
    const q = mainQuery(p.url, p.s?.queries);
    const gscQ = p.s?.queries?.find((x) => x.query === q.query);
    const base: Search = { page: p.url, query: q.query, queryFrom: q.from, ourPosition: gscQ ? Math.round(gscQ.position * 10) / 10 : null, ourPositionFrom: gscQ ? 'search_console' : null, results: [], engine: null, error: null };
    if (!serp) {
      searches.push(base);
      continue;
    }
    try {
      const r = await serp.getSearchResults({ keyword: q.query, target: { country, language: 'en' }, depth: 10 });
      base.engine = r.searchEngine;
      base.results = r.results.filter((x) => x.type !== 'other').slice(0, 10).map((x) => ({ position: x.position, title: x.title, url: x.url, domain: x.domain.replace(/^www\./, '') }));
      if (base.ourPosition === null) {
        const mine = base.results.find((x) => x.domain === ours || x.domain.endsWith(`.${ours}`));
        if (mine) {
          base.ourPosition = mine.position;
          base.ourPositionFrom = 'results';
        }
      }
    } catch (e) {
      base.error = (e as Error).message.slice(0, 200);
    }
    searches.push(base);
  }
  const failed = searches.filter((s) => s.error);
  if (failed.length) notes.push(`${failed.length} search${failed.length === 1 ? '' : 'es'} could not be checked: ${failed[0]!.error}`);

  // read the best competitor pages of the first search that has results, and our page, and compare
  let ideas: Idea[] = [];
  const read: { url: string; ok: boolean; note: string | null }[] = [];
  const first = searches.find((s) => s.results.length);
  let example: { page: string; query: string; us: PageFeatures | null; them: PageFeatures[] } | null = null;
  if (first) {
    // one page per competitor site, so the comparison is with different competitors
    const sites = new Set<string>();
    const others = first.results.filter((r) => {
      const d = r.domain.replace(/^www\./, '');
      if (d === ours || d.endsWith(`.${ours}`) || sites.has(d)) return false;
      sites.add(d);
      return true;
    }).slice(0, campaignDeps.maxCompare);
    const readOne = async (url: string): Promise<PageFeatures | null> => {
      try {
        const page = await campaignDeps.scrape(url);
        if ((page.content?.article?.wordCount ?? 0) < 30) {
          read.push({ url, ok: false, note: 'The page could not be read (blocked or almost empty).' });
          return null;
        }
        read.push({ url, ok: true, note: null });
        return featuresOf(url, page);
      } catch (e) {
        read.push({ url, ok: false, note: (e as Error).message.slice(0, 160) });
        return null;
      }
    };
    const us = await readOne(first.page);
    const them = (await Promise.all(others.map((o) => readOne(o.url)))).filter((f): f is PageFeatures => !!f);
    ideas = compare(first.query, us, them);
    example = { page: first.page, query: first.query, us, them };
    if (!them.length) notes.push('None of the top pages could be read, so there is nothing to compare yet.');
  }

  const share = topShare(searches, ours);
  // link gap against the sites that hold the top 3 most often
  const rivals = share.filter((s) => !s.ours && s.top3 > 0).slice(0, 5).map((s) => s.domain);
  let gap: { total: number; sites: { domain: string; linksTo: string[]; authority: number | null }[]; ourSites: number | null; note: string | null } | null = null;
  try {
    const g = rivals.length >= 2 ? await linkGap({ ours, competitors: rivals, min: 2, limit: 8 }) : null;
    const mine = await referringDomains(ours).catch(() => new Set<string>());
    gap = {
      total: g?.total ?? 0,
      sites: (g?.opportunities ?? []).map((o) => ({ domain: o.domain, linksTo: o.linksTo, authority: o.authority ?? null })),
      ourSites: mine.size || null,
      note: !g ? 'Fewer than two competitors hold the top 3, so there is no link gap to show.' : g.note,
    };
  } catch (e) {
    gap = { total: 0, sites: [], ourSites: null, note: (e as Error).message };
  }

  const brief = first ? buildBrief({ query: first.query, ourPosition: first.ourPosition, titles: first.results.filter((r) => r.domain !== ours && !r.domain.endsWith(`.${ours}`)).map((r) => r.title), ideas }) : null;
  const competitors = { at: new Date(campaignDeps.now()).toISOString(), searches, share, ideas, example, read, gap, notes, pagesChecked: pages.length, brief };
  // switched-on ideas switch their change type on in step 3
  const fixes = { ...DEFAULT_FIXES, ...(c.fixes ?? {}) };
  for (const i of ideas) if (i.on) fixes[i.changeType] = true;
  await Campaign.updateOne({ _id: c._id }, { $set: { competitors, fixes, stage: c.stage === 'pages' ? 'competitors' : c.stage } });
  return serialize(await load(id));
}

// ------------------------------------------------------------------ step 3 and 4: drafts in batches

const onTypes = (c: LeanDoc): string[] => Object.entries({ ...DEFAULT_FIXES, ...(c.fixes ?? {}) }).filter(([, v]) => v).map(([k]) => k);

async function startBatch(c: LeanDoc): Promise<string | null> {
  const done = new Set(((c.batches ?? []) as LeanDoc[]).flatMap((b) => (b.urls ?? []) as string[]).map(normUrl));
  const left = (c.urls as string[]).filter((u) => !done.has(normUrl(u)));
  if (!left.length) return null;
  const urls = left.slice(0, batchSize(c.useAi, AI_MAX_PAGES));
  const types = onTypes(c);
  const batch = new Set(urls.map(normUrl));
  const focused = ((c.competitors?.pages ?? []) as PageFocus[]).filter((p) => batch.has(normUrl(p.url)));
  const body = autopilotBody.parse({ siteUrl: c.siteUrl, urls, changeTypes: types.length ? types : undefined, useAi: c.useAi, autoApprove: true, campaignId: String(c._id), days: 28, top: 10, minImpressions: 1, competitorBrief: (c.competitors?.brief as string | null | undefined) ?? undefined, trendFocus: (c.competitors?.trend as { focus?: unknown } | undefined)?.focus ?? undefined, pageFocus: focused.length ? focused : undefined, leaveSensitiveAlone: true });
  const runId = await startAutopilot(body, `campaign:${c._id}`);
  await Campaign.updateOne({ _id: c._id }, { $push: { batches: { runId, urls, status: 'running', startedAt: new Date() } } });
  return runId;
}

/**
 * When a batch ends without a single accepted change, say where it stopped: the steps of the run (audit, plan, approve,
 * draft, accept) each record what they did, and the draft lists why each recommendation was not drafted.
 */
async function whyNoChanges(run: LeanDoc): Promise<string> {
  const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
  const steps = ((run.steps ?? []) as { name?: string; status?: string; detail?: string | null }[]).filter((s) => ['audit_pages', 'plan', 'approve', 'draft', 'accept'].includes(s.name ?? '') && s.detail);
  const lines = steps.map((s) => `${s.name}: ${clip(String(s.detail), 300)}`);
  try {
    if (run.draftId) {
      const d = (await PageDraftDoc.findById(run.draftId).lean()) as LeanDoc | null;
      const ai = (d?.report as { ai?: { note?: string | null; ran?: boolean; rejected?: { reason?: string }[] } } | undefined)?.ai;
      if (ai?.note) lines.push(`AI: ${clip(String(ai.note), 1600)}`);
      const nd = ((d?.report as { notDrafted?: { reason?: string; title?: string }[] } | undefined)?.notDrafted ?? []).slice(0, 4);
      for (const n of nd) lines.push(`not drafted (${clip(n.title ?? 'a recommendation', 60)}): ${clip(n.reason ?? 'no reason', 220)}`);
    }
  } catch {
    /* the reasons above are enough */
  }
  return lines.length ? `No change was made. ${lines.join(' | ')}` : 'No change could be drafted for these pages.';
}

/** Step 3's button: make the drafts. Starts the first batch; the rest follow one after another. */
export async function startDrafts(id: string) {
  const c = await load(id);
  if (!['competitors', 'fixes', 'pages'].includes(c.stage)) throw new AppError(409, 'ALREADY_DRAFTING', 'The drafts have already been started.');
  if (!onTypes(c).length) throw new AppError(400, 'NO_CHANGES_ON', 'Switch on at least one kind of change.');
  await Campaign.updateOne({ _id: c._id }, { $set: { stage: 'drafting' } });
  await startBatch({ ...c, stage: 'drafting' });
  return serialize(await load(id));
}

/**
 * Moves a campaign on: when the running batch's autopilot run has finished, its change pack is made, sensitive text is
 * held for a person, every change is checked, and the next batch starts. When every page has been drafted, the campaign
 * waits for the review. Safe to call often (one worker at a time).
 */
export async function advanceCampaign(id: string): Promise<boolean> {
  const now = new Date(campaignDeps.now());
  const c = (await Campaign.findOneAndUpdate({ _id: id, stage: 'drafting', $or: [{ lockUntil: null }, { lockUntil: { $lt: now } }] }, { $set: { lockUntil: new Date(now.getTime() + 120_000) } }, { new: true }).lean()) as LeanDoc | null;
  if (!c) return false;
  try {
    const batches = [...((c.batches ?? []) as LeanDoc[])];
    const i = batches.findIndex((b) => b.status === 'running');
    if (i < 0) {
      // nothing running: start the next batch, or finish
      if (!(await startBatch(c))) {
        await Campaign.updateOne({ _id: c._id }, { $set: { stage: 'review' } });
        await maybeAutoPublish(String(c._id));
      }
      return true;
    }
    const b = batches[i]!;
    const run = (await getRun(b.runId).catch(() => null)) as LeanDoc | null;
    if (!run || (run.status !== 'completed' && run.status !== 'failed')) return false;
    const upd: LeanDoc = { ...b, finishedAt: new Date() } as LeanDoc;
    if (run.status === 'failed' || !run.reauditId) {
      upd.status = run.status === 'failed' ? 'failed' : 'done';
      upd.note = run.status === 'failed' ? `Autopilot stopped: ${run.error?.message ?? 'unknown error'}` : (run.summary?.note ?? (await whyNoChanges(run)));
    } else {
      try {
        const handoffId = String((await createHandoff({ reauditId: run.reauditId, onlyVerified: false }, `campaign:${c._id}`))._id);
        const hold = await holdSensitiveChanges(handoffId, { loopId: null, cycleId: null, siteUrl: c.siteUrl, types: onTypes(c) });
        let blocked: string[] = [];
        let checks: unknown = null;
        try {
          const v = await verifyHandoff(handoffId, { siteUrl: c.siteUrl });
          blocked = v.problems.filter((p) => p.failed.length).map((p) => p.changeId);
          checks = v.counts;
        } catch (e) {
          // if the checks cannot run, nothing of this batch may be published
          const pack = (await getHandoff(handoffId)).report as HandoffPack;
          blocked = pack.pages.flatMap((p) => p.changes.map((x) => x.changeId));
          upd.note = `The checks could not run (${(e as Error).message}), so this batch is held back.`;
        }
        Object.assign(upd, { status: 'done', handoffId, held: hold.held, blocked, checks });
      } catch (e) {
        Object.assign(upd, { status: 'done', note: (e as Error).message });
      }
    }
    batches[i] = upd;
    await Campaign.updateOne({ _id: c._id }, { $set: { batches } });
    const fresh = { ...c, batches };
    if (!(await startBatch(fresh))) {
      await Campaign.updateOne({ _id: c._id }, { $set: { stage: 'review' } });
      await maybeAutoPublish(String(c._id));
    }
    return true;
  } finally {
    await Campaign.updateOne({ _id: c._id }, { $set: { lockUntil: null } });
  }
}

/**
 * A campaign made by the automatic run opens its pull request as soon as its drafts are checked. Text that states a
 * price, RERA detail, distance or date is still held for a person (publishCampaign leaves it out), and the pull request
 * is never merged. A failure is written to the campaign's notes, not thrown.
 */
async function maybeAutoPublish(id: string): Promise<void> {
  const c = await load(id).catch(() => null);
  const cfg = c?.autoPublish as { installationId: number; repo: string; base?: string; userId: string } | null | undefined;
  if (!c || !cfg || c.stage !== 'review') return;
  try {
    await publishCampaign(id, { installationId: cfg.installationId, repo: cfg.repo, base: cfg.base, userId: cfg.userId, readBy: null });
  } catch (e) {
    logger.warn({ err: (e as Error).message, campaignId: id }, 'campaign: the automatic pull request could not be opened');
    await Campaign.updateOne({ _id: c._id }, { $push: { notes: `The pull request could not be opened automatically: ${(e as Error).message.slice(0, 200)}. Open it from step 5.` } });
  }
}

/** Turns on opening the pull request by itself when the drafts are done. */
export async function setAutoPublish(id: string, cfg: { installationId: number; repo: string; base?: string; userId: string }) {
  await Campaign.updateOne({ _id: id }, { $set: { autoPublish: cfg } });
}

/** Campaigns that are drafting move on when a run finishes, and from the cron tick. */
export async function advanceDraftingCampaigns(deadline = Number.POSITIVE_INFINITY): Promise<number> {
  const ids = ((await Campaign.find({ stage: 'drafting' }, { _id: 1 }).sort({ updatedAt: 1 }).limit(20).lean()) as LeanDoc[]).map((c) => String(c._id));
  let n = 0;
  for (const id of ids) {
    if (!hasTime(deadline, 60_000)) break; // opening a pull request can take most of a minute
    if (await advanceCampaign(id).catch(() => false)) n++;
  }
  return n;
}

autopilotHooks.listeners.push(async (runId: string) => {
  const c = (await Campaign.findOne({ stage: 'drafting', 'batches.runId': runId }, { _id: 1 }).lean()) as LeanDoc | null;
  if (c) await advanceCampaign(String(c._id));
});

/** Step 4: every drafted change with its checks, what waits for a person, and the audit scores before and after. */
export async function reviewCampaign(id: string) {
  const c = await load(id);
  const batches = (c.batches ?? []) as LeanDoc[];
  const pages: { pageUrl: string; name: string; scoreBefore: number | null; scoreAfter: number | null; changes: { changeId: string; handoffId: string; type: string; before: string | null; after: string; status: 'ready' | 'waits' | 'held' | 'off' | 'worse'; why: string | null }[] }[] = [];
  const types = new Set(onTypes(c));
  const handoffIds = batches.map((b) => b.handoffId).filter(Boolean) as string[];
  const approvals = handoffIds.length ? ((await Approval.find({ handoffId: { $in: handoffIds } }).sort({ createdAt: 1 }).lean()) as LeanDoc[]) : [];
  const apBy = new Map(approvals.map((a) => [`${a.handoffId}:${a.changeId}`, a]));
  for (const b of batches) {
    if (!b.handoffId) continue;
    const pack = (await getHandoff(b.handoffId).catch(() => null))?.report as HandoffPack | undefined;
    if (!pack) continue;
    const blocked = new Set((b.blocked ?? []) as string[]);
    for (const p of pack.pages) {
      pages.push({
        pageUrl: p.pageUrl,
        name: pageName(p.pageUrl),
        scoreBefore: p.scores.before?.seo ?? null,
        scoreAfter: p.scores.after?.seo ?? null,
        changes: p.changes.map((x) => {
          const ap = apBy.get(`${b.handoffId}:${x.changeId}`);
          let status: 'ready' | 'waits' | 'held' | 'off' | 'worse' = 'ready';
          let why: string | null = null;
          if (!types.has(x.type)) { status = 'off'; why = 'This kind of change is switched off.'; }
          else if (x.verdict.doNotPublish) { status = 'worse'; why = x.verdict.explanation; }
          else if (blocked.has(x.changeId)) { status = 'held'; why = 'It failed a check (see Checks).'; }
          else if (ap && ap.status === 'pending') { status = 'waits'; why = (ap.reasons ?? []).join('; ') || 'States a price, RERA number, distance or date.'; }
          else if (ap && ap.status === 'rejected') { status = 'held'; why = 'Left out by a person.'; }
          return { changeId: x.changeId, handoffId: b.handoffId, type: x.type, before: x.before, after: x.after, status, why, approvalId: ap ? String(ap._id) : null };
        }),
      });
    }
  }
  const all = pages.flatMap((p) => p.changes);
  const count = (s: string) => all.filter((x) => x.status === s).length;
  const scored = pages.filter((p) => p.scoreBefore !== null && p.scoreAfter !== null);
  const mid = scored.length ? [...scored].sort((a, b) => a.scoreBefore! - b.scoreBefore!)[Math.floor(scored.length / 2)]! : null;
  return {
    campaign: serialize(c),
    counts: { pages: pages.length, ready: count('ready'), waits: count('waits'), held: count('held'), worse: count('worse'), off: count('off') },
    middle: mid ? { page: mid.pageUrl, before: mid.scoreBefore, after: mid.scoreAfter } : null,
    waiting: approvals.filter((a) => a.status === 'pending').map((a) => ({ id: String(a._id), pageUrl: a.pageUrl, type: a.type, text: a.text, reasons: a.reasons ?? [], basis: a.basis ?? null })),
    pages,
  };
}

// ------------------------------------------------------------------ step 5: publish, then tell Google

export interface PublishCampaign {
  installationId: number;
  repo: string;
  base?: string;
  userId: string;
  submit?: Partial<typeof DEFAULT_SUBMIT>;
  /** the GitHub name of the person who read the drafts and pressed Publish; null for the automatic run */
  readBy?: string | null;
}

interface BatchPr {
  batch: number;
  number: number | null;
  url: string | null;
  applied: number;
  pages: number;
  note: string | null;
}

/** What happens after the merge, said when the pull request is opened. The follow job (results/services/follow.ts) does it. */
const LATER: Record<'sitemap' | 'indexnow' | 'inspect' | 'track', { name: string; detail: string }> = {
  sitemap: { name: 'Ask Google to read the sitemaps again', detail: 'Happens by itself once the pull request is merged and the pages show the change.' },
  indexnow: { name: 'Tell Bing and others (IndexNow)', detail: 'Happens by itself once the pages show the change, so they never visit the old version.' },
  inspect: { name: 'Check the pages in Google again first', detail: 'RankPilot watches for Google\u2019s next visit from the moment the change is live.' },
  track: { name: 'Measure clicks for 28 days', detail: 'Counted from the day the change is live, next to similar pages nobody changed.' },
};

/**
 * Adds a campaign's checked changes to the site's open pull request (or opens it). Nothing is live yet: everything that
 * belongs after the merge is done by the follow job, from the day the pages really show the change.
 */
export async function publishCampaign(id: string, b: PublishCampaign) {
  const c = await load(id);
  if (c.stage === 'drafting') throw new AppError(409, 'STILL_DRAFTING', 'The drafts are still being made.');
  if (c.stage !== 'review' && c.stage !== 'published') throw new AppError(409, 'NOT_READY', 'Make and check the drafts first.');
  const submit = { ...DEFAULT_SUBMIT, ...(c.submit ?? {}), ...(b.submit ?? {}), github: true };
  const types = onTypes(c);
  const skip = (Object.keys(LATER) as (keyof typeof LATER)[]).filter((k) => !submit[k]);
  const prs: BatchPr[] = [];
  const batches = (c.batches ?? []) as LeanDoc[];
  let added = 0;
  for (let i = 0; i < batches.length; i++) {
    const bt = batches[i]!;
    if (!bt.handoffId || bt.publishedPr) {
      if (bt.publishedPr) prs.push({ batch: i + 1, number: bt.publishedPr.number, url: bt.publishedPr.url, applied: bt.publishedPr.applied ?? 0, pages: bt.publishedPr.pages ?? 0, note: 'Added earlier.' });
      continue;
    }
    const pack = (await getHandoff(bt.handoffId)).report as HandoffPack;
    const textOf = pack.pages.flatMap((p) => p.changes.map((x) => ({ changeId: x.changeId, type: x.type, text: x.after })));
    // held text goes only once a person approved it word for word
    const held = new Set((bt.held ?? []) as string[]);
    const notApproved = await unapprovedChanges(bt.handoffId, textOf.filter((t) => held.has(t.changeId)));
    const exclude = [...new Set([...notApproved, ...((bt.blocked ?? []) as string[])])];
    try {
      const out = await publishHandoff({ userId: b.userId, handoffId: bt.handoffId, installationId: b.installationId, repo: b.repo, base: b.base, dryRun: false, types, excludeChangeIds: exclude, source: { kind: 'campaign', id: String(c._id), skip }, readBy: b.readBy ?? null });
      const applied = out.pages.flatMap((p) => p.results.filter((r) => r.status === 'applied').map((r) => ({ id: r.changeId, page: p.pageUrl })));
      const pages = new Set(applied.map((a) => a.page)).size;
      const pr = out.pullRequest;
      prs.push({ batch: i + 1, number: pr?.number ?? null, url: pr?.url ?? null, applied: pr ? applied.length : 0, pages: pr ? pages : 0, note: pr ? null : (out.reason ?? out.note) });
      if (!pr) continue;
      batches[i] = { ...bt, waiting: false, publishedPr: { number: pr.number, url: pr.url, applied: applied.length, pages } } as LeanDoc;
      added += pages;
      // "published" is written when the pull request is merged
      if (applied.length) await decideMany(bt.handoffId, applied.map((a) => a.id), 'ready', `In pull request #${pr.number}, waiting for a person to merge it (campaign "${c.name}").`);
    } catch (e) {
      const full = e instanceof AppError && e.code === 'PR_FULL';
      if (full) batches[i] = { ...bt, waiting: true } as LeanDoc;
      prs.push({ batch: i + 1, number: null, url: null, applied: 0, pages: 0, note: e instanceof AppError && e.code === 'NOTHING_TO_PUBLISH' ? 'Nothing in this batch can be published (switched off, failed a check, or waiting for approval).' : (e as Error).message });
    }
  }
  const opened = prs.filter((p) => p.number);
  const numbers = [...new Set(opened.map((p) => p.number))];
  const waiting = batches.filter((x) => x.waiting).length;
  const changes = opened.reduce((n, p) => n + p.applied, 0);
  const steps: { id: string; name: string; status: StepResult['status']; detail: string }[] = [
    {
      id: 'github',
      name: 'Pull request on GitHub',
      status: opened.length ? 'done' : waiting ? 'waiting' : 'failed',
      detail: `${opened.length ? `${changes} change${changes === 1 ? ' is' : 's are'} in pull request ${numbers.map((x) => `#${x}`).join(' and ')}. They go live when it is merged.` : waiting ? '' : 'Nothing was added to a pull request.'}${waiting ? `${opened.length ? ' ' : ''}${waiting} batch${waiting === 1 ? ' waits' : 'es wait'} until the open pull request is merged or closed, and ${waiting === 1 ? 'is' : 'are'} then added by itself.` : ''}`,
    },
    ...(Object.keys(LATER) as (keyof typeof LATER)[]).map((k) =>
      !submit[k] ? { id: k, name: LATER[k].name, status: 'skipped' as const, detail: 'Switched off.' } : opened.length || waiting ? { id: k, name: LATER[k].name, status: 'waiting' as const, detail: LATER[k].detail } : { id: k, name: LATER[k].name, status: 'skipped' as const, detail: 'No page was changed.' },
    ),
  ];
  const published = { at: new Date().toISOString(), pullRequests: prs, steps, pagesChanged: added || (c.published?.pagesChanged ?? 0), note: 'The changes are live once the pull request is merged and the site has deployed. RankPilot checks that by itself and shows it under Results.' };
  await Campaign.updateOne({ _id: c._id }, { $set: { batches, published, submit, stage: 'published', publishWith: { installationId: b.installationId, repo: b.repo, base: b.base, userId: b.userId, readBy: b.readBy ?? null } } });
  return serialize(await load(id));
}

/** Batches that found the pull request full are added when it is merged or closed. */
export async function publishWaitingBatches(repo: string): Promise<number> {
  const rows = (await Campaign.find({ 'publishWith.repo': repo, 'batches.waiting': true }).sort({ createdAt: 1 }).limit(10).lean()) as LeanDoc[];
  for (const c of rows) await publishCampaign(String(c._id), c.publishWith as PublishCampaign);
  return rows.length;
}
followHooks.settled.push(async (e) => void (await publishWaitingBatches(e.repo)));

/** The home page: Search Console totals against the period before, what Google has, what waits for a person, campaigns. */
export async function home(siteUrl: string) {
  const s = (await latestSnapshot(siteUrl).catch(() => null)) as LeanDoc | null;
  let kpis: Record<string, unknown> | null = null;
  if (s) {
    const pages = (s.pages ?? []) as SnapPage[];
    const sum = (f: (p: SnapPage) => number) => pages.reduce((n, p) => n + f(p), 0);
    const withPrev = pages.filter((p) => p.prev);
    const imp = sum((p) => p.impressions);
    const prevImp = withPrev.reduce((n, p) => n + ((p.prev as { impressions?: number }).impressions ?? 0), 0);
    const pos = imp ? sum((p) => p.position * p.impressions) / imp : null;
    const prevPos = prevImp ? withPrev.reduce((n, p) => n + ((p.prev as { position?: number }).position ?? 0) * ((p.prev as { impressions?: number }).impressions ?? 0), 0) / prevImp : null;
    kpis = {
      clicks: sum((p) => p.clicks),
      prevClicks: withPrev.length ? withPrev.reduce((n, p) => n + (p.prev?.clicks ?? 0), 0) : null,
      impressions: imp,
      prevImpressions: withPrev.length ? prevImp : null,
      position: pos === null ? null : Math.round(pos * 10) / 10,
      prevPosition: prevPos === null ? null : Math.round(prevPos * 10) / 10,
      pages: pages.length,
      startDate: s.startDate,
      endDate: s.endDate,
      days: s.days,
      at: s.createdAt,
    };
  }
  const cats = await categories(siteUrl).catch(() => null);
  const totals = (cats?.groups ?? []).reduce((t, g) => ({ inGoogle: t.inGoogle + g.inGoogle, notInGoogle: t.notInGoogle + g.notInGoogle, unchecked: t.unchecked + g.unchecked }), { inGoogle: 0, notInGoogle: 0, unchecked: 0 });
  return {
    siteUrl,
    kpis,
    coverage: { total: cats?.total ?? 0, ...totals, lastRunAt: cats?.lastRunAt ?? null, groups: (cats?.groups ?? []).slice(0, 8) },
    approvalsPending: await Approval.countDocuments({ status: 'pending' }),
    campaigns: (await listCampaigns(siteUrl)).slice(0, 6),
  };
}

/** For the home page: what each campaign is doing, in a line. */
export function stageLine(c: ReturnType<typeof serialize>): string {
  switch (c.stage) {
    case 'competitors':
      return c.competitors ? 'Step 2 of 5: see who wins' : 'Step 2 of 5: check who ranks #1';
    case 'fixes':
      return 'Step 3 of 5: pick changes';
    case 'drafting':
      return `Step 4 of 5: drafting (${c.drafting.pagesDone} of ${c.pages ?? c.drafting.pagesStarted} pages)`;
    case 'review':
      return 'Step 4 of 5: check drafts';
    case 'published':
      return 'In a pull request: see Results';
    default:
      return 'Step 1 of 5: choose pages';
  }
}

export { config };

/**
 * Starts a campaign at step 3 with a brief that came from somewhere else (the trends feature), so no Google search is
 * needed first. The brief reaches the draft writer exactly as step 2's own brief does.
 */
export async function seedCampaign(id: string, seed: { brief: string; notes: string[]; trend: Record<string, unknown> | null; pages?: PageFocus[] }) {
  const c = await load(id);
  if (c.stage !== 'competitors' && c.stage !== 'pages') throw new AppError(409, 'CAMPAIGN_LOCKED', 'This campaign is past this step.');
  const competitors = { at: new Date(campaignDeps.now()).toISOString(), searches: [], share: [], ideas: [], example: null, read: [], gap: null, notes: seed.notes, pagesChecked: 0, brief: seed.brief, trend: seed.trend, pages: seed.pages ?? null };
  await Campaign.updateOne({ _id: c._id }, { $set: { competitors, stage: 'fixes' } });
  return serialize(await load(id));
}

// ------------------------------------------------------------------ step 2, deeper: the top 50 saved and the top pages read

/**
 * A deeper look at one search: saves what Google shows for it (up to the top 50, kept with the date), reads the best
 * pages from different sites, compares them with the campaign's page and replaces step 2's ideas with the result.
 * It uses one Google search. The search is the main one already checked in step 2, or the first page's main query.
 */
export async function deepCheck(id: string) {
  const c = await load(id);
  if (['drafting', 'review', 'published'].includes(c.stage)) throw new AppError(409, 'CAMPAIGN_LOCKED', 'This campaign is past this step.');
  const ours = hostOf(c.siteUrl);
  const prior = (c.competitors?.searches ?? []) as { page: string; query: string; queryFrom: 'search_console' | 'address' }[];
  const page = prior[0]?.page ?? (c.urls as string[])[0];
  let query = prior[0]?.query;
  let queryFrom: 'search_console' | 'address' = prior[0]?.queryFrom ?? 'address';
  if (!page) throw new AppError(400, 'NO_PAGES', 'This campaign has no pages.');
  if (!query) {
    const snap = await snapshotIndex(c.siteUrl);
    const m = mainQuery(page, snap.byUrl.get(normUrl(page))?.queries);
    query = m.query;
    queryFrom = m.from;
  }
  const saved = await captureSnapshot({ keyword: query, depth: 50, domain: ours });
  const crawl = await crawlSnapshot(saved.id, { top: 20 });
  const analysis = await analyzeSnapshot(saved.id, page);
  const results = (saved.results as { position: number; title: string; url: string; domain: string }[]).map((r) => ({ position: r.position, title: r.title, url: r.url, domain: r.domain.replace(/^www\./, '') }));
  const notes = [...((c.competitors?.notes ?? []) as string[])];
  if (saved.note) notes.push(saved.note);
  if (analysis.usNote) notes.push(analysis.usNote);
  if (crawl.failed.length) notes.push(`${crawl.failed.length} of the ${crawl.tried} top pages could not be read (blocked or empty); the comparison uses the other ${crawl.read}.`);
  const search: Search = { page, query, queryFrom, ourPosition: saved.ownRank?.position ?? null, ourPositionFrom: saved.ownRank?.position ? 'results' : null, results: results.slice(0, 50), engine: 'google', error: null };
  const searches: Search[] = prior.length ? [search, ...((c.competitors.searches as Search[]).slice(1))] : [search];
  const competitors = {
    ...(c.competitors ?? { gap: null, read: [], pagesChecked: 1 }),
    at: new Date(campaignDeps.now()).toISOString(),
    searches,
    share: topShare(searches, ours),
    ideas: analysis.ideas,
    example: analysis.example,
    read: [...(crawl.failed.map((f) => ({ url: f.url, ok: false, note: f.note }))), { url: page, ok: !analysis.usNote, note: analysis.usNote }],
    notes,
    pagesChecked: Math.max(1, searches.length),
    brief: buildBrief({ query, ourPosition: search.ourPosition, titles: results.filter((r) => r.domain !== ours && !r.domain.endsWith(`.${ours}`)).map((r) => r.title), ideas: analysis.ideas, profile: analysis.profile }),
    deep: { snapshotId: saved.id, requested: saved.requested, returned: saved.returned, tried: crawl.tried, read: crawl.read, profile: analysis.profile, note: saved.note },
  };
  const fixes = { ...DEFAULT_FIXES, ...(c.fixes ?? {}) };
  for (const i of analysis.ideas) if (i.on) fixes[i.changeType] = true;
  await Campaign.updateOne({ _id: c._id }, { $set: { competitors, fixes, stage: c.stage === 'pages' ? 'competitors' : c.stage } });
  return serialize(await load(id));
}
