import { AppError, NotFoundError } from '../../../shared/errors';
import { getHandoff } from '../../handoff/services/handoffService';
import { queryPagesForRange } from '../../search-console/services/gscService';
import { ImpactDoc, type LeanDoc } from '../models';
import { impactToMarkdown } from '../report/render';
import { CAVEAT, type CreateImpactBody, type PageImpact } from '../types';
import { computeDelta, decideVerdict } from './verdict';

const DAY = 86400000;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const day = (s: string) => new Date(`${s.slice(0, 10)}T00:00:00.000Z`);
const add = (d: Date, n: number) => new Date(d.getTime() + n * DAY);
const validId = (id: string) => { if (!/^[a-f\d]{24}$/i.test(id)) throw new NotFoundError('Impact tracking'); return id; };

export async function createImpact(body: CreateImpactBody): Promise<LeanDoc> {
  const pack = (await getHandoff(body.handoffId)).report;
  const pages: PageImpact[] = [];
  const only = body.changeIds?.length ? new Set(body.changeIds) : null;
  for (const p of pack?.pages ?? []) {
    const ch = (p.changes ?? []).filter((c: any) => c.decision === 'published' && (!only || only.has(c.changeId)));
    if (ch.length) pages.push({ pageUrl: p.pageUrl, changes: ch.map((c: any) => ({ changeId: c.changeId, type: c.type })), baseline: { clicks: 0, impressions: 0, ctr: 0, position: 0 }, after: null, delta: null, verdict: null, explanation: null });
  }
  if (!pages.length) throw new AppError(409, 'NO_PUBLISHED_CHANGES', 'No change in this hand-off pack is marked as published yet. Mark the changes you published first (PATCH /api/v1/handoff/:id/changes/:changeId with decision "published"), then start tracking.');
  const pub = day(body.publishedAt ?? iso(new Date()));
  const w = body.windowDays;
  const baselineStart = iso(add(pub, -w)), baselineEnd = iso(add(pub, -1));
  const rows = await queryPagesForRange(body.siteUrl, baselineStart, baselineEnd, pages.map((p) => p.pageUrl));
  for (const p of pages) { const r = rows.find((x) => x.url === p.pageUrl)!; p.baseline = { clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position }; }
  const doc = await ImpactDoc.create({
    handoffId: body.handoffId, siteUrl: body.siteUrl, publishedAt: iso(pub), windowDays: w,
    baselineStart, baselineEnd, afterStart: iso(pub), afterEnd: iso(add(pub, w - 1)),
    measureAfter: iso(add(pub, w + 3)), status: 'tracking', pages, caveat: CAVEAT,
  });
  return doc.toObject() as LeanDoc;
}

export async function getImpact(id: string): Promise<LeanDoc> {
  const d = (await ImpactDoc.findById(validId(id)).lean()) as LeanDoc | null;
  if (!d) throw new NotFoundError('Impact tracking');
  return d;
}

export async function measureImpact(id: string): Promise<LeanDoc> {
  const d = await getImpact(id);
  if (Date.now() < day(d.measureAfter).getTime()) throw new AppError(409, 'TOO_EARLY', `Too early to measure. Search Console data for the full after-window is available from ${d.measureAfter}.`);
  const pages = d.pages as PageImpact[];
  const rows = await queryPagesForRange(d.siteUrl, d.afterStart, d.afterEnd, pages.map((p) => p.pageUrl));
  for (const p of pages) {
    const r = rows.find((x) => x.url === p.pageUrl)!;
    p.after = { clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position };
    p.delta = computeDelta(p.baseline, p.after);
    const v = decideVerdict(p.baseline, p.after);
    p.verdict = v.verdict; p.explanation = v.explanation;
  }
  const upd = await ImpactDoc.findByIdAndUpdate(id, { pages, status: 'measured', measuredAt: new Date() }, { new: true }).lean();
  return upd as LeanDoc;
}

export const serializeImpact = (d: LeanDoc) => ({
  id: String(d._id), handoffId: d.handoffId, siteUrl: d.siteUrl, status: d.status, publishedAt: d.publishedAt, windowDays: d.windowDays,
  baselineStart: d.baselineStart, baselineEnd: d.baselineEnd, afterStart: d.afterStart, afterEnd: d.afterEnd, measureAfter: d.measureAfter,
  measuredAt: d.measuredAt ?? null, pages: d.pages, caveat: d.caveat, createdAt: d.createdAt, updatedAt: d.updatedAt,
});

export async function listImpacts(q: { handoffId?: string; page: number; limit: number }) {
  const filter = q.handoffId ? { handoffId: q.handoffId } : {};
  const [items, total] = await Promise.all([ImpactDoc.find(filter).sort({ createdAt: -1 }).skip((q.page - 1) * q.limit).limit(q.limit).select('-pages').lean(), ImpactDoc.countDocuments(filter)]);
  return { items: items.map((d) => ({ id: String(d._id), handoffId: d.handoffId, siteUrl: d.siteUrl, status: d.status, publishedAt: d.publishedAt, windowDays: d.windowDays, measureAfter: d.measureAfter, measuredAt: d.measuredAt ?? null, createdAt: d.createdAt })), page: q.page, limit: q.limit, total };
}

export async function impactReport(id: string, format: 'json' | 'markdown') {
  const d = serializeImpact(await getImpact(id));
  return format === 'markdown' ? impactToMarkdown(d) : d;
}
