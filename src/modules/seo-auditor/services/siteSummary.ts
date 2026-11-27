import type { KnowledgeBase, RuleSourceRef, SeoAuditReport } from '../types';
import type { CrossPageFinding, RepeatedIssue, SitePageRow, SiteSummary } from '../types/site';
import { nearDuplicateClusters } from './contentSimilarity';
import { buildSiteOpportunities } from './siteOpportunities';

export interface PageOutcome {
  auditId: string;
  url: string;
  status: 'completed' | 'failed' | 'running' | 'queued';
  error?: { code?: string; message?: string } | null;
  report?: SeoAuditReport | null;
}

const SEVERITY_WEIGHT = { critical: 5, high: 3, medium: 2, low: 1, informational: 0 } as const;
const round1 = (n: number) => Math.round(n * 10) / 10;
const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
const normUrl = (u: string) => u.replace(/#.*$/, '').replace(/\/$/, '');

function sourceFor(kb: KnowledgeBase, id: string, section: string): RuleSourceRef {
  const s = kb.sources.get(id)!;
  return { id: s.id, title: s.title, url: s.url, section };
}

/**
 * Combines the per-page reports into a site view. The site score is the plain mean of the pages that were scored (a page that could
 * not be read has no score and is not counted as 0); the lowest page is shown beside it so one weak page cannot hide in an
 * average. Cross-page checks (duplicate titles and descriptions) are findings only: they never change any page's score.
 */
export function summarizeSite(outcomes: PageOutcome[], kb: KnowledgeBase): SiteSummary {
  const rows: SitePageRow[] = outcomes.map((o) => {
    const r = o.report;
    const scored = r && r.overview.overallSeoScore !== null;
    let note: string | null = null;
    if (o.status === 'failed') note = o.error?.message ?? 'The audit failed.';
    else if (r && !scored) note = r.scores.overall.note;
    return {
      auditId: o.auditId,
      url: o.url,
      finalUrl: r?.overview.finalUrl ?? null,
      title: r?.overview.pageTitle ?? null,
      status: o.status,
      httpStatus: r?.overview.httpStatus ?? null,
      seoScore: r?.overview.overallSeoScore ?? null,
      aioScore: r?.overview.aioReadinessScore ?? null,
      rating: r?.overview.overallRating ?? null,
      coveragePct: r?.overview.coveragePct ?? null,
      failed: r?.coverage.failed ?? 0,
      warnings: r?.coverage.warning ?? 0,
      note,
    };
  });

  const done = outcomes.filter((o) => o.status === 'completed' && o.report);
  const scoredRows = rows.filter((r) => r.seoScore !== null);
  const mean = (xs: number[]) => (xs.length ? round1(xs.reduce((a, b) => a + b, 0) / xs.length) : null);
  const aio = rows.filter((r) => r.aioScore !== null).map((r) => r.aioScore as number);
  const byScore = [...scoredRows].sort((a, b) => (a.seoScore as number) - (b.seoScore as number));
  const pick = (r: SitePageRow | undefined) => (r ? { auditId: r.auditId, url: r.url, seoScore: r.seoScore as number } : null);

  // ---- issues that repeat across pages
  const issueMap = new Map<string, { sample: SeoAuditReport['ruleResults'][number]; urls: string[]; failed: boolean }>();
  for (const o of done) {
    for (const rr of o.report!.ruleResults) {
      if ((rr.status !== 'failed' && rr.status !== 'warning') || rr.severity === 'informational') continue;
      const e = issueMap.get(rr.ruleId) ?? { sample: rr, urls: [], failed: false };
      e.urls.push(o.url);
      if (rr.status === 'failed') e.failed = true;
      issueMap.set(rr.ruleId, e);
    }
  }
  const repeatedIssues: RepeatedIssue[] = [...issueMap.entries()]
    .filter(([, e]) => e.urls.length >= 2)
    .map(([ruleId, e]) => ({
      ruleId,
      ruleName: e.sample.ruleName,
      severity: e.sample.severity,
      status: e.failed ? ('failed' as const) : ('warning' as const),
      pages: e.urls.length,
      of: done.length,
      urls: e.urls,
      recommendation: e.sample.recommendation,
      source: e.sample.source,
    }))
    .sort((a, b) => SEVERITY_WEIGHT[b.severity] * b.pages - SEVERITY_WEIGHT[a.severity] * a.pages || a.ruleId.localeCompare(b.ruleId));

  // ---- duplicates across the audited pages (only readable, completed pages are compared)
  const crossPage: CrossPageFinding[] = [];
  const readable = done.filter((o) => o.report!.overview.httpStatus < 400);
  const group = (id: CrossPageFinding['id'], values: (o: PageOutcome) => string, severity: CrossPageFinding['severity'], text: (v: string, n: number) => string, src: RuleSourceRef) => {
    const m = new Map<string, { raw: string; urls: string[] }>();
    for (const o of readable) {
      const raw = values(o).trim();
      const key = norm(raw);
      if (!key) continue;
      const e = m.get(key) ?? { raw, urls: [] };
      if (!e.urls.includes(o.url)) e.urls.push(o.url);
      m.set(key, e);
    }
    for (const e of m.values()) if (e.urls.length >= 2) crossPage.push({ id, severity, value: e.raw.slice(0, 160), urls: e.urls, explanation: text(e.raw.slice(0, 80), e.urls.length), source: src });
  };
  group('duplicate_title', (o) => o.report!.extracted.seo.title ?? '', 'medium', (v, n) => `${n} audited pages share the title "${v}". Google recommends a title unique to each page.`, sourceFor(kb, 'title-links', 'Best practices for influencing title links'));
  group('duplicate_meta_description', (o) => o.report!.extracted.seo.metaDescription ?? '', 'low', (v, n) => `${n} audited pages share the same meta description ("${v}…"). A description should summarise its own page.`, sourceFor(kb, 'snippets', 'Best practices for creating quality meta descriptions'));
  group('duplicate_h1', (o) => o.report!.extracted.headings.items.find((h) => h.level === 1)?.text ?? '', 'low', (v, n) => `${n} audited pages share the main heading "${v}". Each page should make clear what it is about.`, sourceFor(kb, 'title-links', 'Best practices for influencing title links'));
  // different pages that all declare one canonical: the canonical may be wrong (it tells Google those pages are copies of it)
  const canon = new Map<string, string[]>();
  for (const o of readable) {
    const c = o.report!.extracted.seo.canonical;
    if (!c) continue;
    const l = canon.get(normUrl(c)) ?? [];
    if (!l.some((u) => normUrl(u) === normUrl(o.report!.overview.finalUrl))) l.push(o.report!.overview.finalUrl);
    canon.set(normUrl(c), l);
  }
  for (const [c, urls] of canon) {
    if (urls.length >= 2) crossPage.push({ id: 'shared_canonical', severity: 'high', value: c, urls, explanation: `${urls.length} different pages all declare ${c} as their canonical, telling Google they are copies of that page. Confirm that is intended.`, source: sourceFor(kb, 'canonical', 'Best practices') });
  }

  // pages whose body text largely repeats (templated or copied content): Google clusters near-duplicates and shows one of them
  for (const c of nearDuplicateClusters(readable.map((o) => ({ url: o.url, text: (o.report!.extracted.mainContent as { text?: string } | undefined)?.text ?? '' })))) {
    const pct = Math.round(c.minLinkedSimilarity * 100);
    crossPage.push({
      id: 'near_duplicate_content',
      severity: 'high',
      value: `${c.urls.length} pages, at least ${pct}% shared text`,
      urls: c.urls,
      explanation: `${c.urls.length} audited pages repeat much of the same body text (at least ${pct}% of the shorter page's 5-word phrases appear in the other). Google groups near-identical pages and picks one to show in results, so the others can be left out of the index or not rank. Each page needs substantially unique content.`,
      source: sourceFor(kb, 'canonical', 'Duplicate content and canonicalization'),
    });
  }

  const notes: string[] = [];
  const unscored = rows.filter((r) => r.status === 'completed' && r.seoScore === null).length;
  if (unscored) notes.push(`${unscored} page${unscored === 1 ? '' : 's'} could not be scored (blocked, not HTML, or too little evidence). They are left out of the average, not counted as zero.`);
  const failed = outcomes.filter((o) => o.status === 'failed').length;
  if (failed) notes.push(`${failed} audit${failed === 1 ? '' : 's'} failed (see each page's reason).`);
  if (done.length < 3) notes.push('Fewer than 3 pages were audited, so cross-page findings and the site average say little about the whole site.');
  notes.push('A sample of pages is not the whole site: repeated issues suggest template-wide problems, but unaudited pages may differ.');

  return {
    pagesRequested: outcomes.length,
    pagesCompleted: done.length,
    pagesFailed: failed,
    pagesScored: scoredRows.length,
    averageSeoScore: mean(scoredRows.map((r) => r.seoScore as number)),
    averageAioScore: mean(aio),
    lowest: pick(byScore[0]),
    highest: pick(byScore[byScore.length - 1]),
    spread: byScore.length ? round1((byScore[byScore.length - 1]!.seoScore as number) - (byScore[0]!.seoScore as number)) : null,
    rows,
    repeatedIssues,
    crossPage,
    // defensive: older stored reports and test fixtures may lack the extracted snapshot parts read here
    opportunities: buildSiteOpportunities(
      readable.filter((o) => o.report!.extracted?.links && o.report!.extracted?.mainContent && o.report!.ruleResults).map((o) => ({ url: o.url, report: o.report! })),
      crossPage,
    ),
    weakest: byScore.slice(0, 2).map((r) => pick(r)!),
    notes,
  };
}
