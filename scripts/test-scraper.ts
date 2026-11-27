/**
 * Scrape one URL without MongoDB/Redis and print the normalized extraction.
 *   npx tsx scripts/test-scraper.ts https://example.com [--out result.json] [--full]
 */
import fs from 'node:fs';
import { ScrapeService } from '../src/modules/scraper/services/scrapeService';

async function main() {
  const args = process.argv.slice(2);
  const url = args.find((a) => /^https?:\/\//.test(a));
  const outIdx = args.indexOf('--out');
  const out = outIdx >= 0 ? args[outIdx + 1] : undefined;
  if (!url) {
    console.error('Usage: tsx scripts/test-scraper.ts <url> [--out file.json] [--full]');
    process.exit(1);
  }

  const started = Date.now();
  const r = await new ScrapeService().scrape(url);
  const p = r.page;

  console.log(`URL:        ${p.requestedUrl}`);
  console.log(`Final URL:  ${p.finalUrl}  (HTTP ${p.statusCode}, ${p.technical.redirectChain.length} redirect(s))`);
  console.log(`Provider:   ${r.provider}   quality: ${r.status}${r.qualityReasons.length ? ` (${r.qualityReasons.join(', ')})` : ''}`);
  console.log(`Trail:      ${r.providerTrail.map((t) => `${t.provider}:${t.attempted ? (t.success ? 'ok' : 'fail') : 'skipped'}`).join('  ')}`);
  console.log(`Title:      ${p.seo.title ?? '(missing)'}`);
  console.log(`Description:${p.seo.metaDescription ?? ' (missing)'}`);
  console.log(`Canonical:  ${p.seo.canonical ?? '(none)'}   lang: ${p.seo.lang ?? '(none)'}`);
  console.log(`Headings:   ${JSON.stringify(p.headings.counts)}`);
  console.log(`Content:    ${p.content.article.wordCount} words via ${p.content.article.method} (page body: ${p.content.page.wordCount} words)`);
  console.log(`Images:     ${p.images.length} (${p.images.filter((i) => !i.hasAltAttribute).length} missing alt)`);
  console.log(`Links:      ${p.links.internalCount} internal / ${p.links.externalCount} external / ${p.links.brokenCandidateCount} broken candidates`);
  console.log(`Structured: JSON-LD ${p.structuredData.jsonLd.length} [${p.structuredData.schemaTypes.join(', ')}], OG ${Object.keys(p.structuredData.openGraph).length} tags`);
  console.log(`Coverage:   ${JSON.stringify(p.coverage)}`);
  console.log(`Time:       ${Date.now() - started}ms   est. credits: ${r.estimatedCredits}`);

  if (out) {
    fs.writeFileSync(out, JSON.stringify({ provider: r.provider, status: r.status, providerTrail: r.providerTrail, page: p }, null, 2));
    console.log(`Wrote ${out}`);
  }
}

main().then(() => process.exit(0)).catch((err) => {
  console.error('Scrape failed:', err.message);
  process.exit(1);
});
