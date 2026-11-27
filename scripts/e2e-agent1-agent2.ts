/**
 * End to end: Agent 1 audits a site sample (real network), then Agent 2 makes a site plan and one page plan from the stored audits.
 *   MONGODB_URI=mongodb://127.0.0.1:27557/x npx tsx scripts/e2e-agent1-agent2.ts <url> --pages 10 --out dir
 * No AI or research provider is used.
 */
import fs from 'node:fs';
import path from 'node:path';
import mongoose from 'mongoose';
import { services } from '../src/modules/scraper/services/container';
import { auditQueue } from '../src/modules/seo-auditor/services/auditService';
import { getSiteAudit, siteIdle, startSiteAudit } from '../src/modules/seo-auditor/services/siteAuditService';
import { createPlanBody } from '../src/modules/seo-improvement-strategist/types';
import { createPlan, getPlanMarkdown } from '../src/modules/seo-improvement-strategist/services/planService';

const arg = (n: string) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

async function main() {
  const url = process.argv[2]!;
  const out = path.resolve(arg('out') ?? 'tmp/e2e-homz-10');
  fs.mkdirSync(out, { recursive: true });
  await mongoose.connect(process.env.MONGODB_URI!);
  const t = Date.now();
  const site = await startSiteAudit({ url, pages: Number(arg('pages') ?? 10) });
  await siteIdle();
  await auditQueue.idle();
  const s = await getSiteAudit(String(site._id));
  console.log(`AGENT 1: status ${s.status} in ${((Date.now() - t) / 1000).toFixed(0)}s; ${s.selection?.note}`);
  for (const r of s.summary?.rows ?? []) console.log(`  ${String(r.seoScore ?? 'n/a').padEnd(5)} AIO ${String(r.aioScore ?? 'n/a').padEnd(5)} fail ${r.failed} warn ${r.warnings}  ${r.url}${r.note ? ' [' + String(r.note).slice(0, 70) + ']' : ''}`);
  fs.writeFileSync(path.join(out, 'site-audit.json'), JSON.stringify(s, null, 2));
  if (s.status !== 'completed' && s.status !== 'partial') console.log('site audit not completed, Agent 2 may refuse');

  const t2 = Date.now();
  const { doc, reused } = await createPlan(createPlanBody.parse({ siteAuditId: String(site._id) }));
  const rep = doc.report as unknown as { overview: { recommendationCount: number; byPriority: Record<string, number> }; recommendations: Array<{ id: string; priority: string; category: string; scope: string; title: string; pageUrl: string; origin: string }>; roadmap: Array<{ group: string; recommendationIds: string[] }> };
  console.log(`AGENT 2: site plan ${String(doc._id)} reused=${reused} in ${Date.now() - t2}ms; ${rep.recommendations.length} recommendations`);
  console.log('  by priority', JSON.stringify(rep.overview));
  for (const r of rep.recommendations) console.log(`  ${r.id} [${r.priority}/${r.category}/${r.scope}] ${r.title.slice(0, 110)}`);
  fs.writeFileSync(path.join(out, 'site-plan.json'), JSON.stringify(doc.report, null, 2));
  fs.writeFileSync(path.join(out, 'site-plan.md'), await getPlanMarkdown(String(doc._id)));

  // a page plan from the lowest scoring audited page
  const pageAuditId = (s.pages ?? []).map((p: { auditId?: unknown; seoScore?: number | null }) => p).filter((p) => p.auditId).sort((a, b) => (a.seoScore ?? 101) - (b.seoScore ?? 101))[0]?.auditId;
  if (pageAuditId) {
    const p = await createPlan(createPlanBody.parse({ auditId: String(pageAuditId) }));
    const pr = p.doc.report as unknown as { recommendations: unknown[] };
    console.log(`AGENT 2: page plan for the lowest scoring page: ${pr.recommendations.length} recommendations`);
    fs.writeFileSync(path.join(out, 'page-plan.md'), await getPlanMarkdown(String(p.doc._id)));
  }
}

main()
  .catch((e) => {
    console.error(e);
    process.exitCode = 1;
  })
  .finally(async () => {
    await services.scrape.close().catch(() => undefined);
    await mongoose.disconnect().catch(() => undefined);
    process.exit(process.exitCode ?? 0);
  });
