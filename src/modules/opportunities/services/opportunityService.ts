import { config } from '../../../config';
import { AppError, NotFoundError } from '../../../shared/errors';
import { defineJob, enqueue, type JobContext } from '../../../shared/jobs/queue';
import { logger } from '../../../shared/logger';
import { hasTime } from '../../../shared/runtime/background';
import { siteQuality } from '../../content-intel/services/qualityService';
import { publishHubs } from '../../github/services/hubPublishService';
import { getPullRequest } from '../../github/services/prService';
import * as gsc from '../../search-console/services/gscService';
import { createProviders } from '../../seo-research/providers/factory';
import { SeoLoop } from '../../seo-loop/models';
import { adapterFor } from '../../site-model/adapters';
import type { HubSpec } from '../../site-model/adapters/types';
import { siteOrigin } from '../../site-model/identity';
import { InventoryPage, InventorySite } from '../../url-inventory/models';
import { reasonsByTemplate, sampleUrls } from '../../url-inventory/services/siteInventoryService';
import type { Bucket } from '../../url-inventory/types';
import { inventoryWorkItems, type TemplateCounts } from '../engine/inventoryItems';
import { findNewPages, type NewPageOpportunity } from '../engine/newPages';
import { Opportunity, OpportunityRefresh, type LeanDoc } from '../models';
import type { ListQuery, PublishBody } from '../types';

/**
 * The opportunity backlog: what to do beyond the pages the closed loop improves. A weekly job per property
 * (opportunities.refresh) recomputes it from Search Console demand, the site's supply and page shapes (site adapter),
 * the URL inventory and the page quality scores. Items are upserted by key (a refresh never duplicates), and an open
 * item that is no longer found is marked resolved. People accept or dismiss items; accepted new pages are published as
 * one pull request of data (never merged by RankPilot), then followed until they are live.
 */

const hostOf = (siteUrl: string) => siteUrl.replace(/^sc-domain:/, '').replace(/^https?:\/\/(www\.)?/, '').replace(/\/.*$/, '').toLowerCase();
const pathOf = (u: string) => {
  try {
    return new URL(u).pathname.replace(/\/+$/, '') || '/';
  } catch {
    return u;
  }
};

/** Replaceable in tests. */
export const opportunityDeps = { minImpressions: 30, demandDays: 90 };

/** Monthly search volume for a few proposals, from the research module (only with a real provider: never mock data). */
async function researchVolumes(labels: string[]): Promise<Map<string, number | null>> {
  const out = new Map<string, number | null>();
  if (config.research.provider !== 'dataforseo' || !labels.length) return out;
  try {
    const p = createProviders({ targetDomain: '', competitors: [], seeds: [], useSearchConsole: false });
    const rows = await p.keyword!.getKeywordMetrics(labels.slice(0, 10), { target: { country: config.competitors.market.country, language: 'en' } });
    for (const r of rows) out.set(r.keyword.toLowerCase(), r.searchVolume);
  } catch (e) {
    logger.warn({ err: (e as Error).message }, 'keyword volumes not read');
  }
  return out;
}

interface Upsert {
  kind: string;
  key: string;
  title: string;
  summary: string;
  action: string;
  score: number;
  developerTask?: boolean;
  template?: string | null;
  url?: string | null;
  evidence: Record<string, unknown>;
  spec?: HubSpec | null;
}

async function upsertItems(siteUrl: string, items: Upsert[], kinds: string[]): Promise<{ created: number; updated: number; resolved: number }> {
  const now = new Date();
  let created = 0;
  let updated = 0;
  for (const it of items) {
    const r = await Opportunity.updateOne(
      { siteUrl, key: it.key },
      {
        $set: { kind: it.kind, title: it.title, summary: it.summary, action: it.action, score: Math.round(it.score * 100) / 100, developerTask: Boolean(it.developerTask), template: it.template ?? null, url: it.url ?? null, evidence: it.evidence, spec: it.spec ?? null, lastSeenAt: now },
        $setOnInsert: { siteUrl, key: it.key, status: 'open', firstSeenAt: now },
      },
      { upsert: true },
    );
    if (r.upsertedCount) created++;
    else updated++;
  }
  // open items of these kinds that this refresh no longer finds have gone away (fixed, or no longer true)
  const res = await Opportunity.updateMany({ siteUrl, kind: { $in: kinds }, status: 'open', lastSeenAt: { $lt: now } }, { $set: { status: 'resolved', note: `No longer found on ${now.toISOString().slice(0, 10)}.` } });
  // a resolved item found again is open again
  await Opportunity.updateMany({ siteUrl, kind: { $in: kinds }, status: 'resolved', lastSeenAt: now }, { $set: { status: 'open', note: null } });
  return { created, updated, resolved: res.modifiedCount };
}

