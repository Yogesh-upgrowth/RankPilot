import { AppError, NotFoundError } from '../../../shared/errors';
import { detectClaims } from '../../content-intel/engine/claims';
import { DraftReaudit } from '../../draft-reauditor/models';
import { PageDraftDoc } from '../../page-draft-generator/models';
import { HandoffDoc, type LeanDoc } from '../models';
import { handoffToHtml, handoffToMarkdown } from '../report/render';
import { ENGINE_VERSION, type CreateHandoffBody, type DecisionBody, type HandoffChange, type HandoffPack, type HandoffPage, type HandoffRecommendation, type NeedsAPersonItem } from '../types';
import { buildHtml, buildInstructions, mapVerdict } from './snippets';

const validId = (id: string, what: string) => { if (!/^[a-f\d]{24}$/i.test(id)) throw new NotFoundError(what); return id; };
const PERSON_TYPES = new Set(['developer_task', 'add_visual_spec']);

export function summarize(pages: HandoffPage[]): HandoffPack['summary'] {
  const all = pages.flatMap((p) => p.changes);
  const person = pages.flatMap((p) => p.needsAPerson);
  return {
    pages: pages.length,
    changes: all.length,
    verified: all.filter((c) => c.verdict.status === 'verified').length,
    unverified: all.filter((c) => c.verdict.status === 'unverified').length,
    worse: all.filter((c) => c.verdict.status === 'worse').length,
    needsAPerson: person.length,
    published: [...all, ...person].filter((c) => c.decision === 'published').length,
    skipped: [...all, ...person].filter((c) => c.decision === 'skipped').length,
  };
}

/** Pure: builds the pack from a stored re-audit report and the draft report it was made from. */
export function buildPack(reaudit: { id: string; draftId: string; planId: string; url: string; report: any }, draftReport: any, onlyVerified: boolean): HandoffPack {
  const draftPages: any[] = draftReport?.pages ?? [];
  const pages: HandoffPage[] = [];
  for (const rp of (reaudit.report?.pages ?? []) as any[]) {
    if (rp.status !== 'completed') continue;
    const dp = draftPages.find((p) => p.pageUrl === rp.pageUrl);
    const draftChanges: any[] = dp?.changes ?? [];
    const verdictOf = (recId: string) => mapVerdict((rp.verdicts ?? []).find((v: any) => v.recommendationId === recId));
    const changes: HandoffChange[] = [];
    for (const a of (rp.applied ?? []) as any[]) {
      if (!a.applied) continue;
      const dc = draftChanges.find((c) => c.id === a.changeId);
      if (!dc) continue;
      const verdict = verdictOf(a.recommendationId);
      if (onlyVerified && verdict.status !== 'verified') continue;
      const c = { before: dc.before ?? null, after: String(dc.after ?? ''), target: dc.target ?? null };
      changes.push({
        changeId: a.changeId, recommendationId: a.recommendationId, type: a.type, ...c,
        placement: dc.placement ?? (a.placement === 'approximate' ? 'near the end of the main content (the named section was not found)' : null),
        verdict, instructions: buildInstructions(a.type, c), html: buildHtml(a.type, c.after), decision: 'pending', note: null, decidedAt: null,
        origin: dc.origin === 'ai' ? 'ai' : 'deterministic',
        basis: typeof dc.basis === 'string' ? dc.basis : null,
        ...(Array.isArray(dc.searches) && dc.searches.length ? { searches: dc.searches as string[] } : {}),
        claims: detectClaims(c.after).map((x) => ({ kind: x.kind, text: x.text, vague: x.vague })),
      });
    }
    const needsAPerson: NeedsAPersonItem[] = draftChanges
      .filter((c) => PERSON_TYPES.has(c.type) && c.status === 'accepted')
      .map((c) => ({ changeId: c.id, recommendationId: c.recommendationId, type: c.type, pageUrl: rp.pageUrl, text: String(c.after ?? ''), target: c.target ?? null, decision: 'pending' as const, note: null, decidedAt: null }));
    const recs: HandoffRecommendation[] = [];
    for (const ch of changes) {
      let r = recs.find((x) => x.recommendationId === ch.recommendationId);
      if (!r) {
        const v = (rp.verdicts ?? []).find((x: any) => x.recommendationId === ch.recommendationId);
        r = { recommendationId: ch.recommendationId, title: v?.title ?? ch.recommendationId, changeIds: [], verdict: ch.verdict, userMarkedPublished: false };
        recs.push(r);
      }
      r.changeIds.push(ch.changeId);
    }
    const pick = (s: any) => (s ? { seo: s.seo ?? null, aio: s.aio ?? null } : null);
    pages.push({ pageUrl: rp.pageUrl, scores: { before: pick(rp.before), after: pick(rp.after) }, recommendations: recs, changes, needsAPerson, stillNeedsWork: rp.stillNeedsWork ?? [] });
  }
  return {
    schemaVersion: '1.0',
    engineVersion: ENGINE_VERSION,
    reaudit: { id: reaudit.id, draftId: reaudit.draftId, planId: reaudit.planId, url: reaudit.url },
    onlyVerified,
    pages,
    summary: summarize(pages),
    notes: [
      'This pack is a set of ready-to-use changes. RankPilot has no access to your site and never publishes anything.',
      'Verified means the audit rules this change targets improved in the re-audit of a constructed copy of the page. It is not a guarantee of ranking or traffic.',
      'Review each change before you publish it. Changes marked "do not publish" made the page worse in the re-audit.',
      'Decisions recorded here are your own notes. They do not change the plan, the drafts or the re-audit.',
    ],
  };
}

