import { Types } from 'mongoose';
import { CrawlJob, CrawledPage, SEOAudit } from '../models';
import { getProject } from './crawlService';

/** Project-level roll-up: score distribution, category averages, top issues, extraction coverage, provider usage. */
export async function buildProjectReport(projectId: string) {
  const project = await getProject(projectId);
  const pid = new Types.ObjectId(projectId);

  const [pageStats, scoreStats, categoryAvgs, issueCounts, coverage, job, worst] = await Promise.all([
    CrawledPage.aggregate([
      { $match: { projectId: pid } },
      { $group: { _id: null, total: { $sum: 1 }, avgWords: { $avg: '$mainContent.wordCount' }, status2xx: { $sum: { $cond: [{ $lt: ['$httpStatus', 300] }, 1, 0] } }, errors: { $sum: { $cond: [{ $gte: ['$httpStatus', 400] }, 1, 0] } } } },
    ]),
    SEOAudit.aggregate([
      { $match: { projectId: pid } },
      { $group: { _id: null, audited: { $sum: 1 }, avg: { $avg: '$totalScore' }, min: { $min: '$totalScore' }, max: { $max: '$totalScore' }, excellent: { $sum: { $cond: [{ $gte: ['$totalScore', 80] }, 1, 0] } }, fair: { $sum: { $cond: [{ $and: [{ $gte: ['$totalScore', 50] }, { $lt: ['$totalScore', 80] }] }, 1, 0] } }, poor: { $sum: { $cond: [{ $lt: ['$totalScore', 50] }, 1, 0] } } } },
    ]),
    SEOAudit.aggregate([
      { $match: { projectId: pid } },
      { $unwind: '$categoryScores' },
      { $match: { 'categoryScores.applicable': true } },
      { $group: { _id: '$categoryScores.category', label: { $first: '$categoryScores.label' }, avgScore: { $avg: '$categoryScores.score' }, maxPoints: { $first: '$categoryScores.maxPoints' } } },
    ]),
    SEOAudit.aggregate([
      { $match: { projectId: pid } },
      { $unwind: '$issues' },
      { $group: { _id: '$issues.checkId', message: { $first: '$issues.message' }, severity: { $first: '$issues.severity' }, category: { $first: '$issues.category' }, pages: { $sum: 1 } } },
      { $sort: { pages: -1 } },
      { $limit: 15 },
    ]),
    CrawledPage.aggregate([
      { $match: { projectId: pid } },
      { $group: { _id: null, n: { $sum: 1 }, title: { $sum: { $cond: ['$coverage.title', 1, 0] } }, description: { $sum: { $cond: ['$coverage.description', 1, 0] } }, headings: { $sum: { $cond: ['$coverage.headings', 1, 0] } }, images: { $sum: { $cond: ['$coverage.images', 1, 0] } }, links: { $sum: { $cond: ['$coverage.links', 1, 0] } }, mainContent: { $sum: { $cond: ['$coverage.mainContent', 1, 0] } }, structuredData: { $sum: { $cond: ['$coverage.structuredData', 1, 0] } } } },
    ]),
    CrawlJob.findOne({ projectId }).sort({ queuedAt: -1 }).lean(),
    SEOAudit.find({ projectId }, { pageId: 1, totalScore: 1 }).sort({ totalScore: 1 }).limit(10).lean(),
  ]);

  const worstPages = await CrawledPage.find({ _id: { $in: worst.map((w) => w.pageId) } }, { finalUrl: 1, 'seo.title': 1 }).lean();
  const urlById = new Map(worstPages.map((p) => [String(p._id), p.finalUrl]));

  const providerCounts = await CrawledPage.aggregate([{ $match: { projectId: pid } }, { $group: { _id: '$provider', n: { $sum: 1 } } }]);
  const statusCounts = await CrawledPage.aggregate([{ $match: { projectId: pid } }, { $group: { _id: '$extractionStatus', n: { $sum: 1 } } }]);

  const ps = pageStats[0] ?? { total: 0, avgWords: 0, status2xx: 0, errors: 0 };
  const ss = scoreStats[0];
  const cov = coverage[0];
  const pct = (n: number) => (cov?.n ? Math.round((n / cov.n) * 100) : null);

  return {
    project: { id: project._id, name: project.name, rootDomain: project.rootDomain, status: project.status, createdAt: project.createdAt },
    job: job ? { id: job._id, status: job.status, progress: job.progress, discovered: job.totalDiscovered, processed: job.totalProcessed, successful: job.successfulUrls, failed: job.failedUrls, skipped: job.skippedUrls, retries: job.retryCount, providerUsage: job.providerUsage, storedByProvider: job.storedByProvider ?? null, skippedReasons: countReasons(job.skippedDetails), skippedUrls: (job.skippedDetails ?? []).slice(0, 100), estimatedCredits: job.estimatedCredits, estimatedCostUsd: job.estimatedCostUsd } : null,
    pages: { total: ps.total, successful: ps.status2xx, httpErrors: ps.errors, averageWordCount: Math.round(ps.avgWords ?? 0), byExtractionStatus: Object.fromEntries(statusCounts.map((s) => [s._id, s.n])), byProvider: Object.fromEntries(providerCounts.map((s) => [s._id, s.n])) },
    onPageScore: ss
      ? { scoreType: 'rankpilot_on_page_v1', note: 'Deterministic on-page heuristic. Not a Google ranking score.', audited: ss.audited, average: Math.round(ss.avg), min: ss.min, max: ss.max, distribution: { excellent80plus: ss.excellent, fair50to79: ss.fair, poorUnder50: ss.poor } }
      : null,
    offPageScore: { available: false, reason: 'No off-page provider configured' },
    categoryAverages: categoryAvgs.map((c) => ({ category: c._id, label: c.label, averageScore: Math.round(c.avgScore * 10) / 10, maxPoints: c.maxPoints })),
    topIssues: issueCounts.map((i) => ({ checkId: i._id, message: i.message, severity: i.severity, category: i.category, affectedPages: i.pages })),
    extractionCoverage: cov
      ? { pagesMeasured: cov.n, titlePct: pct(cov.title), descriptionPct: pct(cov.description), headingsPct: pct(cov.headings), imagesPct: pct(cov.images), linksPct: pct(cov.links), mainContentPct: pct(cov.mainContent), structuredDataPct: pct(cov.structuredData), note: 'Share of pages where the element was present and extracted; absence may be genuine, not an extraction miss.' }
      : null,
    lowestScoringPages: worst.map((w) => ({ pageId: w.pageId, url: urlById.get(String(w.pageId)) ?? null, score: w.totalScore })),
    generatedAt: new Date().toISOString(),
  };
}

/** { reason: count } for the skipped URLs of a job. */
function countReasons(items: readonly { reason?: string | null }[] | undefined): Record<string, number> {
  const out: Record<string, number> = {};
  for (const i of items ?? []) { const r = i.reason ?? "unknown"; out[r] = (out[r] ?? 0) + 1; }
  return out;
}
