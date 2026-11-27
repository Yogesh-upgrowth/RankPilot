import mongoose from 'mongoose';
import { AppError, NotFoundError } from '../../../shared/errors';
import { GoogleSeoAudit, GoogleSeoSiteAudit, type LeanDoc } from '../../seo-auditor/models';
import type { SeoAuditReport } from '../../seo-auditor/types';
import type { SiteSummary } from '../../seo-auditor/types/site';
import type { PageInput } from '../engine/util';

export interface LoadedAudit {
  mode: 'page' | 'site';
  pages: PageInput[];
  siteSummary: SiteSummary | null;
  auditId: string | null;
  siteAuditId: string | null;
  knowledgeBaseVersion: string | null;
  scoringVersion: string | null;
  auditedAt: string | null;
  skipped: { url: string; reason: string }[];
}

const toObjectId = (id: string) => {
  if (!mongoose.isValidObjectId(id)) throw new NotFoundError('Audit');
  return id;
};

const pageOf = (d: LeanDoc): PageInput | null => {
  const report = d.report as SeoAuditReport | null;
  if (d.status !== 'completed' || !report?.extracted || !report.ruleResults) return null;
  return { auditId: String(d._id), url: d.submittedUrl as string, report };
};

/**
 * Reads the stored Agent 1 report(s). The audit is the source of truth: Agent 2 does not fetch the page again, does not re-run
 * any rule and never writes to the audit. (Agent 1 does its own scan, so a Module 1 ScrapedPageOutput is not needed; the audit
 * report carries the extracted snapshot the plan reads.)
 */
export async function loadPageAudit(auditId: string): Promise<LoadedAudit> {
  const d = (await GoogleSeoAudit.findById(toObjectId(auditId)).lean()) as LeanDoc | null;
  if (!d) throw new NotFoundError('Audit');
  const page = pageOf(d);
  if (!page) throw new AppError(409, 'AUDIT_NOT_READY', d.status === 'completed' ? 'The audit has no stored report to plan from.' : `The audit is ${d.status}. Wait until it is completed.`);
  return { mode: 'page', pages: [page], siteSummary: null, auditId, siteAuditId: null, knowledgeBaseVersion: page.report.overview.knowledgeBaseVersion, scoringVersion: page.report.overview.scoringVersion, auditedAt: page.report.overview.auditedAt, skipped: [] };
}

export async function loadSiteAudit(siteAuditId: string): Promise<LoadedAudit> {
  const s = (await GoogleSeoSiteAudit.findById(toObjectId(siteAuditId)).lean()) as LeanDoc | null;
  if (!s) throw new NotFoundError('Site audit');
  if (s.status !== 'completed') throw new AppError(409, 'AUDIT_NOT_READY', `The site audit is ${s.status}. Wait until it is completed.`);
  const entries = ((s.pages ?? []) as { auditId?: string; url: string }[]).filter((p) => p.auditId && mongoose.isValidObjectId(p.auditId));
  const docs = (await GoogleSeoAudit.find({ _id: { $in: entries.map((e) => e.auditId) } }).lean()) as LeanDoc[];
  const byId = new Map(docs.map((d) => [String(d._id), d]));
  const pages: PageInput[] = [];
  const skipped: LoadedAudit['skipped'] = [];
  for (const e of entries) {
    const d = byId.get(e.auditId!);
    const p = d ? pageOf(d) : null;
    if (p) pages.push({ ...p, url: e.url ?? p.url });
    else skipped.push({ url: e.url, reason: d ? `audit ${d.status}` : 'audit not found' });
  }
  if (!pages.length) throw new AppError(409, 'AUDIT_NOT_READY', 'None of the pages in this site audit has a completed report.');
  const first = pages[0]!.report;
  return { mode: 'site', pages, siteSummary: (s.summary as SiteSummary | null) ?? null, auditId: null, siteAuditId, knowledgeBaseVersion: first.overview.knowledgeBaseVersion, scoringVersion: first.overview.scoringVersion, auditedAt: first.overview.auditedAt, skipped };
}