export interface RefreshSummary {
  siteUrl: string;
  adapter: string;
  newPages: number;
  workItems: number;
  qualityItems: number;
  created: number;
  resolved: number;
  notes: string[];
}

/** Recomputes the backlog of a property. Each part is independent: one failing does not stop the others. */
export async function refreshOpportunities(siteUrl: string, deadline = Date.now() + 240_000): Promise<RefreshSummary> {
  const adapter = adapterFor(siteUrl);
  const notes: string[] = [];
  const out: RefreshSummary = { siteUrl, adapter: adapter.id, newPages: 0, workItems: 0, qualityItems: 0, created: 0, resolved: 0, notes };
  let rejected: unknown[] = [];
  let demandRows = 0;
  let considered = 0;

  // ---- new pages: demand x supply x coverage (sites with an adapter that knows their page shapes)
  if (adapter.hubSpec && adapter.supply) {
    try {
      const rows = await gsc.queryDemand(siteUrl, opportunityDeps.demandDays);
      demandRows = rows.length;
      const [lexicon, inventoryPaths, snap] = await Promise.all([adapter.lexicon(), InventoryPage.find({ siteUrl, missingSince: null }, { _id: 0, url: 1 }).lean(), gsc.latestSnapshot(siteUrl)]);
      const livePaths = new Set<string>([...(inventoryPaths as LeanDoc[]).map((r) => pathOf(String(r.url))), ...((snap?.pages ?? []) as { url: string }[]).map((p) => pathOf(p.url)), ...rows.map((r) => pathOf(r.page))]);
      const known = new Set(((await Opportunity.find({ siteUrl, kind: 'new_page', status: { $in: ['accepted', 'in_review', 'live', 'dismissed'] } }, { key: 1 }).lean()) as LeanDoc[]).map((d) => String(d.key).replace(/^new_page:/, '')));
      const r = await findNewPages({ rows, adapter, lexicon, livePaths, known, maxNew: config.discovery.maxNewPages, minImpressions: opportunityDeps.minImpressions, supply: (sets) => adapter.supply!(sets) });
      considered = r.considered;
      rejected = r.rejected;
      const volumes = hasTime(deadline, 60_000) ? await researchVolumes(r.proposals.map((p) => p.spec.label.toLowerCase())) : new Map<string, number | null>();
      const items: Upsert[] = r.proposals.map((p: NewPageOpportunity) => ({
        kind: 'new_page',
        key: `new_page:${p.key}`,
        title: p.spec.label,
        summary: p.reasons[0]!,
        action: `Publish ${p.spec.path} as a listing hub (one data entry in the site; it renders with the site's own template and figures, and is shown only while it has enough listings).`,
        score: p.score,
        url: p.spec.path,
        spec: p.spec,
        evidence: { demand: p.demand, supply: p.supply, parentSupply: p.parentSupply, parentShare: p.parentShare, estimatedClicks: p.estimatedClicks, reasons: p.reasons, monthlySearchVolume: volumes.get(p.spec.label.toLowerCase()) ?? null, facets: p.facets },
      }));
      const u = await upsertItems(siteUrl, items, ['new_page']);
      out.newPages = items.length;
      out.created += u.created;
      out.resolved += u.resolved;
    } catch (e) {
      notes.push(`New pages were not computed: ${(e as Error).message}`.slice(0, 300));
    }
  } else notes.push(`No site adapter knows the page shapes of ${hostOf(siteUrl)}, so new listing pages are not proposed (only work items).`);

  // ---- work items from the URL inventory (by template)
  try {
    const site = (await InventorySite.findOne({ siteUrl }).lean()) as LeanDoc | null;
    const templates = ((site?.summary?.templates ?? []) as TemplateCounts[]);
    if (templates.length) {
      const technical = await reasonsByTemplate(siteUrl, 'C');
      const want = new Set<string>();
      for (const t of templates) {
        if (t.D >= 2) want.add(`${t.template}|D`);
        if (t.B >= 5) want.add(`${t.template}|B`);
      }
      for (const r of technical) want.add(`${r.template}|C`);
      const samples = new Map<string, { url: string; reason: string; impressions: number }[]>();
      for (const k of [...want].slice(0, 60)) {
        const [template, bucket] = k.split('|') as [string, Bucket];
        samples.set(k, await sampleUrls(siteUrl, template, bucket, 5));
      }
      const items = inventoryWorkItems(templates, technical, (template, bucket) => samples.get(`${template}|${bucket}`) ?? []);
      const u = await upsertItems(siteUrl, items.map((w) => ({ kind: w.kind, key: w.key, title: w.title, summary: w.summary, action: w.action, score: w.score, developerTask: w.developerTask, template: w.template, evidence: { count: w.count, share: w.share, samples: w.samples } })), ['technical', 'indexing', 'no_impressions']);
      out.workItems = items.length;
      out.created += u.created;
      out.resolved += u.resolved;
    } else notes.push('The URL inventory has not run for this property yet, so there are no indexing work items.');
  } catch (e) {
    notes.push(`Inventory work items were not computed: ${(e as Error).message}`.slice(0, 300));
  }

  // ---- page templates that score weak on quality
  try {
    const q = await siteQuality(hostOf(siteUrl), 300);
    const items: Upsert[] = q.templates
      .filter((t) => t.average < 55 || (t.weak >= 2 && t.weak / t.pages >= 0.5))
      .map((t) => {
        const pages = q.pages.filter((p) => p.template === t.template);
        const counts = new Map<string, { n: number; title: string; action: string }>();
        for (const p of pages) for (const f of (p.findings ?? []) as { id: string; title: string; action: string; severity: string }[]) {
          if (f.severity === 'low') continue;
          const c = counts.get(f.id) ?? { n: 0, title: f.title, action: f.action };
          c.n++;
          counts.set(f.id, c);
        }
        const top = [...counts.entries()].sort((a, b) => b[1].n - a[1].n).slice(0, 3);
        return {
          kind: 'content_quality',
          key: `content_quality:${t.template}`,
          template: t.template,
          title: `Pages of ${t.template} score ${t.average}/100 on quality (${t.weak} of ${t.pages} weak)`,
          summary: top.length ? `Most common: ${top.map(([, c]) => `${c.title.toLowerCase()} (${c.n} page${c.n === 1 ? '' : 's'})`).join('; ')}.` : 'Several dimensions are weak.',
          action: top[0]?.[1].action ?? 'Open the page quality report for these pages and fix the high findings first.',
          score: (55 - t.average + 10) * t.pages * 0.2,
          evidence: { average: t.average, pages: t.pages, weak: t.weak, findings: top.map(([id, c]) => ({ id, n: c.n, title: c.title })), sample: pages.slice(0, 5).map((p) => ({ url: p.url, score: p.score })) },
        };
      });
    const u = await upsertItems(siteUrl, items, ['content_quality']);
    out.qualityItems = items.length;
    out.created += u.created;
    out.resolved += u.resolved;
  } catch (e) {
    notes.push(`Quality items were not computed: ${(e as Error).message}`.slice(0, 300));
  }

  await OpportunityRefresh.updateOne({ siteUrl }, { $set: { at: new Date(), adapter: adapter.id, demandRows, considered, rejected, notes } }, { upsert: true });
  return out;
}

