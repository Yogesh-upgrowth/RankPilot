import { contentTerms, jaccard, normalizeUrl, wordCount } from '../../content-generation/utils/text';
import { UnsafeUrlError } from '../../../shared/errors';
import { safeFetch } from '../../scraper/utils/safeHttp';
import type { ValidationInput } from '../types/context';
import { clip, type Collector, type LinkCheckResult } from '../utils/collector';
import { hostOf, type ParsedDoc } from '../utils/doc';

const GENERIC_ANCHOR = /^(click here|here|read more|more|learn more|this|link|this link|this page|this article|go|visit|website|page|source|details|continue)$/i;

interface LinkRef {
  url: string;
  anchor: string;
  origin: 'suggested' | 'body';
  context: string;
  location: ValidationInputLocation;
  internal: boolean;
}
type ValidationInputLocation = NonNullable<ReturnType<typeof loc>>;
const loc = (field: 'links' | 'section' | 'introduction' | 'conclusion' | 'faq', extra: { sectionId?: string | null; heading?: string | null } = {}) => ({ field, ...extra });

function isInternal(url: string, domain: string): boolean {
  const h = hostOf(url);
  if (!h || !domain) return false;
  const d = domain.replace(/^www\./, '').toLowerCase();
  return h === d || h.endsWith(`.${d}`);
}

