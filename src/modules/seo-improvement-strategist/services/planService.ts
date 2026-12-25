import mongoose from 'mongoose';
import { AppError, NotFoundError } from '../../../shared/errors';
import type { PageMetrics } from '../../search-console/engine/opportunities';
import { getSnapshot } from '../../search-console/services/gscService';
import { benchmarkForPlan } from '../../competitor-benchmark/services/benchmarkService';
import { competitorContext } from '../engine/competitors';
import { buildImprovementPlan } from '../engine/planner';
import { ImprovementPlan, type LeanDoc } from '../models';
import { planToMarkdown } from '../report/markdown';
import { ENGINE_VERSION, PROMPT_VERSION, type CreatePlanBody, type ImprovementPlanReport, type Recommendation } from '../types';
import { loadPageAudit, loadSiteAudit } from './inputLoader';

const validId = (id: string) => {
  if (!mongoose.isValidObjectId(id)) throw new NotFoundError('Improvement plan');
  return id;
};

export interface RecFilter {
  priority?: string;
  category?: string;
  status?: string;
  pageUrl?: string;
}

const matches = (r: Recommendation, f: RecFilter) => (!f.priority || r.priority === f.priority) && (!f.category || r.category === f.category) && (!f.status || r.status === f.status) && (!f.pageUrl || r.pageUrl === f.pageUrl || r.affectedUrls.includes(f.pageUrl));

/** The stored plan, with recommendations narrowed by the filters (the counts in `overview` always describe the whole plan). */
export function serializePlan(doc: LeanDoc, filter: RecFilter = {}, includeReport = true) {
  const report = doc.report as ImprovementPlanReport | null;
  const base = {
    id: String(doc._id),
    mode: doc.mode,
    status: doc.status,
    url: doc.url,
    domain: doc.domain,
    auditId: doc.auditId ?? null,
    siteAuditId: doc.siteAuditId ?? null,
    competitorBenchmarkId: doc.competitorBenchmarkId ?? null,
    knowledgeBaseVersion: doc.knowledgeBaseVersion ?? null,
    engineVersion: doc.engineVersion,
    promptVersion: doc.promptVersion ?? null,
    ai: { provider: doc.aiProvider ?? null, model: doc.aiModel ?? null, synthetic: !!doc.aiSynthetic },
    counts: doc.counts ?? null,
    createdAt: doc.createdAt,
  };
  if (!includeReport || !report) return base;
  const all = report.recommendations;
  const shown = all.filter((r) => matches(r, filter));
  return { ...base, report: { ...report, recommendations: shown, filtered: shown.length !== all.length ? { shown: shown.length, total: all.length } : undefined } };
}

/**
 * Builds and stores an improvement plan from a completed audit. If a plan for the same audit, built from the same Search Console
 * snapshot and the same competitor analysis (or neither), already exists it is returned unchanged (no second model call, no
 * duplicate), unless `regenerate` is set, in which case a new plan is added and the old one is kept. The audit itself is only read.
 */
export async function createPlan(body: CreatePlanBody, actor = 'anonymous'): Promise<{ doc: LeanDoc; reused: boolean }> {
  const key = body.auditId ? { auditId: body.auditId } : { siteAuditId: body.siteAuditId };
  // checked before reuse, so a plan is never returned for an analysis of another audit or one still running
  const benchmark = body.competitorBenchmarkId ? await benchmarkForPlan(body.competitorBenchmarkId, body.auditId ?? null, body.siteAuditId ?? null) : null;
  if (!body.regenerate) {
    // null also matches plans stored before the field existed, which were built without one
    const existing = (await ImprovementPlan.findOne({ ...key, status: 'completed', gscSnapshotId: body.gscSnapshotId ?? null, competitorBenchmarkId: body.competitorBenchmarkId ?? null }).sort({ createdAt: -1 }).lean()) as LeanDoc | null;
    if (existing) return { doc: existing, reused: true };
  }
  const competitors = competitorContext(benchmark);
  const competitorNote = benchmark && !competitors ? `The competitor analysis was not used: it ${benchmark.status === 'skipped' ? 'was skipped' : benchmark.status === 'failed' ? 'failed' : `is ${benchmark.status}`}${benchmark.error?.message ? ` (${benchmark.error.message})` : benchmark.notes[0] ? ` (${benchmark.notes[0]})` : ''}.` : null;
  let searchConsole: { pages: PageMetrics[]; days: number | null } | undefined;
  if (body.gscSnapshotId) {
    const snap = await getSnapshot(body.gscSnapshotId);
    searchConsole = { pages: snap.pages as PageMetrics[], days: typeof snap.days === 'number' ? snap.days : null };
  }
  const loaded = body.auditId ? await loadPageAudit(body.auditId) : await loadSiteAudit(body.siteAuditId!);
  const report = await buildImprovementPlan({
    mode: loaded.mode,
    pages: loaded.pages,
    siteSummary: loaded.siteSummary,
    source: { auditId: loaded.auditId, siteAuditId: loaded.siteAuditId, knowledgeBaseVersion: loaded.knowledgeBaseVersion, scoringVersion: loaded.scoringVersion, auditedAt: loaded.auditedAt },
    userContext: body.userContext,
    options: body.options,
    searchConsole,
    competitors,
    competitorNote,
  });
  if (benchmark) {
    const source = competitors ? (competitors.pages.find((b) => b.serp)?.serp?.provider ?? 'user_urls') : null;
    report.competitors = { benchmarkId: benchmark.id, status: benchmark.status, source, market: benchmark.market ?? null, used: !!competitors, note: competitors ? 'Competitor-backed recommendations carry evidence.competitors.' : (competitorNote ?? 'Not used.') };
  }
  if (loaded.skipped.length) report.notes.push(`${loaded.skipped.length} audited page${loaded.skipped.length === 1 ? ' was' : 's were'} left out (${loaded.skipped.slice(0, 3).map((s) => `${s.url}: ${s.reason}`).join('; ')}).`);
  const doc = await ImprovementPlan.create({
    mode: loaded.mode,
    status: 'completed',
    auditId: loaded.auditId,
    siteAuditId: loaded.siteAuditId,
    gscSnapshotId: body.gscSnapshotId ?? null,
    competitorBenchmarkId: body.competitorBenchmarkId ?? null,
    url: loaded.pages[0]!.url,
    domain: report.domain,
    knowledgeBaseVersion: loaded.knowledgeBaseVersion,
    engineVersion: ENGINE_VERSION,
    promptVersion: report.ai.ran ? PROMPT_VERSION : null,
    aiProvider: report.ai.provider,
    aiModel: report.ai.model,
    aiSynthetic: report.ai.synthetic,
    userContext: body.userContext,
    options: body.options,
    counts: { pages: report.overview.pages, recommendations: report.overview.recommendations, siteWide: report.overview.siteWideRecommendations, byPriority: report.overview.byPriority },
    report,
    actor,
  });
  return { doc: doc.toObject() as LeanDoc, reused: false };
}