defineJob<{ siteUrl: string }>({
  kind: 'opportunities.refresh',
  reserveMs: 150_000,
  maxAttempts: 3,
  run: async ({ siteUrl }, ctx: JobContext) => refreshOpportunities(siteUrl, ctx.deadline),
});

/** Follows the pull requests of published hubs: merged = live (once the page answers), closed = back to accepted. */
export async function followHubs(): Promise<number> {
  const items = (await Opportunity.find({ kind: 'new_page', status: 'in_review', 'publish.pullRequest': { $ne: null } }).lean()) as LeanDoc[];
  let changed = 0;
  for (const it of items) {
    const loop = (await SeoLoop.findOne({ siteUrl: it.siteUrl, github: { $ne: null } }).lean()) as LeanDoc | null;
    const gh = loop?.github as { installationId: number; repo: string } | undefined;
    if (!gh) continue;
    const st = await getPullRequest(gh.installationId, gh.repo, it.publish.pullRequest.number).catch(() => null);
    if (!st) continue;
    if (st.merged) {
      await Opportunity.updateOne({ _id: it._id }, { $set: { status: 'live', 'publish.mergedAt': st.mergedAt, note: `Merged in #${st.number}. The site shows it while it has enough listings.` } });
      changed++;
    } else if (st.state === 'closed') {
      await Opportunity.updateOne({ _id: it._id }, { $set: { status: 'accepted', publish: null, note: `Pull request #${st.number} was closed without merging.` } });
      changed++;
    }
  }
  return changed;
}

