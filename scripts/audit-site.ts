/**
 * Audits a sample of one site (pages chosen from its sitemap) or a list of URLs, and prints the combined summary.
 *
 *   npx tsx scripts/audit-site.ts <url> [--pages 5] [--out dir]
 *   npx tsx scripts/audit-site.ts --urls "https://a.com/,https://a.com/x" [--out dir]
 *
 * Uses a throwaway database (AUDIT_SCRIPT_DB, default rankpilot_audit_script) and the live network. No AI provider is called.
 */
import fs from 'node:fs';
import path from 'node:path';
import mongoose from 'mongoose';
import { config } from '../src/config';
import { services } from '../src/modules/scraper/services/container';
import { auditQueue } from '../src/modules/seo-auditor/services/auditService';
import { getSiteAudit, siteIdle, startSiteAudit } from '../src/modules/seo-auditor/services/siteAuditService';

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};

async function main() {
  const urls = arg('urls')?.split(',').map((u) => u.trim()).filter(Boolean);
  const url = process.argv.slice(2).find((a) => !a.startsWith('--') && a !== arg('pages') && a !== arg('out') && a !== arg('urls'));
  if (!url && !urls?.length) {
    console.error('Usage: tsx scripts/audit-site.ts <url> [--pages 5] [--out dir]   |   --urls "u1,u2"');
    process.exit(2);
  }
  const uri = config.mongoUri.replace(/\/[^/?]*(\?|$)/, `/${process.env.AUDIT_SCRIPT_DB ?? 'rankpilot_audit_script'}$1`);
  await mongoose.connect(uri);
  const t = Date.now();
  const doc = await startSiteAudit(urls?.length ? { urls } : { url, pages: arg('pages') ? Number(arg('pages')) : undefined });
  await siteIdle();
  await auditQueue.idle();
  const s = await getSiteAudit(String(doc._id));
  console.log(`status ${s.status} in ${((Date.now() - t) / 1000).toFixed(0)}s · ${s.selection?.note}`);
  for (const r of s.summary?.rows ?? []) console.log(`  ${String(r.seoScore ?? 'n/a').padEnd(5)} AIO ${String(r.aioScore ?? 'n/a').padEnd(5)} fail ${r.failed} warn ${r.warnings}  ${r.url}${r.note ? '  [' + r.note.slice(0, 80) + ']' : ''}`);
  const sum = s.summary;
  if (sum) {
    console.log(`average SEO ${sum.averageSeoScore} · AIO ${sum.averageAioScore} · lowest ${sum.lowest?.seoScore} (${sum.lowest?.url}) · spread ${sum.spread}`);
    for (const i of sum.repeatedIssues.slice(0, 8)) console.log(`  repeated: ${i.ruleId} ${i.status} on ${i.pages}/${i.of} pages: ${i.ruleName}`);
    for (const c of sum.crossPage) console.log(`  cross-page: ${c.id} (${c.urls.length} pages): ${c.value.slice(0, 70)}`);
  }
  const out = arg('out');
  if (out) {
    fs.mkdirSync(path.resolve(out), { recursive: true });
    fs.writeFileSync(path.resolve(out, `site-${String(doc._id)}.json`), JSON.stringify(s, null, 2));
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
