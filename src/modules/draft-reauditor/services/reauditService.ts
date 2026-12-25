import { AppError, FetchError, NotFoundError } from '../../../shared/errors';
import { config } from '../../../config';
import { logger } from '../../../shared/logger';
import { msLeft, needTime } from '../../../shared/runtime/background';
import { MongoResponseCache } from '../../content-generation/models';
import { cacheKey } from '../../content-generation/providers/base';
import { extractPage } from '../../scraper/extractors';
import { evaluateRules } from '../../seo-auditor/evaluators/engine';
import { getKnowledgeBase } from '../../seo-auditor/knowledge';
import { extractDocExtras } from '../../seo-auditor/scanner/docExtras';
import { extractHtmlExtras } from '../../seo-auditor/scanner/htmlExtras';
import { scanPage, scannerDeps } from '../../seo-auditor/scanner/pageScanner';
import { validateAuditUrl } from '../../seo-auditor/scanner/urlValidation';
import { normalizeInput } from '../../seo-auditor/services/auditService';
import { computeScores } from '../../seo-auditor/scoring/engine';
import { AI_RULE_IDS, runAiAssist, type AiRun } from '../../seo-auditor/ai/aiAssist';
import type { AiUsageSummary, ScanEvidence } from '../../seo-auditor/types';
import { PageDraftDoc } from '../../page-draft-generator/models';
import { getPlanDoc } from '../../seo-improvement-strategist/services/planService';
import { applyChanges, normalizeHtml, type ChangeInput } from '../engine/applyChanges';
import { diffRules, judgeRecommendations, stillNeedsWork, type RuleLike } from '../engine/compare';
import { verifyChanges } from '../engine/verifyChanges';
import { DraftReaudit, type LeanDoc } from '../models';
import { reauditToMarkdown } from '../report/markdown';
import { ENGINE_VERSION, type CreateReauditBody, type Outcome, type PageAiInfo, type PageReaudit, type ReauditReport, type ScoreSnapshot } from '../types';

/** Test seam: how a page is fetched. The default is the same fetcher Agent 1 uses. */
export const reauditDeps = { scrape: (url: string) => scannerDeps.scrape(url, { timeoutMs: config.audit.fetchTimeoutMs, keepHtml: true }) };

/** A safety ceiling, not a working limit: pages are re-audited one after another inside one request, so the cap only stops an absurdly long request. */
export const REAUDIT_MAX_PAGES = 50;
const MAX_PAGES = REAUDIT_MAX_PAGES;
const validId = (id: string) => { if (!/^[a-f\d]{24}$/i.test(id)) throw new NotFoundError('Re-audit'); return id; };

/** Rebuilds the content-derived evidence (extracted page, HTML extras, document extras) for `html`, keeping the technical lookups of the one real scan. */
function withContent(base: ScanEvidence, html: string): ScanEvidence {
  const page = extractPage({ html, requestedUrl: base.requestedUrl, finalUrl: base.finalUrl, statusCode: base.statusCode, contentType: base.contentType, xRobotsTag: base.xRobotsTag, redirectChain: base.redirectChain });
  const extras = extractHtmlExtras(html, page.finalUrl, page.structuredData.jsonLd, page.content.article.byline, null);
  extras.firstParagraph = page.content.article.paragraphs[0] ?? page.content.page.paragraphs[0] ?? '';
  const docs = extractDocExtras({ html, rawHtml: null, finalUrl: page.finalUrl, contentTypeHeader: base.contentType ?? null, links: page.links.items, jsonLd: page.structuredData.jsonLd, canonicalHref: page.seo.canonical ?? null });
  docs.favicon.rootIcoStatus = base.docs.favicon.rootIcoStatus;
  return { ...base, page, extras, docs };
}

const snapshot = (scan: ScanEvidence, scores: ReturnType<typeof computeScores>): ScoreSnapshot => ({ seo: scores.overall.score ?? null, aio: scores.aio.score ?? null, coveragePct: scores.coverage.coveragePct ?? null, words: scan.page.content.article.wordCount });

const AI_PAGE_LIMIT = 2;
const AI_LIMIT_NOTE = `AI checks limited to ${AI_PAGE_LIMIT} pages per re-audit (cost control)`;

