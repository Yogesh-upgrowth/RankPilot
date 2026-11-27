/**
 * Builds docs/seo/coverage-map.json and coverage-map.md: every Google Search Central documentation page (docs/seo/google-doc-index.json)
 * and what the auditor does with it. A page is "covered" when at least one rule cites it as its source (derived from the rule files, not typed),
 * otherwise it is classified by the lists below.
 *
 *   npm run script:coverage-map
 */
import fs from 'node:fs';
import path from 'node:path';

const dir = path.resolve(__dirname, '../docs/seo');
interface Src { id: string; url: string }
const index: { path: string; title: string }[] = JSON.parse(fs.readFileSync(path.join(dir, 'google-doc-index.json'), 'utf8'));
const sources: Src[] = JSON.parse(fs.readFileSync(path.join(dir, 'sources.json'), 'utf8')).sources;
const kb: { version: string; ruleFiles: string[] } = JSON.parse(fs.readFileSync(path.join(dir, 'knowledge-base.json'), 'utf8'));
const sd: { features: { url: string }[] } = JSON.parse(fs.readFileSync(path.join(dir, 'structured-data-types.json'), 'utf8'));

const pathOf = (url: string): string => url.replace('https://developers.google.com', '');
const sourceByPath = new Map(sources.map((s) => [pathOf(s.url), s]));
const rulesBySource = new Map<string, string[]>();
for (const f of kb.ruleFiles) {
  for (const r of JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).rules as { id: string; sourceId: string }[]) {
    if (!rulesBySource.has(r.sourceId)) rulesBySource.set(r.sourceId, []);
    rulesBySource.get(r.sourceId)!.push(r.id);
  }
}
const sdFeaturePaths = new Set(sd.features.map((f) => pathOf(f.url)));

