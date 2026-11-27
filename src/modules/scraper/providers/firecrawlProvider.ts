import { config } from '../../../config';
import { FetchError } from '../../../shared/errors';
import { assertSafeUrl } from '../utils/ssrf';
import type { PageProvider, ProviderFetchOptions, RawPage } from './types';

interface FirecrawlOptions {
  apiKey?: string;
  baseUrl?: string;
  creditsPerPage?: number;
  enabled?: () => boolean;
  fetchImpl?: typeof fetch;
}

/**
 * Provider 4 (optional, paid): Firecrawl scrape API returning rendered raw HTML.
 * Only used as a last-resort fallback and only when FIRECRAWL_API_KEY is set. The target URL is SSRF-validated
 * locally before being sent to the third party. The API key lives in the environment only.
 */
export class FirecrawlProvider implements PageProvider {
  readonly name = 'firecrawl' as const;
  private readonly opts: FirecrawlOptions;

  constructor(opts: FirecrawlOptions = {}) {
    this.opts = opts;
  }

  private get apiKey() {
    return this.opts.apiKey ?? config.firecrawl.apiKey;
  }

  isAvailable(): boolean {
    const enabled = this.opts.enabled ? this.opts.enabled() : config.extraction.enableFirecrawl;
    return enabled && !!this.apiKey;
  }

  async fetch(url: string, opts: ProviderFetchOptions): Promise<RawPage> {
    if (!this.apiKey) throw new FetchError('Firecrawl API key not configured', false);
    await assertSafeUrl(url);
    const doFetch = this.opts.fetchImpl ?? fetch;
    const base = (this.opts.baseUrl ?? config.firecrawl.baseUrl).replace(/\/$/, '');

    let res: Response;
    try {
      res = await doFetch(`${base}/v1/scrape`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${this.apiKey}` },
        body: JSON.stringify({ url, formats: ['rawHtml'], onlyMainContent: false, timeout: opts.timeoutMs }),
        signal: AbortSignal.timeout(opts.timeoutMs + 15000),
      });
    } catch (err: any) {
      throw new FetchError(`Firecrawl request failed: ${err?.message ?? err}`, true);
    }
    if (!res.ok) {
      throw new FetchError(`Firecrawl HTTP ${res.status}`, res.status >= 500 || res.status === 429);
    }
    const json: any = await res.json().catch(() => null);
    const html: string | undefined = json?.data?.rawHtml ?? json?.data?.html;
    if (!json?.success || !html) throw new FetchError('Firecrawl returned no HTML', false);

    const meta = json.data.metadata ?? {};
    return {
      html,
      finalUrl: meta.url ?? meta.sourceURL ?? url,
      statusCode: meta.statusCode ?? 200,
      contentType: 'text/html',
      xRobotsTag: null,
      redirectChain: [],
      creditsUsed: this.opts.creditsPerPage ?? config.firecrawl.creditsPerPage,
    };
  }
}
