import { AppError, NotFoundError, ValidationError } from '../../../shared/errors';
import { pageText, type PageInput } from '../../seo-improvement-strategist/engine/util';
import { getPlanDoc } from '../../seo-improvement-strategist/services/planService';
import { loadPageAudit, loadSiteAudit } from '../../seo-improvement-strategist/services/inputLoader';
import type { ImprovementPlanReport, Recommendation } from '../../seo-improvement-strategist/types';
import { emptyAi, getDraftProvider, runDraftAi } from '../ai/draftAi';
import { runRewriteAi } from '../ai/rewriteAi';
import { buildPreview } from '../engine/assemble';
import { checkFacts, FACT_CHECKED_TYPES } from '../engine/factGuard';
import { splitSensitive } from '../engine/sensitive';
import { draftDeterministic, pageByUrl, type RawChange } from '../engine/deterministic';
import { PageDraftDoc, type LeanDoc } from '../models';
import { searchesOf } from '../../expert/searches';
import { notBetter } from '../../verification/better';
import { draftToMarkdown } from '../report/markdown';
import { ENGINE_VERSION, PROMPT_VERSION, type CreateDraftBody, type DraftReport, type NotDrafted, type PageChange, type PageDraft } from '../types';

export const AI_MAX_PAGES = 5;
const AI_RECS_PER_CALL = 6;
const REWRITE_MAX_RECS = 4;

async function loadPages(plan: LeanDoc): Promise<PageInput[]> {
  const loaded = plan.siteAuditId ? await loadSiteAudit(String(plan.siteAuditId)) : await loadPageAudit(String(plan.auditId));
  return loaded.pages;
}

function groupPages(changes: PageChange[], pages: PageInput[]): PageDraft[] {
  const order = new Map<string, number>();
  for (const c of changes) if (!order.has(c.pageUrl)) order.set(c.pageUrl, order.size);
  return [...order.keys()].map((url) => {
    const mine = changes.filter((c) => c.pageUrl === url);
    const page = pageByUrl(pages, url);
    return {
      pageUrl: url,
      title: page?.report.extracted.seo.title ?? null,
      changes: mine,
      preview: page ? buildPreview(page, mine) : mine.map((c) => `**${c.id} (${c.recommendationId}):**\n${c.after}`).join('\n\n'),
    };
  });
}

/**
 * Drafts the approved recommendations of one improvement plan. Only `approved` recommendations are used. Rules-based drafting runs
 * first; the optional AI stage then writes what needs writing, through the same validation as everything else. The plan and the
 * audits are only read.
 */
