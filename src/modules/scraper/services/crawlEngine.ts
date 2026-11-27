import { FetchError, UnsafeUrlError } from '../../../shared/errors';
import { logger } from '../../../shared/logger';
import type { CrawlConfig, ProviderName, ScrapeResult } from '../types';
import { isSameSite, looksLikeNonHtmlResource, normalizeUrl } from '../utils/url';
import type { RobotsService } from './robotsService';

export interface CrawlStats {
  discovered: number;
  processed: number;
  successful: number;
  failed: number;
  skipped: number;
  unchanged: number;
  retries: number;
  /** Pages fetched, by the provider that produced the result. Includes pages that were then skipped (the work was done). */
  providerUsage: Record<ProviderName, number>;
  /** Pages actually stored, by provider. */
  storedByProvider: Record<ProviderName, number>;
  skippedDetails: SkippedUrl[];
  estimatedCredits: number;
  estimatedCostUsd: number;
  failures: { url: string; error: string }[];
}

export type SkipReason = 'robots_blocked' | 'redirect_to_crawled_page' | 'redirect_off_site';
export interface SkippedUrl {
  url: string;
  reason: SkipReason;
  /** Where the URL actually ended up (redirects only). */
  finalUrl?: string;
  /** The provider that rendered it, when it was fetched before being skipped. */
  provider?: ProviderName;
}

export interface CrawlDeps {
  scrape: (url: string, opts: { timeoutMs: number }) => Promise<ScrapeResult>;
  robots: Pick<RobotsService, 'get'>;
  /** Persist a scraped page. Return { unchanged: true } when the stored content hash matched. */
  onPage: (info: { url: string; depth: number; result: ScrapeResult }) => Promise<{ unchanged?: boolean } | void>;
  onProgress?: (stats: CrawlStats) => Promise<void> | void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
}

interface Item {
  url: string;
  depth: number;
}

const MAX_FAILURES_RECORDED = 200;
const MAX_SKIPPED_RECORDED = 500;
const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Breadth-first crawler, independent of BullMQ (the queue just runs it inside a job).
 * Guarantees: same-site only, deduplicated by normalized URL, bounded by maxPages/maxDepth, honours robots.txt
 * (Allow/Disallow + Crawl-delay), spaces requests per host, bounded concurrency, retries with exponential backoff.
 */
export class CrawlEngine {
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly now: () => number;

  constructor(private readonly deps: CrawlDeps) {
    this.sleep = deps.sleep ?? defaultSleep;
    this.now = deps.now ?? Date.now;
  }

