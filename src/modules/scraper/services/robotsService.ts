import robotsParser from 'robots-parser';
import { config } from '../../../config';
import { logger } from '../../../shared/logger';
import { safeFetch } from '../utils/safeHttp';

type Robots = ReturnType<typeof robotsParser>;

export interface RobotsPolicy {
  isAllowed(url: string): boolean;
  crawlDelayMs: number | null;
  sitemaps: string[];
}

const ALLOW_ALL: RobotsPolicy = { isAllowed: () => true, crawlDelayMs: null, sitemaps: [] };

/** Loads and caches robots.txt per origin. A missing/unreachable robots.txt means allow-all (standard behaviour). */
export class RobotsService {
  private cache = new Map<string, Promise<RobotsPolicy>>();

  constructor(private readonly userAgent = config.crawl.userAgent, private readonly timeoutMs = config.crawl.requestTimeoutMs) {}

  get(url: string): Promise<RobotsPolicy> {
    const origin = new URL(url).origin;
    let p = this.cache.get(origin);
    if (!p) {
      p = this.load(origin);
      this.cache.set(origin, p);
    }
    return p;
  }

  private async load(origin: string): Promise<RobotsPolicy> {
    try {
      const res = await safeFetch(`${origin}/robots.txt`, { timeoutMs: this.timeoutMs, maxBytes: 512 * 1024, accept: 'text/plain,*/*;q=0.5' });
      if (res.status >= 400) {
        // 4xx = no restrictions; 5xx = be conservative? Standard (RFC 9309): 5xx -> treat as disallow-all temporarily.
        if (res.status >= 500) {
          logger.warn({ origin, status: res.status }, 'robots.txt server error; treating site as disallowed');
          return { isAllowed: () => false, crawlDelayMs: null, sitemaps: [] };
        }
        return ALLOW_ALL;
      }
      const robots: Robots = robotsParser(`${origin}/robots.txt`, res.body);
      const delay = robots.getCrawlDelay(this.userAgent);
      return {
        isAllowed: (u) => robots.isAllowed(u, this.userAgent) !== false,
        crawlDelayMs: typeof delay === 'number' && delay > 0 ? Math.min(delay, 30) * 1000 : null,
        sitemaps: robots.getSitemaps(),
      };
    } catch (err) {
      logger.debug({ origin, err: (err as Error).message }, 'robots.txt unavailable; allowing');
      return ALLOW_ALL;
    }
  }
}