/** One AI review of one copy of the page. Never throws; null means "no usable model verdicts" (not eligible, synthetic, or the call failed). */
async function aiReview(scan: ScanEvidence, input: ReturnType<typeof normalizeInput>, label: string): Promise<{ run: AiRun | null; usage: AiUsageSummary | null; note: string | null }> {
  if (!scan.isHtml || scan.accessBlocked || scan.page.content.article.wordCount < 30) return { run: null, usage: null, note: `There was not enough readable page text for an AI review of the ${label} copy.` };
  try {
    const kb = getKnowledgeBase();
    const aiRules = kb.rules.filter((r) => r.enabled && r.validationType === 'ai_assisted' && AI_RULE_IDS.includes(r.id as never) && (!r.applicability.requires?.includes('targetKeyword') || input.targetKeyword) && (!r.applicability.requires?.includes('targetAudience') || input.targetAudience));
    const run = await runAiAssist(input, scan, aiRules);
    if (run.usage.synthetic) return { run: null, usage: run.usage, note: `The AI provider is a mock (synthetic), so no editorial verdicts were used for the ${label} copy.` };
    if (!run.usage.ran) return { run: null, usage: run.usage, note: run.usage.note ?? `The AI review of the ${label} copy did not run.` };
    return { run, usage: run.usage, note: null };
  } catch (err) {
    logger.warn({ err: (err as Error)?.message }, 're-audit AI review failed; rule-based results are unaffected');
    return { run: null, usage: null, note: `The AI review of the ${label} copy could not be completed.` };
  }
}

async function reauditPage(pageUrl: string, changes: ChangeInput[], recs: { id: string; title: string; sourceRuleIds: string[] }[], notDrafted: { recommendationId: string; title: string; reason: string }[], ai: { requested: boolean; allowed: boolean } = { requested: false, allowed: false }): Promise<PageReaudit> {
  const empty: PageReaudit = { pageUrl, status: 'failed', error: null, before: null, after: null, applied: [], improved: [], regressed: [], verdicts: [], stillNeedsWork: [], unchangedRules: 0 };
  try {
    const validated = await validateAuditUrl(pageUrl);
    const scraped = await reauditDeps.scrape(validated.url);
    if (!scraped.html) return { ...empty, error: 'The page could not be read as HTML, so the draft cannot be re-audited.' };
    const input = normalizeInput({ url: validated.url, options: { aiAssist: false, linkCheck: false, pageSpeed: false } }, validated.url);
    // One real scan supplies the technical evidence (robots.txt, sitemap, status). Both versions of the page are then rebuilt
    // from the same HTML so the only difference between them is the drafted changes.
    const base = await scanPage(validated.url, input, undefined, scraped);
    if (base.accessBlocked || !base.isHtml) return { ...empty, error: base.blockReason ? `The page could not be read (${base.blockReason}).` : 'The page is not an HTML page.' };
    const original = normalizeHtml(scraped.html);
    const { html: draftHtml, applied } = applyChanges(original, changes);
    const kb = getKnowledgeBase();
    const beforeScan = withContent(base, original);
    const afterScan = withContent(base, draftHtml);
    let pageAi: PageAiInfo | undefined;
    let beforeRun: AiRun | null = null;
    let afterRun: AiRun | null = null;
    let aiInput = input;
    if (ai.requested) {
      if (!ai.allowed) pageAi = { requested: true, ran: false, provider: null, model: null, inputTokens: 0, outputTokens: 0, estimatedCostUsd: null, note: AI_LIMIT_NOTE };
      else {
        aiInput = normalizeInput({ url: validated.url, options: { aiAssist: true, linkCheck: false, pageSpeed: false } }, validated.url);
        // one after the other, never in parallel: the provider's per-minute token limit is small
        const rb = await aiReview(beforeScan, aiInput, 'original');
        const ra = await aiReview(afterScan, aiInput, 'changed');
        // both copies or neither: a one-sided AI verdict would make the scores differ for reasons other than the drafted changes
        if (rb.run && ra.run) { beforeRun = rb.run; afterRun = ra.run; }
        const used = [rb.usage, ra.usage].filter((u): u is AiUsageSummary => !!u);
        const real = used.filter((u) => u.ran && !u.synthetic);
        const cost = real.map((u) => u.estimatedCostUsd);
        const notes = [rb.note, ra.note, ...real.map((u) => u.note)].filter(Boolean) as string[];
        pageAi = {
          requested: true,
          ran: !!(beforeRun && afterRun),
          provider: (real[0] ?? used[0])?.provider ?? null,
          model: (real[0] ?? used[0])?.model ?? null,
          inputTokens: real.reduce((n, u) => n + u.inputTokens, 0),
          outputTokens: real.reduce((n, u) => n + u.outputTokens, 0),
          estimatedCostUsd: real.length && cost.every((c) => c !== null) ? cost.reduce((n, c) => n + (c as number), 0) : null,
          note: notes.length ? [...new Set(notes)].join(' ') : null,
        };
      }
    }
    const beforeRes = evaluateRules(kb, beforeRun ? aiInput : input, beforeScan, beforeRun).results;
    const afterRes = evaluateRules(kb, afterRun ? aiInput : input, afterScan, afterRun).results;
    const beforeScores = computeScores(kb, beforeRes);
    const afterScores = computeScores(kb, afterRes);
    const like = (rs: typeof beforeRes): RuleLike[] => rs.map((r) => ({ ruleId: r.ruleId, ruleName: r.ruleName, status: r.status, severity: r.severity, validationMethod: r.validationMethod }));
    const b = like(beforeRes);
    const a = like(afterRes);
    const diff = diffRules(b, a);
    const checks = verifyChanges(changes, applied, { afterHtml: draftHtml, beforeHtml: original, afterArticleText: afterScan.page.content.article.text, recTitles: new Map(recs.map((r) => [r.id, r.title])) });
    const verdicts = judgeRecommendations(recs, applied, b, a, checks);
    return {
      pageUrl,
      status: 'completed',
      error: null,
      before: snapshot(beforeScan, beforeScores),
      after: snapshot(afterScan, afterScores),
      applied,
      improved: diff.improved,
      regressed: diff.regressed,
      verdicts,
      unchangedRules: diff.unchanged,
      stillNeedsWork: [
        ...stillNeedsWork({ after: a, regressed: diff.regressed, applied, notDrafted, aiRulesNotRun: pageAi?.ran ? 0 : a.filter((r) => r.validationMethod === 'ai_assisted' && r.status === 'not_verifiable').length }),
        ...verdicts.filter((v) => v.outcome === 'check_failed').map((v) => ({ kind: 'failing_rule' as const, recommendationId: v.recommendationId, text: `${v.recommendationId} "${v.title}": ${v.explanation}` })),
      ],
      ...(pageAi ? { editorial: pageAi.ran ? diff.editorial : [], ai: pageAi } : {}),
    };
  } catch (err) {
    // the message tells the user to check the server logs, so the real error has to be there
    logger.warn({ err: (err as Error)?.message, stack: String((err as Error)?.stack ?? '').split('\n').slice(0, 4).join(' | '), pageUrl }, 're-audit of a page failed');
    return { ...empty, error: err instanceof AppError ? err.message : err instanceof FetchError ? 'The page did not respond in time, so it could not be re-audited. Try again in a minute.' : 'The page could not be re-audited. Check the server logs.' };
  }
}