export async function createDraft(body: CreateDraftBody, actor = 'anonymous'): Promise<LeanDoc> {
  const plan = await getPlanDoc(body.planId);
  const report = plan.report as ImprovementPlanReport | null;
  if (!report) throw new AppError(409, 'PLAN_NOT_READY', 'The improvement plan has no stored report.');
  const approved = report.recommendations.filter((r) => r.status === 'approved');
  let selected = approved;
  if (body.recommendationIds) {
    const byId = new Map(report.recommendations.map((r) => [r.id, r]));
    const unknown = body.recommendationIds.filter((id) => !byId.has(id));
    const notApproved = body.recommendationIds.filter((id) => byId.has(id) && byId.get(id)!.status !== 'approved');
    if (unknown.length) throw new NotFoundError(`Recommendation ${unknown.join(', ')}`);
    if (notApproved.length) throw new ValidationError(`Only approved recommendations can be drafted. Not approved: ${notApproved.join(', ')}`);
    selected = body.recommendationIds.map((id) => byId.get(id)!);
  }
  if (!selected.length) throw new AppError(409, 'NO_APPROVED_RECOMMENDATIONS', 'No recommendation in this plan is approved yet. Approve the ones you want drafted first.');

  const pages = await loadPages(plan);
  const raw: RawChange[] = [];
  const notDrafted: NotDrafted[] = [];
  const notes: string[] = [];
  const aiQueue = new Map<string, Recommendation[]>();
  const rewriteQueue: Recommendation[] = [];
  const pending = new Map<string, { rec: Recommendation; reason: string }>();

  for (const rec of selected) {
    const out = draftDeterministic(rec, pages);
    raw.push(...out.changes);
    if (out.changes.length && out.notDrafted) notes.push(`${rec.id}: some parts were not drafted: ${out.notDrafted}`);
    if (out.changes.length) continue;
    if (out.needsAi && body.useAi && pageByUrl(pages, rec.pageUrl)) {
      if (out.rewrite) { rewriteQueue.push(rec); continue; }
      const list = aiQueue.get(rec.pageUrl) ?? [];
      list.push(rec);
      aiQueue.set(rec.pageUrl, list);
      pending.set(rec.id, { rec, reason: out.notDrafted ?? '' });
    } else notDrafted.push({ recommendationId: rec.id, pageUrl: rec.pageUrl, title: rec.title, reason: out.notDrafted ?? 'No safe draft.' });
  }

  const provider = getDraftProvider();
  const ai = emptyAi(body.useAi, body.useAi ? provider : undefined);
  ai.businessContextSupplied = !!body.businessContext;
  if (body.useAi) {
    let n = 0;
    for (const [url, recs] of aiQueue) {
      const page = pageByUrl(pages, url)!;
      if (++n > AI_MAX_PAGES) {
        for (const r of recs) notDrafted.push({ recommendationId: r.id, pageUrl: url, title: r.title, reason: `AI drafting is limited to ${AI_MAX_PAGES} pages per run (cost control). Run again for the rest.` });
        continue;
      }
      for (let i = 0; i < recs.length; i += AI_RECS_PER_CALL) {
        const chunk = recs.slice(i, i + AI_RECS_PER_CALL);
        const made = await runDraftAi(page, chunk, body.businessContext, ai, provider, body.competitorBrief);
        raw.push(...made);
        const done = new Set(made.map((c) => c.recommendationId));
        for (const r of chunk) {
          if (done.has(r.id)) continue;
          const why = ai.rejected.find((x) => x.recommendationId === r.id)?.reason;
          notDrafted.push({ recommendationId: r.id, pageUrl: url, title: r.title, reason: provider.synthetic ? 'The configured AI provider is the mock one, whose output is never used as a draft.' : why ? `The AI proposal was refused: ${why}` : 'The AI stage proposed nothing it could support from the page.' });
        }
      }
    }
  }
  if (body.useAi && rewriteQueue.length) {
    for (const [i, rec] of rewriteQueue.entries()) {
      if (i >= REWRITE_MAX_RECS) {
        notDrafted.push({ recommendationId: rec.id, pageUrl: rec.pageUrl, title: rec.title, reason: `Rewriting is limited to ${REWRITE_MAX_RECS} recommendations per run (cost control). Run again for the rest.` });
        continue;
      }
      const made = await runRewriteAi(pageByUrl(pages, rec.pageUrl)!, rec, ai, provider);
      raw.push(...made);
      if (!made.length) {
        const why = ai.rejected.find((x) => x.recommendationId === rec.id)?.reason;
        notDrafted.push({ recommendationId: rec.id, pageUrl: rec.pageUrl, title: rec.title, reason: provider.synthetic ? 'The configured AI provider is the mock one, whose output is never used as a draft.' : why ? `The AI rewrite was refused: ${why}` : 'The AI proposed no rewrite it could support from the page.' });
      }
    }
  }
  if (body.useAi && !ai.ran && !provider.synthetic && ai.note) notes.push(ai.note);

  const rank = new Map(selected.map((r, i) => [r.id, i]));
  raw.sort((a, b) => (rank.get(a.recommendationId) ?? 0) - (rank.get(b.recommendationId) ?? 0));
  if (body.leaveSensitiveAlone) {
    // a price, RERA detail, distance, return or date is never written or altered here: such a change is dropped, not held for approval
    const byRec = new Map(selected.map((r) => [r.id, r]));
    const { kept, left } = splitSensitive(raw);
    for (const c of left) notDrafted.push({ recommendationId: c.recommendationId, pageUrl: c.pageUrl, title: byRec.get(c.recommendationId)?.title ?? 'Change', reason: 'It states or changes a price, RERA detail, distance, return or date, so it was left as it is.' });
    raw.length = 0;
    raw.push(...kept);
  }
  // a change has to be better than what the page has now, whoever wrote it
  const searches = await searchesOf(raw.map((c) => c.pageUrl));
  for (const c of raw.splice(0)) {
    const page = pageByUrl(pages, c.pageUrl);
    const h1 = page?.report.extracted.headings.items.find((h) => h.level === 1)?.text ?? null;
    const typed = [...new Set([...(selected.find((r) => r.id === c.recommendationId)?.searches ?? []), ...searches(c.pageUrl)])].slice(0, 10);
    const worse = notBetter({ type: c.type, before: c.before, after: c.after, url: c.pageUrl, h1, pageText: page ? pageText(page.report) : null, searches: typed });
    if (!worse) raw.push({ ...c, ...(typed.length ? { searches: typed } : {}) });
    else notDrafted.push({ recommendationId: c.recommendationId, pageUrl: c.pageUrl, title: selected.find((r) => r.id === c.recommendationId)?.title ?? 'Change', reason: `“${c.after.replace(/\s+/g, ' ').slice(0, 90)}” is no better than what the page has now. ${worse.title}: ${worse.detail}` });
  }
  const changes: PageChange[] = raw.map((c, i) => ({ ...c, id: `CHG-${String(i + 1).padStart(3, '0')}`, status: 'proposed' as const }));
  for (const c of changes) {
    const page = pageByUrl(pages, c.pageUrl);
    if (!page || !FACT_CHECKED_TYPES.includes(c.type)) continue;
    const issues = checkFacts(c.after, { pageText: pageText(page.report), context: body.businessContext, before: c.before });
    if (issues.length) c.unconfirmedFacts = issues;
  }
  const held = changes.filter((c) => c.unconfirmedFacts?.length).length;
  if (held) notes.push(`${held} change${held === 1 ? '' : 's'} state figures a person must confirm before accepting (see unconfirmedFacts on each change).`);
  const draftPages = groupPages(changes, pages);
  const draftedRecs = new Set(changes.map((c) => c.recommendationId));
  const out: DraftReport = {
    schemaVersion: '1.0',
    engineVersion: ENGINE_VERSION,
    plan: { id: String(plan._id), url: plan.url, mode: plan.mode, auditId: plan.auditId ?? null, siteAuditId: plan.siteAuditId ?? null },
    coverage: { approved: selected.length, drafted: draftedRecs.size, notDrafted: notDrafted.length, changes: changes.length, ai: changes.filter((c) => c.origin === 'ai').length },
    pages: draftPages,
    notDrafted,
    ai,
    notes: [...notes, 'Drafts are proposals. Nothing was published or written to any website, and the plan, audit and scraped data were not changed.'],
  };
  const doc = await PageDraftDoc.create({
    planId: String(plan._id),
    auditId: plan.auditId ?? null,
    siteAuditId: plan.siteAuditId ?? null,
    url: plan.url,
    domain: plan.domain ?? '',
    engineVersion: ENGINE_VERSION,
    promptVersion: body.useAi ? PROMPT_VERSION : null,
    aiProvider: ai.ran ? ai.provider : null,
    aiModel: ai.ran ? ai.model : null,
    aiSynthetic: ai.synthetic,
    options: { useAi: body.useAi, recommendationIds: body.recommendationIds ?? null },
    counts: out.coverage,
    report: out,
    actor,
  });
  return doc.toObject() as LeanDoc;
}

