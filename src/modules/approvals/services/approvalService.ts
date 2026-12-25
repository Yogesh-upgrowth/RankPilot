import crypto from 'node:crypto';
import { AppError, NotFoundError } from '../../../shared/errors';
import { logger } from '../../../shared/logger';
import { markClaims, reviewClaims } from '../../content-intel/engine/claims';
import { groundClaims, type GroundingSource } from '../../content-intel/engine/grounding';
import { decideMany, getHandoff } from '../../handoff/services/handoffService';
import type { HandoffPack } from '../../handoff/types';
import { GoogleSeoAudit } from '../../seo-auditor/models';
import { ImprovementPlan } from '../../seo-improvement-strategist/models';
import { Approval, type LeanDoc } from '../models';
import { APPROVAL_TTL_DAYS, type DecideApprovalBody, type ListApprovalsQuery } from '../types';

/**
 * The approval inbox. The closed loop publishes title and description changes by itself, but never one that states a
 * sensitive claim (see content-intel/engine/claims.ts) until a person approves those exact words. Approving is a
 * deliberate act: the person confirms they checked every flagged figure, and the decision is pinned to a hash of the
 * text, so different words need a new approval.
 */

export const textHash = (type: string, text: string) => crypto.createHash('sha256').update(`${type}\n${text}`).digest('hex');

/** Set by the loop module (it must not be imported here): called once a person approves, to publish the change. */
export const approvalHooks: { onApproved: ((a: { loopId: string; handoffId: string; changeId: string }) => Promise<void>) | null } = { onApproved: null };

/** Page text per URL, from the audits the hand-off's plan was built on: what grounding checks the claims against. */
async function pageSources(planId: string | null | undefined): Promise<Map<string, GroundingSource[]>> {
  const out = new Map<string, GroundingSource[]>();
  if (!planId || !/^[a-f\d]{24}$/i.test(planId)) return out;
  const plan = (await ImprovementPlan.findById(planId, { 'report.pages.url': 1, 'report.pages.auditId': 1 }).lean().catch(() => null)) as LeanDoc | null;
  for (const p of ((plan?.report?.pages ?? []) as { url: string; auditId: string }[]).slice(0, 25)) {
    if (!/^[a-f\d]{24}$/i.test(p.auditId ?? '')) continue;
    const a = (await GoogleSeoAudit.findById(p.auditId, { 'report.extracted.mainContent.text': 1, 'report.extracted.structuredData.jsonLd': 1, 'report.extracted.seo': 1 }).lean().catch(() => null)) as LeanDoc | null;
    const ex = a?.report?.extracted;
    if (!ex) continue;
    const sources: GroundingSource[] = [{ name: 'page text', text: String(ex.mainContent?.text ?? '') }];
    const meta = [ex.seo?.title, ex.seo?.metaDescription].filter(Boolean).join('\n');
    if (meta) sources.push({ name: "page's current title and description", text: meta });
    const ld = JSON.stringify(ex.structuredData?.jsonLd ?? []);
    if (ld.length > 2) sources.push({ name: 'structured data on the page', text: ld.slice(0, 200_000) });
    out.set(p.url, sources);
  }
  return out;
}

export interface HoldResult {
  /** waiting for a person, or rejected: must not be published */
  held: string[];
  /** a person approved these exact words */
  approved: string[];
}

/**
 * Looks at every change of `types` in a hand-off pack and opens an approval for each one that states a sensitive claim.
 * Idempotent: an existing approval for the same words is kept as it is; new words reset it to pending.
 */
export async function holdSensitiveChanges(handoffId: string, ctx: { loopId: string | null; cycleId: string | null; siteUrl: string | null; types: string[] }): Promise<HoldResult> {
  const doc = await getHandoff(handoffId);
  const pack = doc.report as HandoffPack;
  const wanted = new Set(ctx.types);
  const out: HoldResult = { held: [], approved: [] };
  let sources: Map<string, GroundingSource[]> | null = null;
  for (const page of pack.pages) {
    for (const c of page.changes) {
      if (!wanted.has(c.type) || c.verdict.doNotPublish || c.decision === 'skipped') continue;
      const review = reviewClaims(c.after);
      if (!review.requiresApproval) continue;
      const hash = textHash(c.type, c.after);
      const existing = (await Approval.findOne({ handoffId, changeId: c.changeId }).lean()) as LeanDoc | null;
      if (existing && existing.textHash === hash) {
        if (existing.status === 'approved') out.approved.push(c.changeId);
        else out.held.push(c.changeId);
        continue;
      }
      sources ??= await pageSources(doc.planId);
      const grounding = groundClaims(c.after, [...(sources.get(page.pageUrl) ?? []), ...(c.before ? [{ name: 'text it replaces', text: c.before }] : [])]);
      await Approval.findOneAndUpdate(
        { handoffId, changeId: c.changeId },
        {
          $set: {
            loopId: ctx.loopId, cycleId: ctx.cycleId, siteUrl: ctx.siteUrl, pageUrl: page.pageUrl, type: c.type, before: c.before, text: c.after, textHash: hash,
            origin: c.origin ?? 'deterministic', basis: c.basis ?? null, claims: review.claims.map((x) => ({ kind: x.kind, text: x.text, vague: x.vague, ...(x.forbidden ? { forbidden: x.forbidden } : {}) })),
            grounding, reasons: review.reasons, status: 'pending', decidedBy: null, decidedAt: null, note: null, publishCycleId: null,
          },
        },
        { upsert: true },
      );
      out.held.push(c.changeId);
    }
  }
  return out;
}

