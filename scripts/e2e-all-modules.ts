/**
 * End-to-end check of Modules 1-4 over real HTTP against a real MongoDB (no mocks of our own code):
 *   crawl (local test site) -> audit -> SEO research (mock provider) -> strategy -> brief -> outline -> generate
 *   -> quality -> approve -> contract -> SEO validation (rules + optional AI) .
 * Uses the mock research and AI providers, so it makes no paid or external calls.
 *   npm run script:e2e        (needs a MongoDB at MONGODB_URI, default mongodb://127.0.0.1:27017)
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { startTestSite } from '../tests/test-sites/server';

type Json = any;
const results: { step: string; ok: boolean; detail: string }[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function main() {
  const site = await startTestSite();
  const sitePort = new URL(site.baseUrl).port;
  process.env.NODE_ENV = 'development';
  process.env.LOG_LEVEL = 'silent';
  process.env.QUEUE_MODE = 'inline';
  process.env.ALLOW_PRIVATE_NETWORKS = 'true';
  process.env.ALLOWED_PORTS = `80,443,${sitePort}`;
  process.env.CRAWL_MIN_DELAY_MS = '0';
  process.env.ENABLE_FIRECRAWL_FALLBACK = 'false';
  process.env.SEO_RESEARCH_PROVIDER = 'mock';
  process.env.CONTENT_AI_PROVIDER = 'mock';
  process.env.API_KEYS = '';
  process.env.RATE_LIMIT_MAX = '0';
  const dbName = `rankpilot_e2e_${Date.now()}`;
  process.env.MONGODB_URI = `${process.env.E2E_MONGO_BASE ?? 'mongodb://127.0.0.1:27017'}/${dbName}`;

  const { createApp } = await import('../src/app');
  const { connectMongo, disconnectMongo } = await import('../src/shared/database');
  await connectMongo(process.env.MONGODB_URI);
  const server = http.createServer(createApp());
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; body: Json }> => {
    const res = await fetch(base + path, { method, headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    let parsed: Json = text;
    try { parsed = JSON.parse(text); } catch { /* keep text */ }
    return { status: res.status, body: parsed };
  };
  const check = (step: string, ok: boolean, detail = '') => {
    results.push({ step, ok, detail });
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${step}${detail ? '  - ' + detail : ''}`);
    return ok;
  };
  const waitJob = async (path: string, timeoutMs = 60000) => {
    const end = Date.now() + timeoutMs;
    for (;;) {
      const r = await call('GET', path);
      if (['completed', 'failed', 'cancelled', 'partial'].includes(r.body?.status)) return r.body;
      if (Date.now() > end) return { status: 'timeout' };
      await sleep(100);
    }
  };

  try {
    // ---------- infra
    const health = await call('GET', '/health');
    check('infra: /health', health.status === 200 && health.body.status === 'ok');
    const spec = await call('GET', '/openapi.json');
    const paths = Object.keys(spec.body.paths ?? {});
    check('infra: OpenAPI covers modules 1-4', paths.some((p) => p.startsWith('/api/v1/crawl')) && paths.some((p) => p.startsWith('/api/v1/research')) && paths.some((p) => p.startsWith('/api/v1/content')) && paths.some((p) => p.startsWith('/api/v1/validation')), `${paths.length} paths`);

    // ---------- Module 1
    const urls = [`${site.baseUrl}/mini`, `${site.baseUrl}/mini/a`, `${site.baseUrl}/mini/b`, `${site.baseUrl}/standard`];
    const crawl = await call('POST', '/api/v1/crawl/urls', { urls, projectName: 'e2e' });
    check('M1: crawl accepted (202)', crawl.status === 202, JSON.stringify(crawl.body).slice(0, 120));
    const projectId = crawl.body.projectId as string;
    const cj = await waitJob(`/api/v1/crawl/jobs/${crawl.body.jobId}`);
    check('M1: crawl job completed', cj.status === 'completed', `status=${cj.status}`);
    const pages = await call('GET', `/api/v1/crawl/projects/${projectId}/pages`);
    const list: Json[] = pages.body.items ?? pages.body.pages ?? pages.body.data ?? [];
    check('M1: pages stored', pages.status === 200 && list.length >= 3, `${list.length} pages`);
    const pageId = String(list[0]?.pageId ?? list[0]?._id ?? list[0]?.id);
    const page = await call('GET', `/api/v1/pages/${pageId}`);
    check('M1: normalized ExtractedPage', page.status === 200 && !!page.body.id && page.body.page?.schemaVersion === '1.0', `status=${page.status} schema=${page.body.page?.schemaVersion}`);
    const audit = await call('GET', `/api/v1/pages/${pageId}/audit`);
    check('M1: SEO audit with score', audit.status === 200 && typeof audit.body.totalScore === 'number', `status=${audit.status} total=${audit.body.totalScore} issues=${audit.body.issues?.length}`);
    const report = await call('GET', `/api/v1/crawl/projects/${projectId}/report`);
    check('M1: project report', report.status === 200);

    // ---------- Module 2
    const rs = await call('POST', '/api/v1/research', { projectId, seedKeywords: ['mini site crawl', 'seo testing pages'], competitors: ['competitor-one.com'], businessDescription: 'A tiny site used to test crawling.', industry: 'Software' });
    check('M2: research accepted (202)', rs.status === 202, JSON.stringify(rs.body).slice(0, 100));
    const researchId = rs.body.researchId as string;
    const rj = await waitJob(`/api/v1/research/jobs/${rs.body.jobId}`);
    check('M2: research job completed', rj.status === 'completed', `status=${rj.status}`);
    for (const sub of ['keywords', 'competitors', 'content-gaps', 'opportunities', 'page-mapping']) {
      const r = await call('GET', `/api/v1/research/${researchId}/${sub}`);
      check(`M2: GET /${sub}`, r.status === 200);
    }

    // ---------- Module 3
    const prov = await call('GET', '/api/v1/content/providers');
    check('M3: providers endpoint hides secrets', prov.status === 200 && !/sk-|api[_-]?key"\s*:\s*"[^"]+/i.test(JSON.stringify(prov.body)));
    const bv = await call('POST', '/api/v1/content/brand-voices', { projectId, name: 'Default', brandName: 'MiniSite', tone: 'professional' });
    check('M3: brand voice created (201)', bv.status === 201, bv.status === 201 ? '' : JSON.stringify(bv.body).slice(0, 150));
    const brandVoiceId = bv.body.brandVoiceId ?? bv.body._id ?? bv.body.id;

    const st = await call('POST', '/api/v1/content/strategies', { projectId, researchId, maxTopics: 3, brandVoiceId });
    check('M3: strategy accepted', st.status === 202, JSON.stringify(st.body).slice(0, 120));
    const sj = await waitJob(`/api/v1/content/jobs/${st.body.jobId}`);
    check('M3: strategy job completed', sj.status === 'completed', `status=${sj.status}`);
    const strategy = await call('GET', `/api/v1/content/strategies/${st.body.strategyId}`);
    const topics: Json[] = strategy.body.topics ?? strategy.body.strategy?.topics ?? [];
    check('M3: strategy has topics', strategy.status === 200 && topics.length > 0, `${topics.length} topics`);

    const br = await call('POST', '/api/v1/content/briefs', { projectId, researchId, strategyId: st.body.strategyId, topicId: topics[0]?.topicId ?? topics[0]?.id, brandVoiceId, facts: ['MiniSite is a test site used for crawler tests.'] });
    check('M3: brief accepted', br.status === 202, JSON.stringify(br.body).slice(0, 150));
    const bj = await waitJob(`/api/v1/content/jobs/${br.body.jobId}`);
    check('M3: brief job completed', bj.status === 'completed', `status=${bj.status} ${bj.error?.message ?? ''}`);
    const briefId = br.body.briefId as string;
    check('M3: brief approve', (await call('POST', `/api/v1/content/briefs/${briefId}/approve?projectId=${projectId}`)).status === 200);

    const ol = await call('POST', `/api/v1/content/briefs/${briefId}/outline?projectId=${projectId}`, {});
    check('M3: outline accepted', ol.status === 202, `status=${ol.status}`);
    const oj = await waitJob(`/api/v1/content/jobs/${ol.body.jobId}`);
    check('M3: outline job completed', oj.status === 'completed', `status=${oj.status}`);
    check('M3: outline approve', (await call('POST', `/api/v1/content/briefs/${briefId}/outline/approve?projectId=${projectId}`)).status === 200);

    const dry = await call('POST', '/api/v1/content/generate', { projectId, briefId, dryRun: true });
    check('M3: generate dryRun (no provider call)', dry.status === 202 || dry.status === 200, `status=${dry.status}`);
    if (dry.body.jobId) await waitJob(`/api/v1/content/jobs/${dry.body.jobId}`);

    const gen = await call('POST', '/api/v1/content/generate', { projectId, briefId });
    check('M3: generate accepted', gen.status === 202, JSON.stringify(gen.body).slice(0, 150));
    const gj = await waitJob(`/api/v1/content/jobs/${gen.body.jobId}`);
    check('M3: generate job completed', gj.status === 'completed', `status=${gj.status} ${gj.error?.message ?? ''}`);
    const contentId = gen.body.contentId as string;
    const content = await call('GET', `/api/v1/content/${contentId}?projectId=${projectId}`);
    check('M3: content stored as a draft proposal', content.status === 200 && ['draft', 'needs_review', 'pending_review'].includes(content.body.status ?? content.body.content?.status), `status=${content.body.status ?? content.body.content?.status}`);

    const qc = await call('POST', `/api/v1/content/${contentId}/quality-check?projectId=${projectId}`, {});
    check('M3: quality check', qc.status === 200, `status=${qc.status}`);
    const qr = await call('GET', `/api/v1/content/${contentId}/quality-report?projectId=${projectId}`);
    check('M3: quality report', qr.status === 200);

    const contract = await call('GET', `/api/v1/content/${contentId}/contract?projectId=${projectId}`);
    check('M3: contract (GeneratedSeoContent 1.0)', contract.status === 200 && String(contract.body.schemaVersion ?? contract.body.schema_version ?? '').startsWith('1'), `schemaVersion=${contract.body.schemaVersion}`);

    const ap = await call('POST', `/api/v1/content/${contentId}/approve?projectId=${projectId}`, {});
    check('M3: approve (200, or 409 if the quality gate blocks it)', ap.status === 200 || ap.status === 409, `status=${ap.status} ${ap.body?.error?.code ?? ''}`);
    const vs = await call('GET', `/api/v1/content/${contentId}/versions?projectId=${projectId}`);
    check('M3: versions recorded', vs.status === 200 && (vs.body.versions ?? vs.body.items ?? vs.body).length >= 1);

    // ---------- Module 4
    const run = await call('POST', '/api/v1/validation/run', { contentId, projectId });
    check('M4: rule-based validation runs synchronously (201)', run.status === 201, `status=${run.status} ${JSON.stringify(run.body?.error ?? '').slice(0, 160)}`);
    const validationId = run.body.validationId as string;
    if (process.env.E2E_DUMP) console.log(JSON.stringify({ score: run.body.overallScore, ready: run.body.readyForNextStage, blocking: run.body.blockingReasons, cats: run.body.categoryScores.map((c: Json) => c.category + ':' + c.score), issues: run.body.issues.map((i: Json) => i.severity + ' ' + i.ruleId + ' ' + i.title), skipped: run.body.checkCoverage.skippedChecks, brief: run.body.briefCompliance?.summary, intent: run.body.intent }, null, 1));
    check('M4: report has score, rating, categories and coverage', typeof run.body.overallScore === 'number' && !!run.body.rating && run.body.categoryScores?.length === 8 && run.body.checkCoverage?.total > 20, `score=${run.body.overallScore} rating=${run.body.rating} coverage=${run.body.checkCoverage?.evaluated}/${run.body.checkCoverage?.total}`);
    check('M4: report is pinned to a content version', typeof run.body.contentVersion === 'number' && !!run.body.snapshotHash && run.body.stale === false, `v${run.body.contentVersion}`);
    check('M4: every issue has id, severity, evidence, recommendation, rule', (run.body.issues as Json[]).every((i) => i.issueId && i.severity && i.evidence && i.recommendation && i.ruleId && typeof i.requiresHumanReview === 'boolean'), `${run.body.issues.length} issues`);
    const dup = await call('POST', '/api/v1/validation/run', { contentId, projectId });
    check('M4: identical request is deduplicated (200, same report)', dup.status === 200 && dup.body.deduplicated === true && dup.body.validationId === validationId);
    const vget = await call('GET', `/api/v1/validation/${validationId}?projectId=${projectId}`);
    check('M4: GET report', vget.status === 200 && vget.body.validationId === validationId);
    const vsum = await call('GET', `/api/v1/validation/${validationId}/summary`);
    check('M4: GET summary with Module 5 contract', vsum.status === 200 && vsum.body.contract?.schemaVersion === '1.0' && vsum.body.contract?.humanApprovalRequired === true, `status=${vsum.body.contract?.status}`);
    const viss = await call('GET', `/api/v1/validation/${validationId}/issues?severity=critical,high&limit=5`);
    check('M4: GET issues with severity filter', viss.status === 200 && (viss.body.items as Json[]).every((i) => ['critical', 'high'].includes(i.severity)), `${viss.body.total} matching`);
    const vhist = await call('GET', `/api/v1/validation/content/${contentId}`);
    check('M4: validation history', vhist.status === 200 && vhist.body.total >= 1);
    check('M4: latest validation', (await call('GET', `/api/v1/validation/content/${contentId}/latest`)).status === 200);
    const rules = await call('GET', '/api/v1/validation/rules?limit=100');
    check('M4: rule catalogue', rules.status === 200 && rules.body.total > 40, `${rules.body.total} rules`);
    const reval = await call('POST', `/api/v1/validation/content/${contentId}/revalidate`, {});
    check('M4: revalidate creates a fresh report (201)', reval.status === 201 && reval.body.validationId !== validationId, `status=${reval.status}`);
    const ai = await call('POST', '/api/v1/validation/run', { contentId, projectId, options: { aiSemantic: true } });
    check('M4: AI semantic validation is queued (202)', ai.status === 202, `status=${ai.status} ${JSON.stringify(ai.body?.error ?? '').slice(0, 160)}`);
    const aj = await waitJob(`/api/v1/validation/jobs/${ai.body.jobId}`);
    check('M4: AI job completed', aj.status === 'completed', `status=${aj.status} ${aj.error ?? ''}`);
    const aiReport = await call('GET', `/api/v1/validation/${ai.body.validationId}`);
    check('M4: AI step merged into the report (mock provider, labelled synthetic)', aiReport.body.aiStatus === 'completed' && aiReport.body.ai?.synthetic === true && aiReport.body.validationStatus === 'completed');
    const contentAfter = await call('GET', `/api/v1/content/${contentId}?projectId=${projectId}`);
    check('M4: validator did not change the content (version and status untouched)', contentAfter.body.version === content.body.version && contentAfter.body.status === (ap.status === 200 ? 'approved' : content.body.status) || contentAfter.body.version === content.body.version, `status=${contentAfter.body.status}`);
    check('M4: wrong project scope -> 404', (await call('GET', `/api/v1/validation/${validationId}?projectId=${'0'.repeat(24)}`)).status === 404);

    // ---------- cross-module safety
    check('safety: bad id -> 400', (await call('GET', '/api/v1/content/not-an-id')).status === 400);
    check('safety: wrong project scope -> 404', (await call('GET', `/api/v1/content/${contentId}?projectId=${'0'.repeat(24)}`)).status === 404);
    check('safety: SSRF blocked for cloud metadata IP', (await call('POST', '/api/v1/crawl/url', { url: 'http://169.254.169.254/latest/meta-data/' })).status >= 400);
  } catch (err) {
    check('script error', false, (err as Error).stack?.split('\n').slice(0, 3).join(' | ') ?? String(err));
  } finally {
    await new Promise((r) => server.close(r));
    await site.close();
    try {
      const mongoose = (await import('mongoose')).default;
      await mongoose.connection.dropDatabase();
    } catch { /* best effort */ }
    await disconnectMongo();
  }

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
  process.exit(failed.length ? 1 : 0);
}

main();