export async function getPlanDoc(id: string): Promise<LeanDoc> {
  const doc = (await ImprovementPlan.findById(validId(id)).lean()) as LeanDoc | null;
  if (!doc) throw new NotFoundError('Improvement plan');
  return doc;
}

export async function getPlan(id: string, filter: RecFilter = {}) {
  return serializePlan(await getPlanDoc(id), filter);
}

export async function getPlanMarkdown(id: string): Promise<string> {
  const doc = await getPlanDoc(id);
  if (!doc.report) throw new AppError(409, 'PLAN_NOT_READY', 'This plan has no stored report.');
  return planToMarkdown(doc.report as ImprovementPlanReport);
}

export async function listPlans(q: { page: number; limit: number; url?: string }) {
  const filter = q.url ? { url: q.url } : {};
  const [items, total] = await Promise.all([ImprovementPlan.find(filter, { report: 0 }).sort({ createdAt: -1 }).skip((q.page - 1) * q.limit).limit(q.limit).lean(), ImprovementPlan.countDocuments(filter)]);
  return { items: (items as LeanDoc[]).map((d) => serializePlan(d, {}, false)), page: q.page, limit: q.limit, total };
}

/** All plans ever made for one audit (page or site), newest first, without the full reports. */
export async function plansForAudit(auditId: string) {
  const items = (await ImprovementPlan.find({ $or: [{ auditId }, { siteAuditId: auditId }] }, { report: 0 }).sort({ createdAt: -1 }).lean()) as LeanDoc[];
  return { auditId, items: items.map((d) => serializePlan(d, {}, false)) };
}

/** Adds recommendations to a stored plan (the trends feature adds its own to the audit's). */
export async function addRecommendations(planId: string, recs: Recommendation[]) {
  validId(planId);
  if (!recs.length) return;
  const res = await ImprovementPlan.updateOne({ _id: planId }, { $push: { 'report.recommendations': { $each: recs } } });
  if (!res.matchedCount) throw new NotFoundError('Plan');
}

/** Records a person's decision on one recommendation. Only the status and the review note change; the recommendation itself never does. */
/** One decision for several recommendations at once. */
export async function setStatuses(planId: string, recIds: string[], status: 'pending' | 'approved' | 'rejected', note: string, actor = 'anonymous'): Promise<void> {
  if (!recIds.length) return;
  const res = await ImprovementPlan.updateOne({ _id: validId(planId) }, { $set: { 'report.recommendations.$[r].status': status, 'report.recommendations.$[r].review': { note, by: actor, at: new Date().toISOString() } } }, { arrayFilters: [{ 'r.id': { $in: recIds } }] });
  if (!res.matchedCount) throw new NotFoundError('Improvement plan');
}

export async function setStatus(planId: string, recId: string, status: 'pending' | 'approved' | 'rejected', note: string | undefined, actor = 'anonymous') {
  validId(planId);
  const res = await ImprovementPlan.updateOne({ _id: planId, 'report.recommendations.id': recId }, { $set: { 'report.recommendations.$.status': status, 'report.recommendations.$.review': { note: note ?? null, by: actor, at: new Date().toISOString() } } });
  if (!res.matchedCount) throw new NotFoundError('Recommendation');
  const doc = await getPlanDoc(planId);
  const rec = (doc.report as ImprovementPlanReport).recommendations.find((r) => r.id === recId)!;
  return { planId, recommendation: rec };
}