const memory = new MongoResponseCache();

export async function createReaudit(body: CreateReauditBody, actor = 'anonymous'): Promise<LeanDoc> {
  const draft = (await PageDraftDoc.findById(body.draftId).lean()) as LeanDoc | null;
  if (!draft) throw new NotFoundError('Draft');
  const draftReport = draft.report as { pages: { pageUrl: string; changes: (ChangeInput & { status: string })[] }[]; notDrafted: { recommendationId: string; pageUrl: string; title: string; reason: string }[] } | null;
  if (!draftReport) throw new AppError(409, 'DRAFT_NOT_READY', 'The draft has no stored report.');
  const wanted = (s: string) => s === 'accepted' || (body.include === 'accepted_and_proposed' && s === 'proposed');
  const pages = draftReport.pages.map((p) => ({ pageUrl: p.pageUrl, changes: p.changes.filter((c) => wanted(c.status)) })).filter((p) => p.changes.length);
  if (!pages.length) throw new AppError(409, 'NO_ACCEPTED_CHANGES', body.include === 'accepted' ? 'No drafted change is accepted yet. Accept the changes you want checked first.' : 'The draft has no change to check.');
  if (pages.length > MAX_PAGES) throw new AppError(400, 'TOO_MANY_PAGES', `A re-audit checks up to ${MAX_PAGES} pages at a time; this draft has ${pages.length} with changes.`);

  const plan = await getPlanDoc(String(draft.planId));
  const planRecs = ((plan.report?.recommendations ?? []) as any[]).map((r) => ({ id: r.id as string, title: r.title as string, sourceRuleIds: (r.evidence?.sourceRuleIds ?? []) as string[], pageUrl: r.pageUrl as string }));

  const results: PageReaudit[] = [];
  const aiRequested = body.aiAssist === true;
  for (const [i, p] of pages.entries()) {
    const ids = new Set(p.changes.map((c) => c.recommendationId));
    // in a run that can be carried on, a page that is done is kept for half an hour, so the next invocation only checks the others
    const key = msLeft() === null ? null : cacheKey(['reaudit', String(draft._id), p.pageUrl, String(aiRequested), JSON.stringify(p.changes)]);
    const kept = key ? ((await memory.get(key))?.data as PageReaudit | undefined) : undefined;
    if (!kept) needTime(25_000);
    const r = kept ?? (await reauditPage(p.pageUrl, p.changes, planRecs.filter((x) => ids.has(x.id)), draftReport.notDrafted.filter((n) => n.pageUrl === p.pageUrl), { requested: aiRequested, allowed: i < AI_PAGE_LIMIT }));
    if (key && !kept && r.status === 'completed') await memory.set(key, { data: r, model: 'none', provider: 'reaudit' }, 30 * 60_000);
    results.push(r);
  }
  const aiPages = results.filter((r) => r.ai?.ran).length;
  const aiNote = !aiRequested
    ? 'Only rule-based checks ran. Editorial checks that need a language model were not run, so content quality beyond those rules is not measured. Links were not checked for broken destinations.'
    : `${aiPages} of ${results.length} pages had editorial checks run by a language model (limited to ${AI_PAGE_LIMIT} pages per re-audit for cost control). Editorial checks are judged by a language model and can vary between runs; treat them as a second opinion. Pages where they did not run say why. Links were not checked for broken destinations.`;

  const outcomes: Record<Outcome, number> = { improved: 0, partly_improved: 0, no_change: 0, worse: 0, not_measurable: 0, not_applied: 0, confirmed_in_copy: 0, check_failed: 0 };
  results.forEach((r) => r.verdicts.forEach((v) => { outcomes[v.outcome]++; }));
  const report: ReauditReport = {
    schemaVersion: '1.0',
    engineVersion: ENGINE_VERSION,
    draft: { id: String(draft._id), planId: String(draft.planId), url: String(draft.url) },
    include: body.include,
    pages: results,
    summary: {
      pages: results.length,
      changesApplied: results.reduce((n, r) => n + r.applied.filter((c) => c.applied).length, 0),
      changesNotApplied: results.reduce((n, r) => n + r.applied.filter((c) => !c.applied).length, 0),
      improvedRules: results.reduce((n, r) => n + r.improved.length, 0),
      regressedRules: results.reduce((n, r) => n + r.regressed.length, 0),
      outcomes,
    },
    notes: [
      'The page was fetched once and audited twice from that copy: as it is, and with the drafted changes applied to its HTML. Only the drafted changes differ between the two.',
      'This checks a constructed copy of the page. Nothing was published, and the real page may render differently once the changes are built into the site.',
      aiNote,
      'The original audit, the plan and the drafts were not modified. Recommendation statuses are not changed by a re-audit.',
    ],
  };
  const ok = results.some((r) => r.status === 'completed');
  const doc = await DraftReaudit.create({ draftId: String(draft._id), planId: String(draft.planId), url: String(draft.url), include: body.include, status: ok ? 'completed' : 'failed', engineVersion: ENGINE_VERSION, counts: report.summary, report, actor });
  return doc.toObject() as LeanDoc;
}

