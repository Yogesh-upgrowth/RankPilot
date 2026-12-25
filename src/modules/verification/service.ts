import { config } from '../../config';
import { AppError } from '../../shared/errors';
import type { GroundingSource } from '../content-intel/engine/grounding';
import { getHandoff } from '../handoff/services/handoffService';
import type { HandoffPack } from '../handoff/types';
import { GoogleSeoAudit } from '../seo-auditor/models';
import { ImprovementPlan } from '../seo-improvement-strategist/models';
import { lookupVolumes } from '../seo-research/services/keywordVolumes';
import { BLOCKING, checkChange, checkPageRead, type AuditFacts, type CheckResult } from './engine';
import { ExpertPage } from '../expert/models';
import { searchesOf } from '../expert/searches';
import type { Identity } from './identity';
import { record, verifyKeywordVolumes } from './ledger';
import { Check, CHECK_STATUSES, SUBJECT_TYPES } from './models';

type Lean = Record<string, any>;
const isId = (s: unknown) => typeof s === 'string' && /^[a-f\d]{24}$/i.test(s);
const sameHost = (a: string, b: string) => new URL(a).hostname.replace(/^www\./, '') === new URL(b).hostname.replace(/^www\./, '');
const normText = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();

/** What the audits behind a hand-off read on each page: the facts of the fetch, and the text to check changes against. */
async function pagesOfPlan(planId: unknown): Promise<Map<string, { facts: AuditFacts; sources: GroundingSource[]; identity: Identity }>> {
  const out = new Map<string, { facts: AuditFacts; sources: GroundingSource[]; identity: Identity }>();
  if (!isId(planId)) return out;
  const plan = (await ImprovementPlan.findById(planId, { 'report.pages.url': 1, 'report.pages.auditId': 1 }).lean().catch(() => null)) as Lean | null;
  for (const p of ((plan?.report?.pages ?? []) as { url: string; auditId: string }[]).slice(0, 50)) {
    if (!isId(p.auditId)) continue;
    const a = (await GoogleSeoAudit.findById(p.auditId, { 'report.overview': 1, 'report.extracted.mainContent': 1, 'report.extracted.seo': 1, 'report.extracted.headings': 1, 'report.extracted.structuredData.jsonLd': 1 }).lean().catch(() => null)) as Lean | null;
    const rep = a?.report;
    if (!rep?.overview) continue;
    const ex = rep.extracted ?? {};
    const sources: GroundingSource[] = [{ name: 'page text', text: String(ex.mainContent?.text ?? '') }];
    const meta = [ex.seo?.title, ex.seo?.metaDescription].filter(Boolean).join('\n');
    if (meta) sources.push({ name: "page's current title and description", text: meta });
    const ld = JSON.stringify(ex.structuredData?.jsonLd ?? []);
    if (ld.length > 2) sources.push({ name: 'structured data on the page', text: ld.slice(0, 200_000) });
    out.set(p.url, {
      facts: { submittedUrl: rep.overview.submittedUrl ?? p.url, finalUrl: rep.overview.finalUrl ?? p.url, httpStatus: Number(rep.overview.httpStatus ?? 0), pageTitle: rep.overview.pageTitle ?? null, wordCount: Number(ex.mainContent?.wordCount ?? 0) },
      sources,
      identity: { url: p.url, title: ex.seo?.title ?? null, h1: ((ex.headings?.items ?? []) as { level: number; text: string }[]).find((h) => h.level === 1)?.text ?? null, text: String(ex.mainContent?.text ?? '') },
    });
  }
  return out;
}

export interface HandoffVerification {
  handoffId: string;
  /** changes that failed a blocking check (or whose page was not read properly): never published automatically */
  blocked: string[];
  problems: { changeId: string; pageUrl: string; type: string; failed: string[]; warnings: string[] }[];
  counts: Record<(typeof CHECK_STATUSES)[number], number>;
}

/**
 * Checks every change of a hand-off pack (and the pages they are for) and records the results. The closed loop calls it
 * before publishing and leaves out every change in `blocked`.
 */