/** Pages that no single-page audit can judge, and why. First match wins. */
const EXPLICIT: Record<string, { rules: string[]; note: string }> = {
  '/search/docs/crawling-indexing/block-indexing': { rules: ['TECH-003', 'TECH-004'], note: 'noindex and robots.txt checks (the rules cite the robots meta tag page; this page explains the same mechanisms).' },
  '/search/docs/essentials/technical': { rules: ['TECH-001', 'TECH-003', 'TECH-004'], note: 'The three technical requirements: Googlebot is not blocked, the page works (HTTP 200), and it has indexable content. Checked by TECH-001, TECH-004 and TECH-003 / CQ-001.' },
  '/search/docs/fundamentals/using-gen-ai-content': { rules: [], note: 'Guidance on AI-generated content: judged on value, not origin. Needs a human or AI review (CQ-007..CQ-009 and CQ-012); not detectable from the page.' },
  '/search/docs/appearance': { rules: [], note: 'Overview page.' },
  '/search/docs/crawling-indexing': { rules: [], note: 'Overview page.' },
};
const SITE_LEVEL: [string, string][] = [
  ['/crawling-indexing/sitemaps/', 'Sitemap authoring and extensions: the auditor only checks that a sitemap is discoverable and readable (TECH-014); the contents of image, video and news sitemaps are not audited.'],
  ['/crawling-indexing/site-move', 'A site-move procedure. It concerns a whole-site migration, not a property of one page.'],
  ['/crawling-indexing/amp', 'AMP: linking and canonical checks are covered by TECH-028 from the pages that cite them; the AMP HTML itself is not validated (no AMP validator is run), and removal or enhancement guidance is procedural.'],
  ['/crawling-indexing/robots/intro', 'robots.txt authoring. The auditor reads robots.txt to see whether this URL is crawlable (TECH-004) but does not lint the file.'],
  ['/crawling-indexing/pause-online-business', 'Operational guidance for a business pause; not a page property.'],
  ['/crawling-indexing/remove-information', 'Removal procedure in Search Console; not a page property.'],
  ['/crawling-indexing/keep-redacted-information-out', 'Operational guidance; not a page property.'],
  ['/crawling-indexing/ask-google-to-recrawl', 'Search Console action; not a page property.'],
  ['/crawling-indexing/website-testing', 'Guidance for A/B testing; needs knowledge of how the site is tested.'],
  ['/crawling-indexing/googlebot', 'Description of Googlebot; informs how the auditor fetches, not a check.'],
  ['/crawling-indexing/troubleshoot-crawling-errors', 'Search Console troubleshooting; needs Google-side data.'],
  ['/crawling-indexing/control-what-you-share', 'Overview of controls; the individual controls are covered by TECH-003 / AIO-001.'],
  ['/crawling-indexing/canonicalization', 'Canonicalization overview; the per-page checks are TECH-007 / TECH-008 / TECH-025.'],
  ['/crawling-indexing/consolidate-duplicate-urls', 'Duplicate consolidation across URLs needs a crawl of the site (the site-sample audit reports duplicate titles, descriptions, H1 and canonicals across the sampled pages).'],
  ['/crawling-indexing/indexable-file-types', 'File-type list; the auditor reports non-HTML resources as not applicable.'],
  ['/crawling-indexing/prevent-images-on-your-page', 'Image blocking guidance; robots.txt access to the images on a page is checked by TECH-027, the rest is procedural (Search Console removals).'],
  ['/crawling-indexing/javascript/dynamic-rendering', 'A workaround Google no longer recommends; not audited.'],
  ['/crawling-indexing/javascript/fix-search-javascript', 'JavaScript troubleshooting; the auditor reports JavaScript dependence (TECH-010) and JS-changed meta tags (TECH-020).'],
  ['/fundamentals/get-', 'Introductory page; no checkable requirement.'],
  ['/fundamentals/how-search-works', 'Explanatory page; no checkable requirement.'],
  ['/fundamentals/do-i-need-seo', 'Explanatory page; no checkable requirement.'],
  ['/fundamentals/third-party-seo', 'Advice on hiring an SEO; not a page property.'],
  ['/monitor-debug/', 'Search Console, analytics, debugging and security tooling. These need Google-side data or accounts the auditor does not have.'],
  ['/appearance/core-updates', 'Describes ranking updates; no checkable requirement.'],
  ['/appearance/spam-updates', 'Describes spam updates; no checkable requirement.'],
  ['/appearance/ranking-systems-guide', 'Describes ranking systems; no checkable requirement.'],
  ['/appearance/reviews-system', 'Describes a ranking system for reviews; the quality judgement needs a human or AI review.'],
  ['/appearance/page-experience', 'Overview; Core Web Vitals themselves need field data (see PageSpeed option, TECH-012).'],
  ['/appearance/core-web-vitals', 'Needs field/lab measurement; available only through the optional PageSpeed Insights lookup, otherwise reported as not verifiable.'],
  ['/appearance/avoid-intrusive-interstitials', 'Needs a visual judgement of pop-ups; not reliably verifiable from HTML.'],
  ['/appearance/enable-web-stories', 'Web Stories: required metadata and canonical are checked by TECH-029.'],
  ['/appearance/web-stories', 'Web Stories: required metadata and canonical are checked by TECH-029; creation guidance is editorial.'],
  ['/appearance/google-discover', 'Discover eligibility guidance; mostly editorial, no objective check.'],
  ['/appearance/google-images', 'Image SEO: image alt text is checked (ONP-009); other image guidance (file formats, image sitemaps, Googlebot-Image access) is not audited.'],
  ['/appearance/video', 'Video SEO (indexing of videos): video markup and sitemaps are not audited.'],
  ['/appearance/structured-data/video', 'Video structured data is read as a feature page but video indexing checks are not audited.'],
  ['/appearance/aggregator', 'Programme for aggregators; applies only to specific partner sites.'],
  ['/appearance/supplier-unit', 'Programme for suppliers; applies only to specific partner sites.'],
  ['/appearance/job-sites', 'Programme for job sites; applies only to specific partner sites.'],
  ['/appearance/package-tracking', 'Programme for package tracking; applies only to specific partner sites.'],
  ['/appearance/places-sites', 'Programme for places data; applies only to specific partner sites.'],
  ['/appearance/top-places-list', 'Programme for places data; applies only to specific partner sites.'],
  ['/appearance/ugc-fresh-data-program', 'Programme for specific partner sites.'],
  ['/appearance/ecosystem-carousel', 'Programme for specific partner sites.'],
  ['/appearance/south-africa-features', 'Region-specific feature.'],
  ['/appearance/ad-network-and-translation', 'Describes Google features for ad networks and translation; no checkable requirement.'],
  ['/appearance/translated-results', 'Describes a Google feature; no checkable requirement.'],
  ['/appearance/flexible-sampling', 'Paywall policy; paywall markup is read through the structured-data tables when present.'],
  ['/appearance/preferred-sources', 'Search Console / Google setting; not a page property.'],
  ['/appearance/search-profiles', 'Google account feature; not a page property.'],
  ['/appearance/establish-business-details', 'Google Business Profile guidance; not a page property.'],
  ['/appearance/enriched-search-results', 'Overview of rich results; each feature is read through the structured-data tables.'],
  ['/appearance/visual-elements-gallery', 'Gallery of search features; each is read through the structured-data tables.'],
  ['/appearance/featured-snippets', 'Cannot be controlled directly; snippet controls are checked (AIO-001).'],
  ['/appearance/sitelinks', 'Automatic; Google gives no controls beyond good site structure.'],
  ['/appearance/title-link', 'Title links; the title rules are ONP-001..004.'],
  ['/appearance/snippet', 'Snippets; meta description rules are ONP-005..006 and snippet controls AIO-001.'],
  ['/appearance/ai-features', 'AI features; AIO-001..004 cover the controls and the page properties Google names.'],
  ['/specialty/explicit/', 'Guidance on adult content (SafeSearch); not audited.'],
  ['/specialty/international/locale-adaptive-pages', 'Locale-adaptive pages need requests with different Accept-Language headers; not audited.'],
  ['/specialty/international/managing-multi-regional-sites', 'Strategy page; the concrete markup rules are TECH-023 / TECH-024.'],
  ['/specialty/international', 'Overview; the concrete markup rules are TECH-023 / TECH-024.'],
  ['/specialty/ecommerce/designing-a-url-structure', 'Site-wide URL design; the per-page rule is ONP-012.'],
  ['/specialty/ecommerce/help-google-understand', 'Site-wide structure advice; not judgeable from one page.'],
  ['/specialty/ecommerce/how-to-launch', 'Launch checklist; not a page property.'],
  ['/specialty/ecommerce/include-structured-data', 'Pointer to Product structured data, which is read through the tables.'],
  ['/specialty/ecommerce/share-your-product-data', 'Merchant Center feeds; not a page property.'],
  ['/specialty/ecommerce/where-ecommerce-data', 'Explanatory page.'],
  ['/specialty/ecommerce/write-high-quality-reviews', 'Review quality is editorial; needs a human or AI review.'],
  ['/specialty/ecommerce', 'Overview page.'],
  ['/crawling-indexing/robots-meta-tag', 'See rules for robots directives (TECH-003, AIO-001).'],
];

