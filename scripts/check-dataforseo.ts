/**
 * One live Google results lookup through the real DataForSEO adapter, to confirm the credentials work and that the
 * response still parses (the adapter was written from DataForSEO's documentation). Costs one SERP request (about
 * $0.002 at DataForSEO's list price); nothing is cached or stored.
 *
 *   npm run check:dataforseo -- "2 bhk flats in baner pune"
 *   npm run check:dataforseo -- "best running shoes" --country US --language en
 *   npm run check:dataforseo -- "flats in baner" --location "Pune,Maharashtra,India"
 *
 * Exits non-zero when credentials are missing, the request fails, or no organic results could be parsed.
 */
import { config } from '../src/config';
import { DataForSeoSerpProvider } from '../src/modules/seo-research/providers/dataForSeoProvider';

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

async function main() {
  const flags = new Set(['--country', '--language', '--location']);
  const positional = process.argv.slice(2).filter((a, i, all) => !a.startsWith('--') && !flags.has(all[i - 1] ?? ''));
  const keyword = positional.join(' ').trim() || 'flats for sale in baner pune';
  const d = config.research.dataforseo;
  if (!d.username || !d.password) {
    console.error('DATAFORSEO_USERNAME and DATAFORSEO_PASSWORD are not set (in .env or the environment). Nothing was sent.');
    process.exit(2);
  }
  const market = config.competitors.market;
  const target = {
    country: (arg('country') ?? market.country).toUpperCase(),
    language: arg('language') ?? market.language,
    ...((arg('location') ?? market.location) ? { location: arg('location') ?? market.location ?? undefined } : {}),
  };
  console.log(`Looking up "${keyword}" on Google (${target.location ?? target.country}, ${target.language}) via ${d.baseUrl} ...`);
  const started = Date.now();
  const res = await new DataForSeoSerpProvider().getSearchResults({ keyword, target, depth: config.competitors.serpDepth });
  console.log(`Answered in ${((Date.now() - started) / 1000).toFixed(1)}s. Cost reported by DataForSEO: ${res.costUsd === null || res.costUsd === undefined ? 'not reported' : `$${res.costUsd}`}`);
  if (res.checkUrl) console.log(`Check on Google: ${res.checkUrl}`);
  console.log(`\nOrganic results (${res.results.length}):`);
  for (const r of res.results.slice(0, 10)) console.log(`  #${r.position}  ${r.domain}  ${r.title}\n        ${r.url}`);
  if (res.featuredSnippet) console.log(`\nFeatured snippet: ${res.featuredSnippet.title} (${res.featuredSnippet.url})`);
  console.log(`\nPeople also ask (${res.relatedQuestions.length}):`);
  for (const q of res.relatedQuestions) console.log(`  - ${q}`);
  console.log(`\nRelated searches (${res.relatedSearches.length}): ${res.relatedSearches.join(' | ') || '(none)'}`);
  console.log(`Result types on the page: ${res.serpFeatures.join(', ') || '(none)'}`);
  if (res.results.length === 0) {
    console.error('\nNo organic results were parsed. Either Google showed none for this query or the response shape changed; check the adapter.');
    process.exit(1);
  }
}

main().catch((err: unknown) => {
  console.error(`DataForSEO check failed: ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