export async function verifyHandoff(handoffId: string, ctx: { cycleId?: string | null; siteUrl?: string | null } = {}): Promise<HandoffVerification> {
  const doc = await getHandoff(handoffId);
  const pack = doc.report as HandoffPack;
  const pages = await pagesOfPlan(doc.planId);
  const counts = { pass: 0, warn: 0, fail: 0, unverified: 0 };
  const tally = (rs: CheckResult[]) => rs.forEach((x) => (counts[x.status] += 1));
  const context = { handoffId, cycleId: ctx.cycleId ?? null, siteUrl: ctx.siteUrl ?? null };

  // the same title or description proposed for two pages
  const firstPage = new Map<string, string>();
  const duplicateOf = new Map<string, string>();
  for (const page of pack.pages) {
    for (const c of page.changes) {
      if (c.type !== 'replace_title' && c.type !== 'replace_meta_description') continue;
      const key = `${c.type}\n${normText(c.after)}`;
      const seen = firstPage.get(key);
      if (seen && seen !== page.pageUrl) duplicateOf.set(c.changeId, seen);
      else if (!seen) firstPage.set(key, page.pageUrl);
    }
  }
  // and a title another page of the site already has
  const titles = pack.pages.flatMap((page) => page.changes.filter((c) => c.type === 'replace_title').map((c) => ({ id: c.changeId, url: page.pageUrl, title: c.after.trim() })));
  if (titles.length) {
    const live = (await ExpertPage.find({ 'read.title': { $in: titles.map((t) => t.title) } }, { url: 1, 'read.title': 1 }).lean()) as Lean[];
    for (const t of titles) {
      const other = live.find((p) => p.read.title === t.title && p.url !== t.url && sameHost(p.url, t.url));
      if (other) duplicateOf.set(t.id, other.url);
    }
  }

  const searches = await searchesOf(pack.pages.map((p) => p.pageUrl));
  const blocked: string[] = [];
  const problems: HandoffVerification['problems'] = [];
  for (const page of pack.pages) {
    const read = pages.get(page.pageUrl);
    let pageFailed: string[] = [];
    if (read) {
      const rs = checkPageRead(read.facts);
      tally(rs);
      await record('page', page.pageUrl, rs, { ...context, pageUrl: page.pageUrl }, { replace: true });
      pageFailed = rs.filter((x) => x.status === 'fail').map((x) => x.title);
    }
    for (const c of page.changes) {
      const rs = checkChange({ type: c.type, before: c.before, after: c.after, origin: c.origin, basis: c.basis ?? null, verdict: c.verdict, sources: read?.sources ?? [], duplicateOf: duplicateOf.get(c.changeId) ?? null, identity: read?.identity ?? null, searches: [...(c.searches ?? []), ...searches(page.pageUrl)] });
      tally(rs);
      await record('change', `${handoffId}:${c.changeId}`, rs, { ...context, pageUrl: page.pageUrl, changeId: c.changeId, type: c.type }, { replace: true });
      const failed = [...pageFailed.map((t) => `Page: ${t}`), ...rs.filter((x) => x.status === 'fail' && BLOCKING.has(x.checkId)).map((x) => x.title)];
      const warnings = rs.filter((x) => x.status === 'warn').map((x) => x.title);
      if (failed.length) blocked.push(c.changeId);
      if (failed.length || warnings.length) problems.push({ changeId: c.changeId, pageUrl: page.pageUrl, type: c.type, failed, warnings });
    }
  }
  return { handoffId, blocked, problems, counts };
}

/** Volume checks for any list of keywords, from what is stored (used by the API and after research runs). */
export async function verifyKeywords(body: { keywords: string[]; country: string; language: string }) {
  const target = { country: body.country, language: body.language };
  const { keywords } = await lookupVolumes(body.keywords, target);
  const counts = await verifyKeywordVolumes(keywords.map((k) => ({ keyword: k.keyword, volume: k.volume })), target, config.research.keywords.ttlDays, { via: 'api' });
  return { checked: keywords.length, counts };
}

// ------------------------------------------------------------------------------------------------ reading the ledger
export async function checksSummary() {
  const rows = (await Check.aggregate([{ $group: { _id: { t: '$subjectType', s: '$status' }, n: { $sum: 1 }, last: { $max: '$checkedAt' } } }])) as { _id: { t: string; s: string }; n: number; last: Date }[];
  const areas = Object.fromEntries(SUBJECT_TYPES.map((t) => [t, { pass: 0, warn: 0, fail: 0, unverified: 0, lastCheckedAt: null as string | null }]));
  for (const r of rows) {
    const a = areas[r._id.t];
    if (!a) continue;
    (a as Record<string, unknown>)[r._id.s] = r.n;
    const last = new Date(r.last).toISOString();
    if (!a.lastCheckedAt || last > a.lastCheckedAt) a.lastCheckedAt = last;
  }
  const latestProblems = (await Check.find({ status: { $in: ['fail', 'warn'] } }, { _id: 0 }).sort({ checkedAt: -1 }).limit(30).lean()) as Lean[];
  return { areas, latestProblems: latestProblems.map(view) };
}

const view = (d: Lean) => ({ subjectType: d.subjectType, subject: d.subject, checkId: d.checkId, status: d.status, title: d.title, detail: d.detail, evidence: d.evidence ?? null, context: d.context ?? {}, checkedAt: new Date(d.checkedAt).toISOString() });

export async function listChecks(q: { subjectType?: string; status?: string; subject?: string; handoffId?: string; limit: number; page: number }) {
  const filter: Record<string, unknown> = {};
  if (q.subjectType) filter.subjectType = q.subjectType;
  if (q.status) filter.status = q.status;
  if (q.subject) filter.subject = q.subject;
  if (q.handoffId) {
    if (!isId(q.handoffId)) throw new AppError(400, 'BAD_ID', 'handoffId must be an id');
    filter['context.handoffId'] = q.handoffId;
  }
  const [items, total] = await Promise.all([Check.find(filter, { _id: 0 }).sort({ checkedAt: -1, subject: 1, checkId: 1 }).skip((q.page - 1) * q.limit).limit(q.limit).lean(), Check.countDocuments(filter)]);
  return { total, page: q.page, limit: q.limit, items: (items as Lean[]).map(view) };
}
