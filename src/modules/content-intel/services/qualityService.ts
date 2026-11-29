import { NotFoundError } from '../../../shared/errors';
import type { PageMetrics } from '../../search-console/engine/opportunities';
import { GscSnapshot } from '../../search-console/models';
import { templatePattern } from '../../search-gaps/services/templates';
import { GoogleSeoAudit, GoogleSeoSiteAudit } from '../../seo-auditor/models';
import type { SeoAuditReport } from '../../seo-auditor/types';
import { siteTermStats } from '../../seo-improvement-strategist/engine/searchAware';
import { normUrl } from '../../seo-improvement-strategist/engine/searchConsole';
import { peerOf, scorePageQuality, type QualityReport } from '../engine/quality';
import { PageQuality, type LeanDoc } from '../models';

/** Scores and stores page quality for audited pages. No network: it reads stored audits and Search Console data. */

const hostOf = (u: string) => {
  try {
    return new URL(u).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return '';
  }
};

/** The newest Search Console snapshot whose property covers this host (for the intent dimension). */
async function snapshotFor(host: string): Promise<LeanDoc | null> {
  const snaps = (await GscSnapshot.find({}, { siteUrl: 1 }).sort({ createdAt: -1 }).limit(20).lean()) as LeanDoc[];
  const hit = snaps.find((s) => String(s.siteUrl).toLowerCase().replace(/^sc-domain:/, '').replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '') === host);
  return hit ? ((await GscSnapshot.findById(hit._id).lean()) as LeanDoc | null) : null;
}

/** Scores every completed page of a site audit (pages are compared with each other for templated wording and reused images). */
export async function scoreSiteAudit(siteAuditId: string): Promise<{ scored: number; average: number | null }> {
  const site = (await GoogleSeoSiteAudit.findById(siteAuditId).lean()) as LeanDoc | null;
  if (!site) throw new NotFoundError('Site audit');
  const ids = ((site.pages ?? []) as { auditId: string | null }[]).map((p) => p.auditId).filter(Boolean) as string[];
  return scoreAudits(ids, siteAuditId);
}

export async function scoreAudits(auditIds: string[], siteAuditId: string | null = null): Promise<{ scored: number; average: number | null }> {
  const docs = (await GoogleSeoAudit.find({ _id: { $in: auditIds }, status: 'completed' }, { report: 1 }).lean()) as LeanDoc[];
  const pages = docs.filter((d) => d.report?.extracted).map((d) => ({ auditId: String(d._id), url: String((d.report as SeoAuditReport).overview.finalUrl || (d.report as SeoAuditReport).overview.submittedUrl), report: d.report as SeoAuditReport }));
  if (!pages.length) return { scored: 0, average: null };
  const host = hostOf(pages[0]!.url);
  const snap = await snapshotFor(host);
  const gscPages = (snap?.pages ?? []) as PageMetrics[];
  const byUrl = new Map(gscPages.map((p) => [normUrl(p.url), p]));
  const site = gscPages.length ? siteTermStats(gscPages) : undefined;
  const peers = pages.map((p) => peerOf(p.url, p.report));
  let total = 0;
  for (const p of pages) {
    const q = scorePageQuality({ url: p.url, report: p.report, peers, gsc: byUrl.get(normUrl(p.url)) ?? null, site });
    total += q.score;
    await PageQuality.updateOne({ url: p.url, auditId: p.auditId }, { $set: { host: hostOf(p.url), template: templatePattern(p.url), siteAuditId, score: q.score, grade: q.grade, dimensions: q.dimensions, findings: q.findings.slice(0, 15), strengths: q.strengths, signals: q.signals, scoredAt: new Date() } }, { upsert: true });
  }
  return { scored: pages.length, average: Math.round(total / pages.length) };
}

/** Scores one stored audit on its own (no peers), e.g. to show a single page. */
export async function scoreAudit(auditId: string): Promise<QualityReport> {
  const d = (await GoogleSeoAudit.findById(auditId, { report: 1, status: 1 }).lean()) as LeanDoc | null;
  if (!d?.report?.extracted) throw new NotFoundError('Completed audit');
  const r = d.report as SeoAuditReport;
  return scorePageQuality({ url: r.overview.finalUrl || r.overview.submittedUrl, report: r });
}

/** The latest score of each page of a host, weakest first, with a summary by template. */
export async function siteQuality(host: string, limit = 100) {
  const h = host.toLowerCase().replace(/^www\./, '').replace(/^sc-domain:/, '').replace(/^https?:\/\//, '').replace(/\/.*$/, '');
  const rows = (await PageQuality.aggregate([
    { $match: { host: h } },
    { $sort: { scoredAt: -1 } },
    { $group: { _id: '$url', doc: { $first: '$$ROOT' } } },
    { $replaceRoot: { newRoot: '$doc' } },
    { $sort: { score: 1 } },
    { $limit: Math.min(500, limit) },
  ])) as LeanDoc[];
  const templates = new Map<string, { template: string; pages: number; total: number; weak: number }>();
  for (const r of rows) {
    const t = templates.get(r.template) ?? { template: r.template, pages: 0, total: 0, weak: 0 };
    t.pages++;
    t.total += r.score;
    if (r.score < 55) t.weak++;
    templates.set(r.template, t);
  }
  return {
    host: h,
    pages: rows.map((r) => ({ url: r.url, template: r.template, score: r.score, grade: r.grade, dimensions: r.dimensions, findings: r.findings, strengths: r.strengths, scoredAt: r.scoredAt, auditId: r.auditId })),
    templates: [...templates.values()].map((t) => ({ template: t.template, pages: t.pages, average: Math.round(t.total / t.pages), weak: t.weak })).sort((a, b) => a.average - b.average),
    average: rows.length ? Math.round(rows.reduce((n, r) => n + r.score, 0) / rows.length) : null,
  };
}