/** Pages whose requirements are applied by a rule that cites a different primary source (a rule has one sourceId). */
const ALSO_APPLIED: Record<string, { rules: string[]; note: string }> = {
  '/search/docs/crawling-indexing/sitemaps/video-sitemaps': { rules: ['TECH-030'], note: 'Its required video tags and limits are checked in the sitemap by TECH-030 (rule cites the general sitemap page).' },
  '/search/docs/crawling-indexing/sitemaps/image-sitemaps': { rules: ['TECH-030'], note: 'Its required image tags and the 1,000-image limit are checked in the sitemap by TECH-030.' },
  '/search/docs/crawling-indexing/sitemaps/large-sitemaps': { rules: ['TECH-030'], note: 'The 50,000 URL / 50MB limits are checked by TECH-030; index files are followed for up to three child sitemaps.' },
  '/search/docs/crawling-indexing/amp': { rules: ['TECH-028'], note: 'Its AMP URL, canonical and indexing guidance is applied by TECH-028; AMP HTML validity is not checked.' },
  '/search/docs/crawling-indexing/prevent-images-on-your-page': { rules: ['TECH-027'], note: 'Google\'s media crawlers\' access via robots.txt is checked by TECH-027; Search Console removals are procedural.' },
};

const rows = index.map((p) => {
  const pth = p.path;
  const src = sourceByPath.get(pth);
  const rules = src ? rulesBySource.get(src.id) ?? [] : [];
  const pagePath = pth.replace('/search/docs', '');
  const entry = { path: pth, url: `https://developers.google.com${pth}`, title: p.title };
  if (rules.length) return { ...entry, status: 'covered', rules, note: `Rules cite this page as their source (${src?.id}).` };
  const also = ALSO_APPLIED[pth];
  if (also) return { ...entry, status: 'covered', rules: also.rules, note: also.note };
  if (sdFeaturePaths.has(pth)) return { ...entry, status: 'covered', rules: ['SD-004', 'SD-005'], note: 'Its Required and Recommended property tables are read directly from the page (structured-data-types.json) and applied by SD-004 / SD-005.' };
  if (pth === '/search/docs/appearance/structured-data/intro-structured-data' || pth === '/search/docs/appearance/structured-data/sd-policies') return { ...entry, status: 'covered', rules: ['SD-001', 'SD-002', 'SD-003', 'SD-006', 'SD-007'], note: 'General structured-data guidance and policies.' };
  if (pth.startsWith('/search/docs/appearance/structured-data/')) return { ...entry, status: 'not_audited', rules: [], note: 'Structured-data page without a Required/Recommended property table that could be read (carousels, JavaScript generation, image license metadata, the parent Product page).' };
  if (EXPLICIT[pth]) return { ...entry, status: EXPLICIT[pth].rules.length ? 'covered' : 'not_audited', ...EXPLICIT[pth] };
  const hit = SITE_LEVEL.find(([prefix]) => pagePath.startsWith(prefix));
  if (hit) return { ...entry, status: 'not_audited', rules: [], note: hit[1] };
  return { ...entry, status: 'unclassified', rules: [], note: 'Not yet classified.' };
});