  async run(
    seeds: string[],
    cfg: CrawlConfig,
    rootHost: string,
    opts: { followLinks: boolean; signal?: AbortSignal } = { followLinks: true },
  ): Promise<CrawlStats> {
    const stats: CrawlStats = {
      discovered: 0, processed: 0, successful: 0, failed: 0, skipped: 0, unchanged: 0, retries: 0,
      providerUsage: { fetch: 0, playwright: 0, firecrawl: 0 }, storedByProvider: { fetch: 0, playwright: 0, firecrawl: 0 },
      skippedDetails: [], estimatedCredits: 0, estimatedCostUsd: 0, failures: [],
    };
    const skip = (d: SkippedUrl) => {
      stats.skipped++;
      if (stats.skippedDetails.length < MAX_SKIPPED_RECORDED) stats.skippedDetails.push(d);
    };
    const excludes = cfg.excludePatterns.map((p) => new RegExp(p, 'i'));
    const visited = new Set<string>();
    const frontier: Item[] = [];
    const hostNext = new Map<string, number>();
    let active = 0;

    const enqueue = (rawUrl: string, depth: number, isSeed = false) => {
      const url = normalizeUrl(rawUrl);
      if (!url || visited.has(url)) return;
      if (visited.size >= cfg.maxPages) return;
      if (!isSeed) {
        if (!isSameSite(url, rootHost, cfg.includeSubdomains)) return;
        if (looksLikeNonHtmlResource(url)) return;
        if (excludes.some((re) => re.test(url))) return;
      }
      visited.add(url);
      frontier.push({ url, depth });
      stats.discovered = visited.size;
    };

    for (const s of seeds) enqueue(s, 0, true);

    const politeWait = async (url: string) => {
      const policy = await this.deps.robots.get(url).catch(() => null);
      const host = new URL(url).host;
      const delay = Math.max(cfg.minDelayMs, policy?.crawlDelayMs ?? 0);
      const t = this.now();
      const slot = Math.max(t, hostNext.get(host) ?? 0);
      hostNext.set(host, slot + delay); // reserve the slot synchronously so concurrent workers queue up
      if (slot > t) await this.sleep(slot - t);
      return policy;
    };

    const processItem = async (item: Item) => {
      const policy = cfg.respectRobots ? await this.deps.robots.get(item.url).catch(() => null) : null;
      if (policy && !policy.isAllowed(item.url)) {
        skip({ url: item.url, reason: 'robots_blocked' });
        logger.debug({ url: item.url }, 'blocked by robots.txt');
        return;
      }
      await politeWait(item.url);

      let result: ScrapeResult | null = null;
      let lastError = '';
      for (let attempt = 0; attempt <= cfg.retryAttempts; attempt++) {
        if (opts.signal?.aborted) return;
        try {
          result = await this.deps.scrape(item.url, { timeoutMs: cfg.requestTimeoutMs });
          const sc = result.page.statusCode;
          if ((sc >= 500 || sc === 429) && attempt < cfg.retryAttempts) {
            lastError = `HTTP ${sc}`;
            stats.retries++;
            await this.sleep(cfg.retryBaseDelayMs * 2 ** attempt);
            continue;
          }
          break;
        } catch (err) {
          const e = err as Error;
          lastError = e.message;
          const retryable = e instanceof FetchError && e.retryable && !(e instanceof UnsafeUrlError);
          if (!retryable || attempt >= cfg.retryAttempts) {
            result = null;
            break;
          }
          stats.retries++;
          await this.sleep(cfg.retryBaseDelayMs * 2 ** attempt + Math.floor(Math.random() * 100));
        }
      }

      if (!result) {
        stats.failed++;
        if (stats.failures.length < MAX_FAILURES_RECORDED) stats.failures.push({ url: item.url, error: lastError });
        return;
      }

      stats.providerUsage[result.provider]++;
      stats.estimatedCredits += result.estimatedCredits;
      stats.estimatedCostUsd = Number((stats.estimatedCostUsd + result.estimatedCostUsd).toFixed(6));

      const finalNorm = normalizeUrl(result.page.finalUrl);
      if (finalNorm && finalNorm !== item.url) {
        if (visited.has(finalNorm)) {
          // redirect target already queued/crawled: don't store the page twice
          skip({ url: item.url, reason: 'redirect_to_crawled_page', finalUrl: finalNorm, provider: result.provider });
          return;
        }
        visited.add(finalNorm);
        stats.discovered = visited.size;
        if (!isSameSite(finalNorm, rootHost, cfg.includeSubdomains)) {
          // redirected off-site; not part of this project
          skip({ url: item.url, reason: 'redirect_off_site', finalUrl: finalNorm, provider: result.provider });
          return;
        }
      }

      try {
        const saved = await this.deps.onPage({ url: item.url, depth: item.depth, result });
        if (saved && saved.unchanged) stats.unchanged++;
      } catch (err) {
        stats.failed++;
        if (stats.failures.length < MAX_FAILURES_RECORDED) stats.failures.push({ url: item.url, error: `persist: ${(err as Error).message}` });
        return;
      }
      if (result.page.statusCode >= 400) {
        stats.failed++;
        if (stats.failures.length < MAX_FAILURES_RECORDED) stats.failures.push({ url: item.url, error: `HTTP ${result.page.statusCode}` });
      } else {
        stats.successful++;
      }
      stats.storedByProvider[result.provider]++;

      if (opts.followLinks && item.depth < cfg.maxDepth && result.page.statusCode < 400 && !result.page.seo.robots.nofollow) {
        for (const l of result.page.links.items) {
          // scope (same site / subdomains / excludes) is decided in enqueue(), not by the extractor's isInternal flag
          if (l.brokenCandidate || l.isNofollow) continue;
          enqueue(l.href, item.depth + 1);
        }
      }
    };

    await new Promise<void>((resolve) => {
      const pump = () => {
        if (opts.signal?.aborted) {
          if (active === 0) resolve();
          return;
        }
        while (active < cfg.concurrency && frontier.length) {
          const item = frontier.shift()!;
          active++;
          processItem(item)
            .catch((err) => {
              stats.failed++;
              if (stats.failures.length < MAX_FAILURES_RECORDED) stats.failures.push({ url: item.url, error: (err as Error).message });
            })
            .finally(async () => {
              stats.processed++;
              active--;
              try {
                await this.deps.onProgress?.(stats);
              } catch (err) {
                logger.warn({ err: (err as Error).message }, 'progress callback failed');
              }
              pump();
            });
        }
        if (active === 0 && frontier.length === 0) resolve();
      };
      pump();
    });

    return stats;
  }
}