defineJob({ kind: 'opportunities.follow', reserveMs: 30_000, run: async () => ({ changed: await followHubs() }) });

export async function requestRefresh(siteUrl: string) {
  const j = await enqueue('opportunities.refresh', { siteUrl }, { key: `opportunities.refresh:${siteUrl}:manual:${new Date().toISOString().slice(0, 13)}` });
  return { jobId: j.id, created: j.created };
}

const ACTIVE = ['open', 'accepted', 'in_review', 'live'];

export function serializeOpportunity(d: LeanDoc) {
  return { id: String(d._id), siteUrl: d.siteUrl, kind: d.kind, key: d.key, status: d.status, title: d.title, summary: d.summary, action: d.action, score: d.score, developerTask: d.developerTask, template: d.template, url: d.url, evidence: d.evidence, spec: d.spec, publish: d.publish, firstSeenAt: d.firstSeenAt, lastSeenAt: d.lastSeenAt, decidedBy: d.decidedBy, decidedAt: d.decidedAt, note: d.note };
}

export async function listOpportunities(q: ListQuery) {
  const filter: Record<string, unknown> = { siteUrl: q.siteUrl };
  if (q.kind) filter.kind = q.kind;
  if (q.status === 'active') filter.status = { $in: ACTIVE };
  else if (q.status !== 'all') filter.status = q.status;
  const [rows, refresh, counts] = await Promise.all([
    Opportunity.find(filter).sort({ score: -1 }).limit(q.limit).lean() as Promise<LeanDoc[]>,
    OpportunityRefresh.findOne({ siteUrl: q.siteUrl }).lean() as Promise<LeanDoc | null>,
    Opportunity.aggregate([{ $match: { siteUrl: q.siteUrl, status: { $in: ACTIVE } } }, { $group: { _id: '$kind', n: { $sum: 1 } } }]),
  ]);
  return {
    siteUrl: q.siteUrl,
    adapter: adapterFor(q.siteUrl).id,
    counts: Object.fromEntries((counts as { _id: string; n: number }[]).map((c) => [c._id, c.n])),
    lastRefresh: refresh ? { at: refresh.at, demandRows: refresh.demandRows, considered: refresh.considered, rejected: (refresh.rejected ?? []).slice(0, 25), notes: refresh.notes ?? [] } : null,
    opportunities: rows.map(serializeOpportunity),
  };
}

export async function decideOpportunity(id: string, decision: 'accepted' | 'dismissed' | 'open', note: string | undefined, actor: string) {
  const cur = (await Opportunity.findById(id).lean()) as LeanDoc | null;
  if (!cur) throw new NotFoundError('Opportunity');
  if (['in_review', 'live'].includes(cur.status)) throw new AppError(409, 'OPPORTUNITY_PUBLISHED', `This is already ${cur.status === 'live' ? 'live' : 'in a pull request'}; change it on GitHub.`);
  if (decision === 'accepted' && cur.kind !== 'new_page') throw new AppError(422, 'NOT_PUBLISHABLE', 'Only new pages are published by RankPilot; mark other items done or dismiss them when they are handled.');
  const d = (await Opportunity.findByIdAndUpdate(id, { $set: { status: decision, decidedBy: actor, decidedAt: new Date(), note: note ?? null } }, { new: true }).lean()) as LeanDoc;
  return serializeOpportunity(d);
}

