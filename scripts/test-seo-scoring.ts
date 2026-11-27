/**
 * Score a URL or a local HTML fixture and print the audit report (no database).
 *   npx tsx scripts/test-seo-scoring.ts https://example.com [--out audit.json]
 *   npx tsx scripts/test-seo-scoring.ts --fixture standard.html
 */
import fs from 'node:fs';
import path from 'node:path';
import { extractPage } from '../src/modules/scraper/extractors';
import { scorePage } from '../src/modules/scraper/scorers/engine';
import { ScrapeService } from '../src/modules/scraper/services/scrapeService';
import type { ExtractedPage } from '../src/modules/scraper/types';

type Loaded = { page: ExtractedPage; extraction?: { status: 'good' | 'thin' | 'failed'; reasons: string[]; provider: string } };

async function load(args: string[]): Promise<Loaded> {
  const fi = args.indexOf('--fixture');
  if (fi >= 0) {
    const file = args[fi + 1];
    const html = fs.readFileSync(path.resolve(__dirname, '../tests/fixtures', file), 'utf8');
    const url = `https://example.com/${file.replace(/\.html$/, '')}`;
    return { page: extractPage({ html, requestedUrl: url, finalUrl: url, statusCode: 200, contentType: 'text/html', xRobotsTag: null, redirectChain: [] }) };
  }
  const url = args.find((a) => /^https?:\/\//.test(a));
  if (!url) {
    console.error('Usage: tsx scripts/test-seo-scoring.ts <url> | --fixture <name.html> [--out audit.json]');
    process.exit(1);
  }
  const r = await new ScrapeService().scrape(url);
  return { page: r.page, extraction: { status: r.status, reasons: r.qualityReasons, provider: r.provider } };
}

async function main() {
  const args = process.argv.slice(2);
  const { page, extraction } = await load(args);
  const audit = scorePage(page, extraction ? { extraction } : {});

  console.log(`\n${page.finalUrl}\nOn-page score: ${audit.totalScore}/100  (${audit.scoreType} - not a Google ranking score)\n`);
  for (const c of audit.categories) {
    console.log(`${c.label.padEnd(30)} ${c.applicable ? `${c.score}/${c.maxPoints}` : `n/a (max ${c.maxPoints})`}`);
  }
  if (extraction) {
    console.log(`\nProvider: ${extraction.provider}   Extraction: ${extraction.status}${extraction.reasons.length ? ` (${extraction.reasons.join(', ')})` : ''}`);
  }
  if (!audit.reliability.reliable) {
    console.log('\n*** SCORE NOT RELIABLE - the page could not be read properly ***');
    for (const r of audit.reliability.reasons) console.log(`    ${r}`);
  }
  console.log('\nIssues (most severe first):');
  for (const c of audit.checks.filter((x) => ['fail', 'warn', 'review'].includes(x.status)).sort((a, b) => ['critical', 'high', 'medium', 'low', 'info'].indexOf(a.severity) - ['critical', 'high', 'medium', 'low', 'info'].indexOf(b.severity))) {
    console.log(`  [${c.severity.toUpperCase()}] ${c.title} (${c.status}, ${c.pointsAwarded}/${c.pointsPossible})\n      evidence: ${c.evidence}\n      action:   ${c.recommendation ?? '-'}`);
  }
  const ne = audit.checks.filter((c) => c.status === 'not_evaluated');
  console.log(`\nNot evaluated (${ne.length}): ${ne.map((c) => c.id).join(', ')}`);

  const oi = args.indexOf('--out');
  if (oi >= 0) {
    fs.writeFileSync(args[oi + 1], JSON.stringify(audit, null, 2));
    console.log(`Wrote ${args[oi + 1]}`);
  }
}

main().then(() => process.exit(0)).catch((err) => {
  console.error('Failed:', err.message);
  process.exit(1);
});