/** All links the content proposes: Module 3's suggestions plus links written into the body. Relative body links resolve against the project root. */
export function collectLinks(input: ValidationInput, doc: ParsedDoc): LinkRef[] {
  const out: LinkRef[] = [];
  const root = input.site.rootUrl;
  for (const l of input.content.internalLinks) out.push({ url: l.destinationUrl, anchor: l.anchorText, origin: 'suggested', context: `${l.anchorText} ${l.reason ?? ''}`, location: loc('links'), internal: true });
  for (const l of doc.links) {
    let url = l.url;
    if (url.startsWith('#') || /^(mailto|tel|javascript):/i.test(url)) continue;
    if (url.startsWith('/') && root) {
      try {
        url = new URL(url, root).toString();
      } catch {
        /* keep as is */
      }
    }
    if (!/^https?:\/\//i.test(url)) continue;
    out.push({ url, anchor: l.anchor, origin: 'body', context: l.context, location: { ...l.segment.location, field: (l.segment.location.field ?? 'section') as 'section' }, internal: isInternal(url, input.site.domain) });
  }
  return out;
}

export function analyzeLinks(input: ValidationInput, doc: ParsedDoc, col: Collector) {
  const links = collectLinks(input, doc);
  const internal = links.filter((l) => l.internal);
  const external = links.filter((l) => !l.internal);
  const inv = input.site.inventory;
  const byUrl = new Map(inv.map((p) => [normalizeUrl(p.url), p]));

  // ---- internal destinations exist in the crawl
  if (internal.length === 0) col.skip('links.internal_exist', 'The content has no internal links to check.');
  else if (inv.length === 0) col.skip('links.internal_exist', 'No crawled pages are available (Module 1 data), so destinations cannot be confirmed or refuted.');
  else {
    const uniq = [...new Map(internal.map((l) => [normalizeUrl(l.url), l])).values()];
    const missing = uniq.filter((l) => !byUrl.has(normalizeUrl(l.url)));
    col.record('links.internal_exist', 1 - missing.length / uniq.length, `${uniq.length - missing.length} of ${uniq.length} internal destinations found in the crawl.`, missing.slice(0, 10).map((l) => ({ title: 'Internal link destination not found in the crawl', description: 'This URL is not among the successfully crawled pages. It may be broken, new, or simply not crawled; the validator does not assume it works.', severity: 'high' as const, location: l.location, recommendation: 'Verify the URL. Remove or correct the link, or crawl the site again if the page is new.', evidence: { url: l.url, anchorText: l.anchor, origin: l.origin }, requiresHumanReview: true })));
  }

  // ---- anchor text
  if (links.length === 0) col.skip('links.anchor_quality', 'The content has no links.');
  else {
    const maxWords = col.cfg<number>('links.anchor_quality', 'maxAnchorWords');
    const bad = links.filter((l) => !l.anchor.trim() || GENERIC_ANCHOR.test(l.anchor.trim()) || wordCount(l.anchor) > maxWords || /^https?:\/\//i.test(l.anchor.trim()));
    col.record('links.anchor_quality', 1 - bad.length / links.length, `${links.length - bad.length} of ${links.length} anchors are descriptive.`, bad.length ? [{ title: 'Weak anchor text', description: `${bad.length} link(s) use empty, generic, bare-URL or very long anchor text.`, severity: 'low', location: bad[0].location, recommendation: 'Use a short, descriptive phrase that tells the reader what the destination is.', evidence: { examples: bad.slice(0, 6).map((l) => ({ anchor: clip(l.anchor || '(empty)', 60), url: clip(l.url, 100) })) } }] : []);
  }

  // ---- duplicates
  if (links.length < 2) col.skip('links.duplicates', 'Fewer than two links.');
  else {
    const maxPer = col.cfg<number>('links.duplicates', 'maxPerDestination');
    // A suggested link and the body link that places it are the same link, so count by origin-collapsed (url, anchor) first.
    const bodyKeys = new Set(links.filter((l) => l.origin === 'body').map((l) => `${normalizeUrl(l.url)}|${l.anchor.toLowerCase()}`));
    const placements = links.filter((l) => l.origin === 'body' || !bodyKeys.has(`${normalizeUrl(l.url)}|${l.anchor.toLowerCase()}`));
    const byDest = new Map<string, LinkRef[]>();
    for (const l of placements) byDest.set(normalizeUrl(l.url), [...(byDest.get(normalizeUrl(l.url)) ?? []), l]);
    const repeated = [...byDest.values()].filter((g) => g.length > maxPer);
    const byAnchor = new Map<string, Set<string>>();
    for (const l of placements) byAnchor.set(l.anchor.toLowerCase(), (byAnchor.get(l.anchor.toLowerCase()) ?? new Set()).add(normalizeUrl(l.url)));
    const conflicting = [...byAnchor.entries()].filter(([a, s]) => a && s.size > 1);
    const n = repeated.length + conflicting.length;
    col.record('links.duplicates', Math.max(0, 1 - n / Math.max(2, byDest.size)), n ? `${n} duplicated link pattern(s).` : 'No unnecessary duplicate links.', n ? [{ title: 'Duplicate or conflicting links', description: `${repeated.length} destination(s) are linked more than ${maxPer} times and ${conflicting.length} anchor(s) point to different pages.`, severity: 'low', location: { field: 'links' }, recommendation: 'Link each destination once or twice where it is most useful, and keep one anchor per destination.', evidence: { repeated: repeated.slice(0, 4).map((g) => ({ url: clip(g[0].url, 100), times: g.length })), conflictingAnchors: conflicting.slice(0, 4).map(([a]) => a) } }] : []);
  }

  // ---- relevance of internal destinations
  const scored = internal.map((l) => ({ l, page: byUrl.get(normalizeUrl(l.url)) })).filter((x) => x.page);
  if (scored.length === 0) col.skip('links.relevance', 'No internal link destination could be matched to a crawled page.');
  else {
    const min = col.cfg<number>('links.relevance', 'minOverlap');
    const weak = scored.filter(({ l, page }) => {
      const a = contentTerms(`${l.anchor} ${l.context}`);
      const b = contentTerms(`${page?.title ?? ''} ${page?.h1 ?? ''} ${(page?.headings ?? []).slice(0, 6).join(' ')} ${page?.url ?? ''}`);
      return jaccard(a, b) < min && !a.some((t) => b.includes(t));
    });
    col.record('links.relevance', 1 - weak.length / scored.length, `${scored.length - weak.length} of ${scored.length} destinations relate to their anchor.`, weak.slice(0, 6).map(({ l, page }) => ({ title: 'Internal link may be irrelevant', description: `The anchor and surrounding text share no terms with the destination page "${clip(page?.title ?? page?.url ?? '', 70)}". Term overlap is a rough signal.`, severity: 'low' as const, location: l.location, recommendation: 'Check that the destination genuinely helps the reader at this point; otherwise change the anchor or remove the link.', evidence: { anchorText: l.anchor, destination: l.url, destinationTitle: page?.title ?? null }, requiresHumanReview: true })));
  }

  // ---- external references need supplied sources
  if (external.length === 0) col.skip('links.external_sources', 'The content has no external links.');
  else {
    const supplied = new Set<string>();
    for (const u of input.brief?.competitorUrls ?? []) {
      const h = hostOf(u);
      if (h) supplied.add(h);
    }
    for (const f of input.brief?.facts ?? []) for (const m of f.matchAll(/https?:\/\/[^\s)]+/g)) {
      const h = hostOf(m[0]);
      if (h) supplied.add(h);
    }
    const unsupported = external.filter((l) => {
      const h = hostOf(l.url);
      return !h || ![...supplied].some((s) => h === s || h.endsWith(`.${s}`));
    });
    col.record('links.external_sources', 1 - unsupported.length / external.length, `${external.length - unsupported.length} of ${external.length} external links trace to supplied sources.`, unsupported.slice(0, 6).map((l) => ({ title: 'External link without supplied source material', description: 'This outbound link does not match any source or fact supplied with the brief, so it cannot be treated as verified.', severity: 'low' as const, location: l.location, recommendation: 'Confirm the reference exists and supports the statement, or remove it. Never publish a link nobody has opened.', evidence: { url: l.url, anchorText: l.anchor }, requiresHumanReview: true })));
  }

  // ---- presence
  {
    const min = col.cfg<number>('links.presence', 'minWordsForLinks');
    const candidates = inv.filter((p) => p.id !== input.sourcePage?.id);
    if (doc.words < min) col.skip('links.presence', `Content is shorter than ${min} words; internal links are not expected.`);
    else if (candidates.length < 3) col.skip('links.presence', 'Fewer than three other crawled pages exist to link to.');
    else if (internal.length === 0) col.fail('links.presence', 'No internal links.', [{ title: 'No internal links', description: `The ${doc.words}-word content links to none of the ${candidates.length} other crawled pages.`, severity: 'low', location: { field: 'links' }, recommendation: 'Add a few contextual links to genuinely related pages from the crawl.', evidence: { words: doc.words, crawledPages: candidates.length } }]);
    else col.pass('links.presence', `${internal.length} internal link(s).`);
  }
  col.skip('links.live_check', 'Live link checking was not requested (options.linkCheck).');
}

/**
 * Optional live verification of link destinations (options.linkCheck). Uses the SSRF-hardened fetcher from Module 1,
 * checks at most `maxLinks` URLs and only reports what was actually observed.
 */
export async function checkLinksLive(input: ValidationInput, doc: ParsedDoc, col: Collector): Promise<void> {
  const rule = col.rule('links.live_check');
  if (!rule) return;
  // analyzeLinks recorded a "not requested" skip; replace it with the real result
  const prev = col.checks.findIndex((c) => c.ruleId === 'links.live_check');
  if (prev >= 0) col.checks.splice(prev, 1);
  const max = col.cfg<number>('links.live_check', 'maxLinks');
  const timeoutMs = col.cfg<number>('links.live_check', 'timeoutMs');
  const all = collectLinks(input, doc);
  const wanted = all.filter((l) => l.internal || input.options.checkExternalLinks);
  const urls = [...new Map(wanted.map((l) => [normalizeUrl(l.url), l])).values()];
  if (urls.length === 0) {
    col.skip('links.live_check', 'No eligible links to check (external links are only checked when options.checkExternalLinks is true).');
    return;
  }
  const results: LinkCheckResult[] = [];
  const queue = urls.slice(0, max);
  for (const l of urls.slice(max)) results.push({ url: l.url, kind: l.internal ? 'internal' : 'external', status: 'not_checked', httpStatus: null, detail: `Over the limit of ${max} checked links.` });
  const worker = async () => {
    for (let l = queue.shift(); l; l = queue.shift()) {
      const kind = l.internal ? ('internal' as const) : ('external' as const);
      try {
        const res = await safeFetch(l.url, { timeoutMs, maxBytes: 64 * 1024, maxRedirects: 3, accept: 'text/html,*/*;q=0.5' });
        const s = res.status;
        results.push({ url: l.url, kind, httpStatus: s, status: s < 400 ? 'ok' : s === 404 || s === 410 ? 'broken' : s >= 500 ? 'server_error' : 'unverified', detail: s === 401 || s === 403 || s === 429 ? 'The server refused the check; the link may still work for visitors.' : null });
      } catch (err) {
                results.push({ url: l.url, kind, httpStatus: null, status: err instanceof UnsafeUrlError ? 'blocked_by_policy' : 'unreachable', detail: (err as Error).message.slice(0, 160) });
      }
    }
  };
  await Promise.all([worker(), worker(), worker()]);
  col.extras.linkChecks = results;
  const checked = results.filter((r) => r.status !== 'not_checked');
  const broken = checked.filter((r) => r.status === 'broken');
  const trouble = checked.filter((r) => r.status === 'server_error' || r.status === 'unreachable');
  const bad = broken.length + trouble.length * 0.5;
  col.record('links.live_check', checked.length ? Math.max(0, 1 - bad / checked.length) : 1, `${checked.length} link(s) checked: ${checked.filter((r) => r.status === 'ok').length} ok, ${broken.length} broken, ${trouble.length} unreachable or erroring.`, [
    ...broken.slice(0, 8).map((r) => ({ title: 'Broken link', description: `The destination returned HTTP ${r.httpStatus}.`, severity: 'high' as const, location: { field: 'links' as const }, recommendation: 'Fix or remove the link.', evidence: { url: r.url, httpStatus: r.httpStatus, kind: r.kind } })),
    ...trouble.slice(0, 6).map((r) => ({ title: 'Link could not be verified', description: r.httpStatus ? `The destination returned HTTP ${r.httpStatus}.` : `The destination could not be reached (${r.detail}).`, severity: 'medium' as const, location: { field: 'links' as const }, recommendation: 'Retry later and confirm manually; the failure may be temporary.', evidence: { url: r.url, httpStatus: r.httpStatus, detail: r.detail }, requiresHumanReview: true })),
  ]);
}