export const serializeDraft = (d: LeanDoc, withReport = true) => {
  const base = { id: String(d._id), planId: d.planId, url: d.url, domain: d.domain, status: d.status, engineVersion: d.engineVersion, ai: { provider: d.aiProvider ?? null, model: d.aiModel ?? null, synthetic: !!d.aiSynthetic }, counts: d.counts ?? null, createdAt: d.createdAt };
  return withReport ? { ...base, report: d.report as DraftReport } : base;
};

export async function getDraftDoc(id: string): Promise<LeanDoc> {
  const d = (await PageDraftDoc.findById(id).lean()) as LeanDoc | null;
  if (!d) throw new NotFoundError('Page draft');
  return d;
}
export const getDraft = async (id: string) => serializeDraft(await getDraftDoc(id));
export const getDraftMarkdown = async (id: string) => draftToMarkdown((await getDraftDoc(id)).report as DraftReport);
export async function listDrafts(q: { planId?: string; page: number; limit: number }) {
  const filter = q.planId ? { planId: q.planId } : {};
  const [items, total] = await Promise.all([PageDraftDoc.find(filter).sort({ createdAt: -1 }).skip((q.page - 1) * q.limit).limit(q.limit).lean(), PageDraftDoc.countDocuments(filter)]);
  return { items: (items as LeanDoc[]).map((d) => serializeDraft(d, false)), page: q.page, limit: q.limit, total };
}

