import fs from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { config } from '../../src/config';
import { FetchProvider } from '../../src/modules/scraper/providers/fetchProvider';
import { FirecrawlProvider } from '../../src/modules/scraper/providers/firecrawlProvider';
import { PlaywrightProvider } from '../../src/modules/scraper/providers/playwrightProvider';
import { ScrapeService } from '../../src/modules/scraper/services/scrapeService';
import { startTestSite, type TestSite } from '../test-sites/server';

const BROWSER = [process.env.PLAYWRIGHT_EXECUTABLE_PATH, 'C:/Program Files/Google/Chrome/Application/chrome.exe', 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', '/usr/bin/google-chrome', '/usr/bin/chromium']
  .filter((p): p is string => !!p)
  .find((p) => fs.existsSync(p));

// Skipped (not failed) when no Chromium-family browser is installed, so CI without a browser stays green.
describe.skipIf(!BROWSER)('Playwright fallback with a real browser', () => {
  let site: TestSite;
  const playwright = new PlaywrightProvider(() => true);
  const prev = { ...config.security, exe: config.extraction.playwrightExecutablePath };

  beforeAll(async () => {
    site = await startTestSite();
    config.security.allowPrivateNetworks = true;
    (config.extraction as any).playwrightExecutablePath = BROWSER;
  });
  afterAll(async () => {
    config.security.allowPrivateNetworks = prev.allowPrivateNetworks;
    (config.extraction as any).playwrightExecutablePath = prev.exe;
    await playwright.close();
    await site.close();
  });

  it('fetch provider alone sees an empty shell; fallback renders the JS content and records the provider', async () => {
    const service = new ScrapeService({ fetch: new FetchProvider(), playwright, firecrawl: new FirecrawlProvider({ apiKey: undefined, enabled: () => false }) });
    const r = await service.scrape(`${site.baseUrl}/spa`, { timeoutMs: 20000 });

    expect(r.providerTrail[0]).toMatchObject({ provider: 'fetch', success: true });
    expect(r.providerTrail[0].reason).toMatch(/js_dependent/);
    expect(r.provider).toBe('playwright');
    expect(r.status).toBe('good');
    expect(r.page.seo.title).toBe('Client Rendered Page About Search Optimization');
    expect(r.page.headings.items[0].text).toBe('Client Rendered Heading');
    expect(r.page.content.article.wordCount).toBeGreaterThan(60);
    expect(r.estimatedCredits).toBe(0); // Playwright has no API credits
    expect(r.providerTrail.find((t) => t.provider === 'firecrawl')).toMatchObject({ attempted: false });
  }, 60000);
});

describe('Playwright browser discovery', () => {
  const prevExe = config.extraction.playwrightExecutablePath;
  const prevPrivate = config.security.allowPrivateNetworks;
  afterAll(() => {
    (config.extraction as any).playwrightExecutablePath = prevExe;
    config.security.allowPrivateNetworks = prevPrivate;
  });

  it('a bad explicit browser path fails with an actionable message, and is not relaunched for every page', async () => {
    (config.extraction as any).playwrightExecutablePath = 'C:/definitely/not/a/browser.exe';
    config.security.allowPrivateNetworks = true;
    const p = new PlaywrightProvider(() => true);
    await expect(p.fetch('http://127.0.0.1:9/', { timeoutMs: 3000 })).rejects.toThrow(/PLAYWRIGHT_EXECUTABLE_PATH|no usable browser/);
    const t = Date.now();
    await expect(p.fetch('http://127.0.0.1:9/', { timeoutMs: 3000 })).rejects.toThrow(/browser unavailable/);
    expect(Date.now() - t).toBeLessThan(500); // cached failure: no second launch attempt
    await p.close();
  });

  // Without PLAYWRIGHT_EXECUTABLE_PATH it must find a browser itself (managed Chromium, else installed Chrome/Edge).
  it.skipIf(!BROWSER)('finds an installed browser without PLAYWRIGHT_EXECUTABLE_PATH', async () => {
    (config.extraction as any).playwrightExecutablePath = undefined;
    config.security.allowPrivateNetworks = true;
    const site = await startTestSite();
    const p = new PlaywrightProvider(() => true);
    try {
      const raw = await p.fetch(`${site.baseUrl}/spa`, { timeoutMs: 20000 });
      expect(raw.html).toMatch(/Client Rendered Heading/);
    } finally {
      await p.close();
      await site.close();
    }
  }, 60000);
});
