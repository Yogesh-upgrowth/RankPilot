import { config } from '../../../config';
import { FetchError, UnsafeUrlError } from '../../../shared/errors';
import type { LinkData } from '../../scraper/types';
import { hostOf, parseHttpUrl } from '../../scraper/utils/url';
import { safeFetch } from '../../scraper/utils/safeHttp';
import type { LinkCheckEntry, LinkCheckEvidence } from '../types';

const BLOCKED_STATUSES = new Set([401, 403, 405, 406, 429, 451, 999]);

/** One unique destination per URL: fragments are dropped so '/a#x' and '/a#y' are requested once. */
function uniqueDestinations(links: LinkData[], pageHost: string) {
  const seen = new Map<string, 'internal' | 'external'>();
  for (const l of links) {
    if (l.brokenCandidate) continue;
    const u = parseHttpUrl(l.href);
    if (!u) continue;
    u.hash = '';
    const key = u.toString();
    if (!seen.has(key)) seen.set(key, (hostOf(key)?.replace(/^www\./, '') ?? '') === pageHost ? 'internal' : 'external');
  }
  return seen;
}

/**
 * Checks where the page's links lead, within strict limits: at most `linkCheckMax` unique URLs (internal first), each
 * requested once, bounded concurrency and timeout, through the SSRF-protected fetcher, headers only.
 * Verdicts: ok / redirect / broken (404, 410, 5xx, DNS failure) / unverified (blocked, rate limited, timeout, unsafe).
 * A blocked request is NEVER reported as a broken link.
 */
export async function checkLinks(links: LinkData[], pageUrl: string, enabled: boolean): Promise<LinkCheckEvidence> {
  const pageHost = hostOf(pageUrl)?.replace(/^www\./, '') ?? '';
  const all = uniqueDestinations(links, pageHost);
  if (!enabled) return { enabled: false, checked: [], notChecked: 0, uniqueDestinations: all.size, reason: 'Link destination checks were disabled for this audit.' };

  const ordered = [...all.entries()].sort((a, b) => (a[1] === b[1] ? 0 : a[1] === 'internal' ? -1 : 1));
  const cap = config.audit.linkCheckMax;
  const toCheck = ordered.slice(0, cap);
  const results: LinkCheckEntry[] = [];

  // A total time budget keeps one slow site from stretching the audit: when it is spent, the rest are reported as not checked.
  const deadline = Date.now() + config.audit.linkCheckBudgetMs;
  const worker = async (queue: [string, 'internal' | 'external'][]) => {
    for (;;) {
      if (Date.now() > deadline) return;
      const next = queue.shift();
      if (!next) return;
      const [url, kind] = next;
      results.push(await checkOne(url, kind));
    }
  };
  const queue = [...toCheck];
  await Promise.all(Array.from({ length: Math.min(config.audit.linkCheckConcurrency, queue.length) }, () => worker(queue)));
  results.sort((a, b) => toCheck.findIndex(([u]) => u === a.url) - toCheck.findIndex(([u]) => u === b.url));
  const skippedForTime = queue.length;
  return {
    enabled: true,
    checked: results,
    notChecked: Math.max(0, ordered.length - toCheck.length) + skippedForTime,
    uniqueDestinations: all.size,
    ...(skippedForTime ? { reason: `The ${Math.round(config.audit.linkCheckBudgetMs / 1000)}-second link-check time budget ran out; ${skippedForTime} link(s) were not requested.` } : {}),
  };
}

async function checkOne(url: string, kind: 'internal' | 'external'): Promise<LinkCheckEntry> {
  try {
    const res = await safeFetch(url, { timeoutMs: config.audit.linkCheckTimeoutMs, statusOnly: true, maxRedirects: 5, accept: '*/*' });
    const finalUrl = res.finalUrl !== url ? res.finalUrl : undefined;
    if (res.status >= 200 && res.status < 300) return { url, kind, status: res.status, verdict: res.redirectChain.length ? 'redirect' : 'ok', finalUrl };
    if (res.status >= 300 && res.status < 400) return { url, kind, status: res.status, verdict: 'redirect', finalUrl };
    if (BLOCKED_STATUSES.has(res.status)) return { url, kind, status: res.status, verdict: 'unverified', note: `The destination refused the automated request (HTTP ${res.status}); it may work for visitors.` };
    if (res.status === 404 || res.status === 410 || res.status >= 500) return { url, kind, status: res.status, verdict: 'broken', finalUrl };
    return { url, kind, status: res.status, verdict: 'unverified', note: `Unexpected HTTP ${res.status}.` };
  } catch (err) {
    if (err instanceof UnsafeUrlError) return { url, kind, status: null, verdict: 'unverified', note: 'The destination is not a public address and was not requested.' };
    const msg = (err as Error).message;
    if (err instanceof FetchError && err.kind === 'timeout') return { url, kind, status: null, verdict: 'unverified', note: 'The destination did not respond within the time limit.' };
    // Only a definitive "no such host" is broken. A temporary resolver failure (EAI_AGAIN) says nothing about the link.
    if (/ENOTFOUND/i.test(msg)) return { url, kind, status: null, verdict: 'broken', note: 'The domain name does not resolve.' };
    return { url, kind, status: null, verdict: 'unverified', note: `Request failed: ${msg.slice(0, 120)}` };
  }
}
