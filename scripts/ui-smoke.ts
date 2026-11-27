/**
 * Drives the real Agent 1 UI (/audit) in headless Chrome against an in-process server and a real URL, and reports what a user
 * would see: the progress stages, the results dashboard, a finding expanded, and the history list. Fails (exit 1) on console
 * errors, a missing section, or an unrendered result. Starts and stops its own server; nothing is left running.
 *
 *   npx tsx scripts/ui-smoke.ts [url] [screenshot-prefix]
 *
 * Uses a throwaway database (AUDIT_SCRIPT_DB, default rankpilot_ui_smoke). Needs Chrome/Edge or PLAYWRIGHT_EXECUTABLE_PATH.
 */
import type { AddressInfo } from 'node:net';
import mongoose from 'mongoose';
import { chromium } from 'playwright-core';
import { createApp } from '../src/app';
import { config } from '../src/config';
import { services } from '../src/modules/scraper/services/container';
import { auditQueue } from '../src/modules/seo-auditor/services/auditService';
import { siteIdle } from '../src/modules/seo-auditor/services/siteAuditService';
import { startTestSite } from '../tests/test-sites/server';

async function main() {
  const target = process.argv[2] ?? 'https://example.com/';
  const prefix = process.argv[3] ?? 'tmp/ui-smoke';
  const uri = config.mongoUri.replace(/\/[^/?]*(\?|$)/, `/${process.env.AUDIT_SCRIPT_DB ?? 'rankpilot_ui_smoke'}$1`);
  await mongoose.connect(uri);
  const server = createApp().listen(0);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const exe = process.env.PLAYWRIGHT_EXECUTABLE_PATH;
  const browser = await chromium.launch(exe ? { executablePath: exe, headless: true } : { channel: 'chrome', headless: true });
  const problems: string[] = [];
  try {
    const ctx = await browser.newContext({ viewport: { width: 1180, height: 900 } });
    const page = await ctx.newPage();
    page.on('console', (m) => m.type() === 'error' && problems.push(`console error: ${m.text()}`));
    page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
    page.on('requestfailed', (r) => problems.push(`request failed: ${r.url()}`));

    await page.goto(`${base}/audit/`, { waitUntil: 'domcontentloaded' });
    await page.fill('#url', target);
    await page.fill('#keyword', 'example domain');
    await page.click('#go');
    // progress must become visible and show real stage entries
    await page.waitForSelector('#progress:not([hidden])', { timeout: 10000 });
    const stagesSeen = new Set<string>();
    const deadline = Date.now() + 120000;
    while (Date.now() < deadline) {
      const states = await page.$$eval('#stages li', (lis) => lis.map((li) => `${li.className}|${li.textContent}`));
      states.forEach((s) => stagesSeen.add(s));
      if (await page.$('#results:not([hidden]) .score')) break;
      if (await page.$eval('#progress-error', (e) => !!e.textContent)) break;
      await page.waitForTimeout(250);
    }
    const err = await page.$eval('#progress-error', (e) => e.textContent ?? '');
    if (err) problems.push(`audit error shown: ${err}`);
    const stageLabels = await page.$$eval('#stages li', (lis) => lis.map((li) => li.textContent?.trim()));
    console.log('stages:', stageLabels.length, '| distinct stage states observed while polling:', stagesSeen.size);
    if (stageLabels.length !== 8) problems.push(`expected 8 stages, saw ${stageLabels.length}`);

    try {
      await page.waitForSelector('#results:not([hidden]) .score', { timeout: 20000 });
    } catch (e) {
      // show what the page looked like, so a failure is diagnosable
      const state = await page.evaluate(() => ({
        resultsHidden: (document.getElementById('results') as HTMLElement | null)?.hidden,
        progressError: document.getElementById('progress-error')?.textContent,
        formError: document.getElementById('form-error')?.textContent,
        stages: [...document.querySelectorAll('#stages li')].map((li) => `${li.className}: ${li.textContent}`),
        dash: document.getElementById('dash')?.childElementCount,
      }));
      console.error('results did not render. page state:', JSON.stringify(state, null, 1));
      console.error('collected problems:', problems);
      await page.screenshot({ path: `${prefix}-failure.png`, fullPage: true });
      throw e;
    }
    const scores = await page.$$eval('#results .score', (els) => els.map((e) => e.textContent?.replace(/\s+/g, ' ').trim()));
    console.log('scores:', scores);
    const chips = await page.$$eval('#results .chip', (els) => els.map((e) => e.textContent));
    console.log('chips:', chips);
    const cats = await page.$$eval('#results tbody tr td:first-child', (els) => els.map((e) => e.textContent));
    console.log('categories:', cats);
    if (cats.length < 8) problems.push(`expected 8 category rows, saw ${cats.length}`);

    // expand the first finding and read its details
    const tabs = await page.$$('.tab');
    if (tabs[2]) await tabs[2].click(); // warnings
    const first = await page.$('.finding summary');
    if (first) {
      await first.click();
      const detail = await page.$eval('.finding[open] .body', (e) => e.textContent?.replace(/\s+/g, ' ').slice(0, 260));
      console.log('first finding expanded:', detail);
      const links = await page.$$eval('.finding[open] a', (as) => as.map((a) => a.getAttribute('href')));
      console.log('source links in open finding:', links);
      if (links.some((l) => !/^https:\/\/developers\.google\.com\//.test(l ?? ''))) problems.push('a non-Google link was rendered');
    } else problems.push('no findings to expand');

    await page.screenshot({ path: `${prefix}-dashboard.png`, fullPage: true });
    await page.click('#hist-refresh');
    await page.waitForSelector('#history table tbody tr', { timeout: 10000 });
    const history = await page.$$eval('#history tbody tr', (rows) => rows.map((r) => r.textContent?.replace(/\s+/g, ' ').trim()));
    console.log('history rows:', history.length, history[0]);
    if (!history.length) problems.push('history is empty');

    // reopen from history (a link, deep-linkable via the hash)
    await page.click('#history .hist-link');
    await page.waitForSelector('#results:not([hidden]) .score', { timeout: 15000 });
    console.log('re-opened from history, url hash:', await page.evaluate(() => location.hash));

    // mobile layout: no horizontal scroll
    // ---- site-sample mode against a local site with a sitemap
    const local = await startTestSite();
    config.security.allowPrivateNetworks = true;
    config.security.allowedPorts.push(Number(new URL(local.baseUrl).port));
    await page.setViewportSize({ width: 1180, height: 900 });
    await page.goto(`${base}/audit/`, { waitUntil: 'domcontentloaded' });
    await page.fill('#url', `${local.baseUrl}/standard`);
    await page.check('input[name="scope"][value="site"]');
    await page.selectOption('#pages', '3');
    await page.click('#go');
    await page.waitForSelector('#site-progress:not([hidden]) .pg', { timeout: 20000 });
    console.log('site progress rows while running/after:', await page.$$eval('#site-progress .pg', (r) => r.length));
    await page.waitForSelector('#results:not([hidden]) .score', { timeout: 90000 });
    const siteScores = await page.$$eval('#results .score', (els) => els.map((e) => e.textContent?.replace(/\s+/g, ' ').trim()));
    console.log('site scores:', siteScores);
    const siteRows = await page.$$eval('#results tbody tr', (rows) => rows.map((r) => r.textContent?.replace(/\s+/g, ' ').trim().slice(0, 90)));
    console.log('site page rows:', siteRows.length);
    if (siteScores.length < 4 || siteRows.length < 3) problems.push(`site dashboard incomplete (scores ${siteScores.length}, rows ${siteRows.length})`);
    await page.screenshot({ path: `${prefix}-site.png`, fullPage: true });
    await page.click('#results tbody tr .hist-link');
    await page.waitForSelector('#results .back', { timeout: 20000 });
    await page.click('#results .back');
    await page.waitForSelector('#results .score', { timeout: 5000 });
    console.log('opened a page from the site summary and came back');
    await siteIdle();
    await local.close();

    await page.setViewportSize({ width: 390, height: 800 });
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    console.log('horizontal overflow at 390px:', overflow, 'px');
    if (overflow > 4) problems.push(`horizontal scroll at phone width (${overflow}px)`);
    await page.screenshot({ path: `${prefix}-mobile.png`, fullPage: false });
  } finally {
    await browser.close();
    await auditQueue.idle();
    await services.scrape.close().catch(() => undefined);
    await new Promise<void>((r) => server.close(() => r()));
    await mongoose.connection.dropDatabase().catch(() => undefined);
    await mongoose.disconnect();
  }
  if (problems.length) {
    console.error('\nUI SMOKE FAILED:\n - ' + problems.join('\n - '));
    process.exit(1);
  }
  console.log('\nUI smoke passed.');
  process.exit(0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
