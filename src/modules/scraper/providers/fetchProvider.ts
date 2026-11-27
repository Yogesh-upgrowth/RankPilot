import { FetchError } from '../../../shared/errors';
import { safeFetch } from '../utils/safeHttp';
import type { SafeFetchResponse } from '../utils/safeHttp';
import { BROWSER_USER_AGENT, markBrowserUaUsed, mayUseBrowserUa } from '../services/browserUaFallback';
import type { PageProvider, ProviderFetchOptions, RawPage } from './types';

const HTML_TYPES = /(text\/html|application\/xhtml\+xml)/i;
const SHORT_ATTEMPT_MS = 12_000;

/** Provider 1 (default): SSRF-safe native HTTP fetch. Extraction is done by Cheerio/Readability downstream. */
export class FetchProvider implements PageProvider {
  readonly name = 'fetch' as const;

  isAvailable(): boolean {
    return true;
  }

  async fetch(url: string, opts: ProviderFetchOptions): Promise<RawPage> {
    let res: SafeFetchResponse | undefined;
    // Some sites answer a request instantly and then leave the next one hanging (homzrealtor.com does this for roughly half of
    // requests, with any user agent). Two short attempts first, then one full-length attempt, so a flaky site does not fail the
    // audit and a genuinely slow page still gets its full timeout. The last attempt uses a browser user agent when allowed.
    const short = Math.min(opts.timeoutMs, SHORT_ATTEMPT_MS);
    const attempts = [short, short, opts.timeoutMs];
    let lastErr: unknown;
    for (let i = 0; i < attempts.length && !res; i++) {
      const last = i === attempts.length - 1;
      const browser = last && (await mayUseBrowserUa(url));
      try {
        res = await safeFetch(url, { timeoutMs: attempts[i]!, ...(browser ? { userAgent: BROWSER_USER_AGENT } : {}) });
        if (browser) markBrowserUaUsed(url);
      } catch (err) {
        lastErr = err;
        if (!(err instanceof FetchError) || err.kind !== 'timeout') throw err;
      }
    }
    if (!res) throw lastErr;
    if ([403, 429, 406].includes(res.status) && (await mayUseBrowserUa(url))) {
      const retry = await safeFetch(url, { timeoutMs: opts.timeoutMs, userAgent: BROWSER_USER_AGENT });
      if (retry.status < 400) {
        res = retry;
        markBrowserUaUsed(url);
      }
    }
    if (res.contentType && !HTML_TYPES.test(res.contentType) && res.status < 400) {
      throw new FetchError(`Non-HTML content type: ${res.contentType}`, false, 'content_type');
    }
    const xrt = res.headers['x-robots-tag'];
    return {
      html: res.body,
      finalUrl: res.finalUrl,
      statusCode: res.status,
      contentType: res.contentType,
      xRobotsTag: Array.isArray(xrt) ? xrt.join(', ') : (xrt ?? null),
      redirectChain: res.redirectChain,
    };
  }
}
