import { config } from '../../../config';
import { FetchError, UnsafeUrlError } from '../../../shared/errors';
import { logger } from '../../../shared/logger';
import { assessExtraction, type QualityAssessment } from '../analyzers/extractionQuality';
import { extractPage } from '../extractors';
import { FetchProvider } from '../providers/fetchProvider';
import { FirecrawlProvider } from '../providers/firecrawlProvider';
import { PlaywrightProvider } from '../providers/playwrightProvider';
import type { PageProvider, RawPage } from '../providers/types';
import type { ExtractedPage, ProviderName, ProviderUsage, ScrapeResult } from '../types';

export interface ScrapeOptions {
  timeoutMs?: number;
  minWords?: number;
  /** Return the winning provider's HTML on the result (default: only when STORE_RAW_HTML=true). */
  keepHtml?: boolean;
}

interface Candidate {
  provider: ProviderName;
  raw: RawPage;
  page: ExtractedPage;
  quality: QualityAssessment;
}

export interface ScrapeProviders {
  fetch: PageProvider;
  playwright: PageProvider;
  firecrawl: PageProvider;
}

/**
 * Orchestrates provider fallback:
 *   fetch + Cheerio/Readability  ->  (quality check)  ->  Playwright  ->  Firecrawl
 * Fallbacks run only when the extraction-quality analyzer says the HTML is unusable (see extractionQuality.ts).
 * The best candidate (good > thin > failed, then most main-content words) is returned.
 */
export class ScrapeService {
  constructor(
    private readonly providers: ScrapeProviders = {
      fetch: new FetchProvider(),
      playwright: new PlaywrightProvider(),
      firecrawl: new FirecrawlProvider(),
    },
  ) {}

  /** Closes the headless browser (if one was started). Call at shutdown and at the end of scripts, or the process will not exit. */
  async close(): Promise<void> {
    await Promise.all(Object.values(this.providers).map((p) => p.close?.()));
  }

  async scrape(url: string, opts: ScrapeOptions = {}): Promise<ScrapeResult> {
    const timeoutMs = opts.timeoutMs ?? config.crawl.requestTimeoutMs;
    const minWords = opts.minWords ?? config.extraction.minWords;
    const trail: ProviderUsage[] = [];
    const candidates: Candidate[] = [];
    let firstError: Error | null = null;

    const attempt = async (p: PageProvider): Promise<Candidate | null> => {
      if (!p.isAvailable()) {
        trail.push({ provider: p.name, attempted: false, success: false, reason: 'unavailable' });
        return null;
      }
      try {
        const raw = await p.fetch(url, { timeoutMs });
        const page = extractPage({
          html: raw.html,
          requestedUrl: url,
          finalUrl: raw.finalUrl,
          statusCode: raw.statusCode,
          contentType: raw.contentType,
          xRobotsTag: raw.xRobotsTag,
          redirectChain: raw.redirectChain,
        });
        const quality = assessExtraction(page, raw.html, { minWords });
        trail.push({
          provider: p.name,
          attempted: true,
          success: true,
          reason: quality.reasons.join(',') || undefined,
          creditsUsed: raw.creditsUsed,
        });
        const c = { provider: p.name, raw, page, quality };
        candidates.push(c);
        return c;
      } catch (err) {
        if (err instanceof UnsafeUrlError) throw err;
        // A resource that is not HTML (PDF, JSON, image...) cannot be improved by rendering it in a browser or sending it to a
        // paid scraper: stop here instead of launching a fallback that would only show a viewer page.
        if (err instanceof FetchError && err.kind === 'content_type') throw err;
        firstError ??= err as Error;
        logger.debug({ url, provider: p.name, err: (err as Error).message }, 'provider failed');
        trail.push({ provider: p.name, attempted: true, success: false, reason: (err as Error).message });
        return null;
      }
    };

    const first = await attempt(this.providers.fetch);
    const needsMore = !first || first.quality.needsFallback;

    if (needsMore) {
      // Rendering fallback only helps when we got HTML that is JS-dependent (or fetch failed entirely)
      const pw = await attempt(this.providers.playwright);
      const best = pickBest(candidates);
      if (!best || best.quality.status !== 'good') {
        if (!pw || pw.quality.status !== 'good') await attempt(this.providers.firecrawl);
      }
    }
    // The trail always lists every provider so usage reports are explicit about what was not used
    for (const name of ['playwright', 'firecrawl'] as const) {
      if (!trail.some((t) => t.provider === name)) trail.push({ provider: name, attempted: false, success: false, reason: 'not_needed' });
    }

    const best = pickBest(candidates);
    if (!best) throw firstError ?? new Error('All providers failed');

    const credits = trail.reduce((s, t) => s + (t.creditsUsed ?? 0), 0);
    return {
      page: best.page,
      provider: best.provider,
      status: best.quality.status,
      qualityReasons: best.quality.reasons,
      providerTrail: trail,
      html: config.extraction.storeRawHtml || opts.keepHtml ? best.raw.html : undefined,
      attempts: candidates.map((c) => ({
        provider: c.provider,
        status: c.quality.status,
        reasons: c.quality.reasons,
        mainWords: c.page.content.article.wordCount,
        statusCode: c.raw.statusCode,
        finalUrl: c.raw.finalUrl,
        contentType: c.raw.contentType,
        xRobotsTag: c.raw.xRobotsTag,
        redirectChain: c.raw.redirectChain,
        htmlBytes: Buffer.byteLength(c.raw.html),
        ...(opts.keepHtml ? { html: c.raw.html } : {}),
      })),
      estimatedCredits: credits,
      estimatedCostUsd: Number((credits * config.firecrawl.usdPerCredit).toFixed(6)),
    };
  }
}

const RANK = { good: 2, thin: 1, failed: 0 } as const;

function pickBest(cs: Candidate[]): Candidate | undefined {
  return [...cs].sort(
    (a, b) =>
      RANK[b.quality.status] - RANK[a.quality.status] ||
      b.page.content.article.wordCount - a.page.content.article.wordCount,
  )[0];
}