export async function createHandoff(body: CreateHandoffBody, actor = 'anonymous'): Promise<LeanDoc> {
  const re = (await DraftReaudit.findById(body.reauditId).lean()) as LeanDoc | null;
  if (!re) throw new NotFoundError('Re-audit');
  if (!re.report || !(re.report.pages ?? []).some((p: any) => p.status === 'completed')) throw new AppError(409, 'REAUDIT_NOT_READY', 'The re-audit has no completed page, so there is nothing to hand off.');
  const draft = (await PageDraftDoc.findById(re.draftId).lean()) as LeanDoc | null;
  if (!draft?.report) throw new AppError(409, 'DRAFT_NOT_FOUND', 'The draft this re-audit was made from is no longer available.');
  const pack = buildPack({ id: String(re._id), draftId: String(re.draftId), planId: String(re.planId), url: String(re.url), report: re.report }, draft.report, body.onlyVerified);
  const doc = await HandoffDoc.create({ reauditId: String(re._id), draftId: String(re.draftId), planId: String(re.planId), url: String(re.url), onlyVerified: body.onlyVerified, engineVersion: ENGINE_VERSION, counts: pack.summary, report: pack, actor });
  return doc.toObject() as LeanDoc;
}

export const serializeHandoff = (doc: LeanDoc) => ({ id: String(doc._id), reauditId: doc.reauditId, draftId: doc.draftId, planId: doc.planId, url: doc.url, onlyVerified: doc.onlyVerified, engineVersion: doc.engineVersion, counts: doc.counts, createdAt: doc.createdAt, updatedAt: doc.updatedAt, report: doc.report });

export async function getHandoff(id: string): Promise<LeanDoc> {
  const doc = (await HandoffDoc.findById(validId(id, 'Handoff')).lean()) as LeanDoc | null;
  if (!doc) throw new NotFoundError('Handoff');
  return doc;
}

export async function getHandoffReport(id: string, format: 'markdown' | 'html'): Promise<string> {
  const pack = (await getHandoff(id)).report as HandoffPack;
  return format === 'html' ? handoffToHtml(pack) : handoffToMarkdown(pack);
}

export async function listHandoffs(q: { reauditId?: string; page: number; limit: number }) {
  const filter = q.reauditId ? { reauditId: q.reauditId } : {};
  const [items, total] = await Promise.all([HandoffDoc.find(filter).sort({ createdAt: -1 }).skip((q.page - 1) * q.limit).limit(q.limit).select('-report').lean(), HandoffDoc.countDocuments(filter)]);
  return { items: items.map((d) => ({ id: String(d._id), reauditId: d.reauditId, url: d.url, onlyVerified: d.onlyVerified, counts: d.counts, createdAt: d.createdAt, updatedAt: d.updatedAt })), page: q.page, limit: q.limit, total };
}

/**
 * Records several changes at once with the same decision (the closed loop marks the changes of a merged pull request as
 * published, or of a closed one as skipped). Touches only the handoff document. Unknown ids are ignored.
 */
export async function decideMany(id: string, changeIds: string[], decision: DecisionBody['decision'], note: string, at = new Date()) {
  const doc = await HandoffDoc.findById(validId(id, 'Handoff'));
  if (!doc) throw new NotFoundError('Handoff');
  const pack = doc.get('report') as HandoffPack;
  const wanted = new Set(changeIds);
  const stamp = { decision, note, decidedAt: at.toISOString() };
  for (const p of pack.pages) {
    for (const item of [...p.changes, ...p.needsAPerson]) if (wanted.has(item.changeId)) Object.assign(item, stamp);
    for (const r of p.recommendations) {
      const mine = p.changes.filter((c) => r.changeIds.includes(c.changeId));
      r.userMarkedPublished = mine.length > 0 && mine.every((c) => c.decision === 'published');
    }
  }
  pack.summary = summarize(pack.pages);
  doc.set('report', pack);
  doc.set('counts', pack.summary);
  doc.markModified('report');
  doc.markModified('counts');
  await doc.save();
  return serializeHandoff(doc.toObject() as LeanDoc);
}

/** Records what the user did with one change. Touches only the handoff document. */
export async function decide(id: string, changeId: string, body: DecisionBody) {
  const doc = await HandoffDoc.findById(validId(id, 'Handoff'));
  if (!doc) throw new NotFoundError('Handoff');
  const pack = doc.get('report') as HandoffPack;
  let hit = false;
  const stamp = { decision: body.decision, note: body.note ?? null, decidedAt: new Date().toISOString() };
  for (const p of pack.pages) {
    for (const item of [...p.changes, ...p.needsAPerson]) {
      if (item.changeId === changeId) { Object.assign(item, stamp); hit = true; }
    }
    for (const r of p.recommendations) {
      const mine = p.changes.filter((c) => r.changeIds.includes(c.changeId));
      r.userMarkedPublished = mine.length > 0 && mine.every((c) => c.decision === 'published');
    }
  }
  if (!hit) throw new NotFoundError('Change');
  pack.summary = summarize(pack.pages);
  doc.set('report', pack);
  doc.set('counts', pack.summary);
  doc.markModified('report');
  doc.markModified('counts');
  await doc.save();
  return serializeHandoff(doc.toObject() as LeanDoc);
}