export interface StatusChange {
  changeId: string;
  status: PageChange['status'];
  note?: string;
  confirmFacts?: boolean;
}

/**
 * Marks changes accepted, rejected or proposed, all in one go: the draft and its pages are read once. Only the statuses
 * change; the previews are rebuilt without rejected changes. A change that cannot be accepted stays as it was and is
 * returned with the reason.
 */
export async function setChangeStatuses(id: string, wanted: StatusChange[]): Promise<Map<string, AppError>> {
  const doc = await getDraftDoc(id);
  const report = doc.report as DraftReport;
  // without the audit (gone or unreadable) the facts found at draft time count, and the previews are left as they were
  const inputs = await getPlanDoc(doc.planId).then(loadPages).catch(() => [] as PageInput[]);
  const refused = new Map<string, AppError>();
  const touched = new Set<PageDraft>();
  for (const w of wanted) {
    const page = report.pages.find((p) => p.changes.some((c) => c.id === w.changeId));
    const change = page?.changes.find((c) => c.id === w.changeId);
    if (!page || !change) throw new NotFoundError(`Change ${w.changeId}`);
    if (w.status === 'accepted') {
      // recomputed from the stored page, so drafts made before the guard existed are covered too
      const input = pageByUrl(inputs, page.pageUrl);
      const issues = input && FACT_CHECKED_TYPES.includes(change.type) ? checkFacts(change.after, { pageText: pageText(input.report), before: change.before }) : (change.unconfirmedFacts ?? []);
      change.unconfirmedFacts = issues.length ? issues : undefined;
      if (issues.length && !w.confirmFacts) {
        refused.set(w.changeId, new AppError(409, 'FACTS_NOT_CONFIRMED', `This change states figures that need a person to confirm them: ${issues.map((i) => i.detail).join(' ')} Accept it again with confirmFacts set to true once you have checked them.`));
        continue;
      }
    }
    change.status = w.status;
    change.review = { note: w.note ?? null, at: new Date().toISOString(), ...(w.status === 'accepted' && change.unconfirmedFacts?.length ? { factsConfirmed: true } : {}) };
    touched.add(page);
  }
  for (const page of touched) {
    const input = pageByUrl(inputs, page.pageUrl);
    if (input) page.preview = buildPreview(input, page.changes);
  }
  if (touched.size) await PageDraftDoc.updateOne({ _id: doc._id }, { $set: { report } });
  return refused;
}

/** The same for one change; throws when it cannot be accepted. */
export async function setChangeStatus(id: string, changeId: string, status: PageChange['status'], note: string | undefined, confirmFacts = false) {
  const why = (await setChangeStatuses(id, [{ changeId, status, note, confirmFacts }])).get(changeId);
  if (why) throw why;
  return serializeDraft((await getDraftDoc(id)) as LeanDoc);
}