const count = (s: string) => rows.filter((r) => r.status === s).length;
const out = { generatedAt: new Date().toISOString().slice(0, 10), kbVersion: kb.version, pages: rows.length, covered: count('covered'), notAudited: count('not_audited'), unclassified: count('unclassified'), rows };
fs.writeFileSync(path.join(dir, 'coverage-map.json'), `${JSON.stringify(out, null, 1)}\n`);

const md = [
  '# Google documentation coverage map',
  '',
  `Generated ${out.generatedAt} from \`google-doc-index.json\` (every page under developers.google.com/search/docs found on that date) for knowledge-base version ${kb.version}. Regenerate with \`npm run script:coverage-map\`.`,
  '',
  `- **${out.pages}** Google Search Central documentation pages indexed`,
  `- **${out.covered}** covered: at least one rule cites the page, or its property tables are read directly`,
  `- **${out.notAudited}** not audited, each with the reason below`,
  `- **${out.unclassified}** unclassified (should be 0)`,
  '',
  '"Covered" means a rule implements what the page says that can be checked from one page. It does not mean every sentence of the page is checked; each rule lists its own limitations.',
  '',
  '## Covered pages',
  '',
  '| Page | Rules |',
  '|---|---|',
  ...rows.filter((r) => r.status === 'covered').map((r) => `| [${r.title === 'Overview' ? r.path.split('/').slice(-2).join('/') : r.title}](${r.url}) | ${r.rules.join(', ')} |`),
  '',
  '## Not audited, and why',
  '',
  '| Page | Reason |',
  '|---|---|',
  ...rows.filter((r) => r.status !== 'covered').map((r) => `| [${r.title === 'Overview' ? r.path.split('/').slice(-2).join('/') : r.title}](${r.url}) | ${r.note} |`),
  '',
];
fs.writeFileSync(path.join(dir, 'coverage-map.md'), md.join('\n'));
console.log(`${out.pages} pages: ${out.covered} covered, ${out.notAudited} not audited, ${out.unclassified} unclassified`);
for (const r of rows.filter((x) => x.status === 'unclassified')) console.log('  unclassified:', r.path);