export const serializeReaudit = (doc: LeanDoc) => ({ id: String(doc._id), draftId: doc.draftId, planId: doc.planId, url: doc.url, include: doc.include, status: doc.status, engineVersion: doc.engineVersion, counts: doc.counts, createdAt: doc.createdAt, report: doc.report });

export async function getReaudit(id: string): Promise<LeanDoc> {
  const doc = (await DraftReaudit.findById(validId(id)).lean()) as LeanDoc | null;
  if (!doc) throw new NotFoundError('Re-audit');
  return doc;
}
export async function getReauditMarkdown(id: string): Promise<string> {
  return reauditToMarkdown(((await getReaudit(id)).report) as ReauditReport);
}
export async function listReaudits(q: { draftId?: string; page: number; limit: number }) {
  const filter = q.draftId ? { draftId: q.draftId } : {};
  const [items, total] = await Promise.all([DraftReaudit.find(filter).sort({ createdAt: -1 }).skip((q.page - 1) * q.limit).limit(q.limit).select('-report').lean(), DraftReaudit.countDocuments(filter)]);
  return { items: items.map((d) => ({ id: String(d._id), draftId: d.draftId, url: d.url, status: d.status, counts: d.counts, createdAt: d.createdAt })), page: q.page, limit: q.limit, total };
}