/** Publishes accepted new pages of a property in one pull request (dry run by default). */
export async function publishNewPages(body: PublishBody, actor: string) {
  const loop = (await SeoLoop.findOne({ siteUrl: body.siteUrl }).lean()) as LeanDoc | null;
  const gh = loop?.github as { installationId: number; repo: string; base: string } | null | undefined;
  if (!gh) throw new AppError(409, 'NO_REPOSITORY', 'Connect the website repository in the closed loop settings first: new pages are published there.');
  const filter: Record<string, unknown> = { siteUrl: body.siteUrl, kind: 'new_page', status: 'accepted' };
  if (body.ids) filter._id = { $in: body.ids };
  const items = (await Opportunity.find(filter).sort({ score: -1 }).limit(10).lean()) as LeanDoc[];
  if (!items.length) throw new AppError(409, 'NOTHING_ACCEPTED', 'Accept at least one new page first.');
  const out = await publishHubs({
    installationId: gh.installationId,
    repo: gh.repo,
    base: gh.base,
    dryRun: body.dryRun,
    siteHost: hostOf(body.siteUrl),
    origin: await siteOrigin(body.siteUrl),
    siteUrl: body.siteUrl,
    readBy: actor,
    hubs: items.map((it) => ({
      spec: it.spec as HubSpec,
      reasons: ((it.evidence?.reasons ?? []) as string[]),
      evidence: { impressions: Number(it.evidence?.demand?.exact ?? 0), listings: Number(it.evidence?.supply ?? 0), proposedAt: new Date(it.firstSeenAt).toISOString().slice(0, 10), queries: ((it.evidence?.demand?.queries ?? []) as { query: string }[]).map((q) => q.query).slice(0, 8) },
    })),
  });
  if (out.pullRequest) {
    await Opportunity.updateMany({ _id: { $in: items.filter((it) => out.added.includes((it.spec as HubSpec).slug)).map((it) => it._id) } }, { $set: { status: 'in_review', publish: { pullRequest: { number: out.pullRequest.number, url: out.pullRequest.url, branch: out.pullRequest.branch }, by: actor, at: new Date() } } });
  }
  return out;
}

/** An editorial brief for a person writing the page's own text (never machine-written prose for publication). */
export async function briefFor(id: string): Promise<string> {
  const it = (await Opportunity.findById(id).lean()) as LeanDoc | null;
  if (!it) throw new NotFoundError('Opportunity');
  const ev = it.evidence ?? {};
  const lines = [`# Brief: ${it.title}`, '', it.summary, ''];
  if (it.kind === 'new_page') {
    const spec = it.spec as HubSpec;
    lines.push(
      '## The page',
      `- URL: \`${spec.path}\` (narrows \`${spec.parent ?? 'the citywide page'}\`)`,
      `- Filters: ${Object.entries(spec.filters).map(([k, v]) => `${k}=${v}`).join(', ')}`,
      `- Live listings when proposed: ${ev.supply ?? 'unknown'}${ev.parentSupply ? ` of ${ev.parentSupply} on the parent page` : ''}`,
      '',
      '## What people search for',
      ...((ev.demand?.queries ?? []) as { query: string; impressions: number; position: number }[]).map((q) => `- "${q.query}": ${q.impressions} impressions, today at position ${Math.round(q.position)}`),
      '',
      '## What the page must answer (from those searches)',
      '- The current asking price range and the typical rate per sq ft for exactly this selection (computed from the listings, never typed in).',
      '- How it compares with the parent page (cheaper or dearer, more or fewer options).',
      '- The societies and projects these listings are in, linked to their pages.',
      '- For a status (ready to move, under construction): what that means for possession and paperwork; never state a RERA status, show the registration and its source.',
      '',
      '## Rules for any text added by hand (the site\'s content standard)',
      '- Never type a figure the site computes; reference the computed block instead.',
      '- No stock phrases ("prime location", "world-class amenities"): state the specific fact.',
      '- A person writes and signs the text; machine-written drafts are not published.',
    );
  } else {
    lines.push('## What to do', it.action, '');
    const samples = (ev.samples ?? ev.sample ?? []) as { url: string; reason?: string; score?: number }[];
    if (samples.length) lines.push('## Examples', ...samples.map((s) => `- ${s.url}${s.reason ? `: ${s.reason}` : ''}${s.score !== undefined ? ` (quality ${s.score}/100)` : ''}`), '');
  }
  return lines.join('\n');
}
