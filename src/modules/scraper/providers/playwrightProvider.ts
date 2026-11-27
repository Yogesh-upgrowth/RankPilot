import { config } from '../../../config';
import { FetchError } from '../../../shared/errors';
import { logger } from '../../../shared/logger';
import { assertSafeUrl } from '../utils/ssrf';
import type { PageProvider, ProviderFetchOptions, RawPage } from './types';

/**
 * Provider 3 (fallback only): headless Chromium for JavaScript-rendered pages.
 * Every browser sub-request is re-checked against the SSRF policy. Note: unlike the fetch provider this check is
 * not pinned to the connecting IP, so DNS rebinding inside the browser is only mitigated, not eliminated.
 * Run the worker in a network-isolated environment in production.
 */
export class PlaywrightProvider implements PageProvider {
  readonly name = 'playwright' as const;
  private browserPromise: Promise<any> | null = null;
  /** After a failed launch, do not retry for this long: a missing browser must not cost a launch attempt per page. */
  private unavailableUntil = 0;
  private lastLaunchError = '';
  static readonly RETRY_AFTER_FAILED_LAUNCH_MS = 60_000;

  constructor(private readonly enabled: () => boolean = () => config.extraction.enablePlaywright) {}

  isAvailable(): boolean {
    return this.enabled();
  }

  /**
   * Launch order: an explicit PLAYWRIGHT_EXECUTABLE_PATH, then playwright's managed Chromium, then an installed
   * Google Chrome or Microsoft Edge (via playwright channels), so a machine with a normal browser works without
   * `playwright install`. All failures are summarised in one actionable message.
   */
  private async launch() {
    const { chromium } = await import('playwright-core');
    const base = { headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] };
    const explicit = config.extraction.playwrightExecutablePath;
    const attempts: { label: string; opts: Record<string, unknown> }[] = explicit
      ? [{ label: `PLAYWRIGHT_EXECUTABLE_PATH (${explicit})`, opts: { ...base, executablePath: explicit } }]
      : [
          { label: 'playwright managed Chromium', opts: base },
          { label: 'installed Google Chrome', opts: { ...base, channel: 'chrome' } },
          { label: 'installed Microsoft Edge', opts: { ...base, channel: 'msedge' } },
        ];
    const errors: string[] = [];
    for (const a of attempts) {
      try {
        const b = await chromium.launch(a.opts);
        if (errors.length) logger.info({ using: a.label }, 'Playwright using an alternative browser');
        return b;
      } catch (err) {
        errors.push(`${a.label}: ${String((err as Error).message).split(/\r?\n/)[0]}`);
      }
    }
    throw new Error(
      `no usable browser (${errors.join('; ')}). Install one with "npx playwright install chromium", install Chrome/Edge, or set PLAYWRIGHT_EXECUTABLE_PATH.`,
    );
  }

  private async browser() {
    if (Date.now() < this.unavailableUntil) {
      throw new FetchError(`Playwright browser unavailable: ${this.lastLaunchError}`, false, 'network');
    }
    if (!this.browserPromise) {
      this.browserPromise = this.launch().catch((err) => {
        this.browserPromise = null;
        this.lastLaunchError = err.message;
        this.unavailableUntil = Date.now() + PlaywrightProvider.RETRY_AFTER_FAILED_LAUNCH_MS;
        logger.warn({ err: err.message }, 'Playwright browser could not be launched; JS rendering fallback is unavailable');
        throw new FetchError(`Playwright browser unavailable: ${err.message}`, false, 'network');
      });
    }
    return this.browserPromise;
  }

  /**
   * Hard deadline around the whole render. page.goto has its own timeout, but page.content(), context.close() and a frozen
   * renderer do not, so without this one unresponsive page could hang a crawl or an audit forever.
   */
  async fetch(url: string, opts: ProviderFetchOptions): Promise<RawPage> {
    let timer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new FetchError(`Playwright did not finish rendering within ${Math.round((opts.timeoutMs + 20000) / 1000)}s`, true, 'timeout')), opts.timeoutMs + 20000);
    });
    try {
      return await Promise.race([this.render(url, opts), deadline]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  private async render(url: string, opts: ProviderFetchOptions): Promise<RawPage> {
    await assertSafeUrl(url);
    const browser = await this.browser();
    const context = await browser.newContext({ userAgent: config.crawl.userAgent, javaScriptEnabled: true });
    try {
      const page = await context.newPage();
      await page.route('**/*', async (route: any) => {
        const req = route.request();
        if (['image', 'media', 'font'].includes(req.resourceType())) return route.abort();
        try {
          await assertSafeUrl(req.url());
          return route.continue();
        } catch {
          return route.abort();
        }
      });
      const response = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: opts.timeoutMs });
      // Best effort only: pages with ads/analytics never go network-idle, so a miss here is not a failure.
      await page.waitForLoadState('networkidle', { timeout: Math.min(5000, opts.timeoutMs) }).catch(() => undefined);
      const html: string = await page.content();
      const finalUrl: string = page.url();
      await assertSafeUrl(finalUrl);
      const headers = response?.headers() ?? {};
      return {
        html,
        finalUrl,
        statusCode: response?.status() ?? 200,
        contentType: headers['content-type'] ?? 'text/html',
        xRobotsTag: headers['x-robots-tag'] ?? null,
        redirectChain: [],
      };
    } catch (err: any) {
      const timeout = /timeout/i.test(err?.message ?? '');
      throw new FetchError(`Playwright failed: ${err?.message ?? err}`, timeout, timeout ? 'timeout' : 'network');
    } finally {
      await context.close().catch(() => undefined);
    }
  }

  async close(): Promise<void> {
    if (this.browserPromise) {
      const b = await this.browserPromise.catch(() => null);
      await b?.close().catch((err: Error) => logger.warn({ err: err.message }, 'Playwright close failed'));
      this.browserPromise = null;
    }
  }
}