/** Of these changes, the ones that need an approval they do not have (the loop's merge rule asks this). */
export async function unapprovedChanges(handoffId: string, changes: { changeId: string; type: string; text: string }[]): Promise<string[]> {
  const sensitive = changes.filter((c) => reviewClaims(c.text).requiresApproval);
  if (!sensitive.length) return [];
  const rows = (await Approval.find({ handoffId, changeId: { $in: sensitive.map((c) => c.changeId) } }).lean()) as LeanDoc[];
  const by = new Map(rows.map((r) => [r.changeId as string, r]));
  return sensitive.filter((c) => {
    const a = by.get(c.changeId);
    return !(a && a.status === 'approved' && a.textHash === textHash(c.type, c.text));
  }).map((c) => c.changeId);
}

/** Who approved these changes ("alice, bob"), or null when nobody did. */
export async function approvers(handoffId: string, changeIds: string[]): Promise<string | null> {
  const rows = (await Approval.find({ handoffId, changeId: { $in: changeIds }, status: 'approved' }, { decidedBy: 1 }).lean()) as LeanDoc[];
  return [...new Set(rows.map((r) => r.decidedBy as string | null).filter(Boolean))].join(', ') || null;
}

/** Pages with a decision still open: the next cycle leaves them alone, so two proposals never compete for one title. */
export async function pagesAwaitingApproval(loopId: string): Promise<string[]> {
  const rows = (await Approval.find({ loopId, status: 'pending' }, { pageUrl: 1 }).lean()) as LeanDoc[];
  return [...new Set(rows.map((r) => r.pageUrl as string))];
}

export function serializeApproval(a: LeanDoc) {
  return {
    id: String(a._id),
    status: a.status,
    siteUrl: a.siteUrl,
    pageUrl: a.pageUrl,
    type: a.type,
    before: a.before,
    text: a.text,
    marked: markClaims(a.text),
    origin: a.origin,
    basis: a.basis,
    claims: a.claims ?? [],
    grounding: a.grounding ?? [],
    reasons: a.reasons ?? [],
    handoffId: a.handoffId,
    changeId: a.changeId,
    loopId: a.loopId,
    cycleId: a.cycleId,
    publishCycleId: a.publishCycleId ?? null,
    decidedBy: a.decidedBy ?? null,
    decidedAt: a.decidedAt ?? null,
    note: a.note ?? null,
    createdAt: a.createdAt,
  };
}

export async function listApprovals(q: ListApprovalsQuery) {
  const filter: Record<string, unknown> = {};
  if (q.status !== 'all') filter.status = q.status;
  if (q.siteUrl) filter.siteUrl = q.siteUrl;
  const [rows, pending] = await Promise.all([
    Approval.find(filter).sort({ createdAt: -1 }).limit(q.limit).lean() as Promise<LeanDoc[]>,
    Approval.countDocuments({ status: 'pending', ...(q.siteUrl ? { siteUrl: q.siteUrl } : {}) }),
  ]);
  return { pending, approvals: rows.map(serializeApproval) };
}

export async function getApproval(id: string) {
  const a = (await Approval.findById(id).lean()) as LeanDoc | null;
  if (!a) throw new NotFoundError('Approval');
  return serializeApproval(a);
}

/**
 * A person's decision. Approving requires `confirmChecked` (they checked each flagged figure against a current source).
 * Approved changes are handed to the loop to publish; a rejected one is marked skipped in its change pack.
 */
export async function decideApproval(id: string, body: DecideApprovalBody, actor: string) {
  if (body.decision === 'approved' && !body.confirmChecked) throw new AppError(422, 'CONFIRMATION_REQUIRED', 'Confirm that you checked every flagged figure against a current, reliable source before approving.');
  const a = (await Approval.findOneAndUpdate({ _id: id, status: 'pending' }, { $set: { status: body.decision, decidedBy: actor, decidedAt: new Date(), note: body.note ?? null } }, { new: true }).lean()) as LeanDoc | null;
  if (!a) {
    const cur = (await Approval.findById(id).lean()) as LeanDoc | null;
    if (!cur) throw new NotFoundError('Approval');
    throw new AppError(409, 'ALREADY_DECIDED', `This was already ${cur.status}${cur.decidedBy ? ` by ${cur.decidedBy}` : ''}.`);
  }
  if (body.decision === 'rejected') {
    await decideMany(a.handoffId, [a.changeId], 'skipped', `Rejected by ${actor}${body.note ? `: ${body.note}` : ''}.`).catch((err) => logger.warn({ err: (err as Error).message }, 'could not mark the rejected change skipped'));
  } else if (a.loopId && approvalHooks.onApproved) {
    await approvalHooks.onApproved({ loopId: a.loopId, handoffId: a.handoffId, changeId: a.changeId }).catch((err) => logger.warn({ err: (err as Error).message }, 'approved change could not be queued for publishing'));
  }
  return serializeApproval(a);
}

/** Approvals left open too long expire: the page has moved on, and the next cycle proposes against the current page. */
export async function expireStaleApprovals(now = Date.now()): Promise<number> {
  const r = await Approval.updateMany({ status: 'pending', createdAt: { $lt: new Date(now - APPROVAL_TTL_DAYS * 86_400_000) } }, { $set: { status: 'expired', decidedBy: 'schedule', decidedAt: new Date(now), note: `Not decided within ${APPROVAL_TTL_DAYS} days.` } });
  return r.modifiedCount;
}

/** Marks approvals as published by a cycle (so the inbox can say where each one went). */
export async function markPublished(handoffId: string, changeIds: string[], cycleId: string): Promise<void> {
  if (changeIds.length) await Approval.updateMany({ handoffId, changeId: { $in: changeIds }, status: 'approved' }, { $set: { publishCycleId: cycleId } });
}
