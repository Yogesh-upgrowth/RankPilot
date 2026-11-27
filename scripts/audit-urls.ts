/**
 * Runs Agent 1 audits from the command line against real URLs and writes the full reports to disk.
 *
 *   npx tsx scripts/audit-urls.ts <url> [<url> ...] [--keyword "x"] [--type blog_article] [--audience "y"] [--no-links] [--psi] [--out dir]
 *   npx tsx scripts/audit-urls.ts --file docs/seo/test-urls.json --out tmp/audits
 *
 * Uses a throwaway database (AUDIT_SCRIPT_DB, default rankpilot_audit_script) and the live network. No AI provider is
 * called unless --ai is passed (then the configured provider is used; the mock provider needs no key).
 */
import fs from 'node:fs';
import path from 'node:path';
import mongoose from 'mongoose';
import { config } from '../src/config';
import { services } from '../src/modules/scraper/services/container';
import { runAuditToCompletion, type AuditRequest } from '../src/modules/seo-auditor/services/auditService';
import type { SeoAuditReport } from '../src/modules/seo-auditor/types';

interface Item extends AuditRequest {
  label?: string;
}

function parse(argv: string[]) {
  const urls: Item[] = [];
  const flags: Record<string, string | boolean> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]!;
    if (a.startsWith('--')) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (['no-links', 'psi', 'ai'].includes(k)) flags[k] = true;
      else {
        flags[k] = next ?? '';
        i++;
      }
    } else urls.push({ url: a });
  }
  return { urls, flags };
}

async function main() {
  const { urls, flags } = parse(process.argv.slice(2));
  let items: Item[] = urls;
  if (flags.file) items = JSON.parse(fs.readFileSync(String(flags.file), 'utf8')) as Item[];
  if (!items.length) {
    console.error('Usage: tsx scripts/audit-urls.ts <url...> | --file urls.json  [--out dir]');
    process.exit(2);
  }
  const out = path.resolve(String(flags.out ?? 'tmp/audits'));
  fs.mkdirSync(out, { recursive: true });

  const uri = (process.env.MONGODB_URI ?? config.mongoUri).replace(/\/[^/?]*(\?|$)/, `/${process.env.AUDIT_SCRIPT_DB ?? 'rankpilot_audit_script'}$1`);
  await mongoose.connect(uri);
  const rows: string[] = [];
  for (const [i, it] of items.entries()) {
    const req: AuditRequest = {
      ...it,
      targetKeyword: it.targetKeyword ?? (flags.keyword ? String(flags.keyword) : undefined),
      targetAudience: it.targetAudience ?? (flags.audience ? String(flags.audience) : undefined),
      contentType: it.contentType ?? (flags.type ? (String(flags.type) as AuditRequest['contentType']) : undefined),
      options: { ...(it.options ?? {}), ...(flags['no-links'] ? { linkCheck: false } : {}), ...(flags.psi ? { pageSpeed: true } : {}), ...(flags.ai ? { aiAssist: true } : {}) },
    };
    const t = Date.now();
    let doc;
    try {
      doc = await runAuditToCompletion(req);
    } catch (err) {
      // URL rejected before an audit exists (invalid or unsafe): report it and carry on
      rows.push(`${String(i + 1).padStart(2, '0')}-${req.url.slice(0, 36).padEnd(36)} REJECTED: ${(err as Error).message}`);
      console.log(rows[rows.length - 1]);
      continue;
    }
    const secs = ((Date.now() - t) / 1000).toFixed(1);
    const slug = `${String(i + 1).padStart(2, '0')}-${new URL(req.url.includes('://') ? req.url : `https://${req.url}`).hostname.replace(/[^a-z0-9]+/gi, '-')}`;
    if (doc.status === 'completed') {
      const report = doc.report as SeoAuditReport;
      fs.writeFileSync(path.join(out, `${slug}.json`), JSON.stringify(report, null, 2));
      const c = report.coverage;
      rows.push(`${slug.padEnd(40)} HTTP ${String(report.overview.httpStatus).padEnd(4)} SEO ${String(report.overview.overallSeoScore ?? 'n/a').padEnd(5)} AIO ${String(report.overview.aioReadinessScore ?? 'n/a').padEnd(5)} pass ${c.passed} warn ${c.warning} fail ${c.failed} nv ${c.notVerifiable} n/a ${c.notApplicable} cov ${c.coveragePct}%  (${secs}s)`);
    } else {
      fs.writeFileSync(path.join(out, `${slug}.json`), JSON.stringify({ status: doc.status, error: doc.error, stages: doc.stages }, null, 2));
      rows.push(`${slug.padEnd(40)} AUDIT ${doc.status.toUpperCase()}: ${doc.error?.code} ${doc.error?.message}`);
    }
    console.log(rows[rows.length - 1]);
  }
  fs.writeFileSync(path.join(out, 'summary.txt'), rows.join('\n') + '\n');
}

// Always release the headless browser and the database, then exit: an open browser keeps the process (and Chrome) alive forever.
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
