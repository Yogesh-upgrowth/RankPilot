/**
 * Independent check of Agent 1's extracted evidence.
 *
 * For every report JSON in a directory this re-fetches the page by a DIFFERENT route than the scanner (Node's global fetch and
 * the jsdom parser, or Chrome's own DOM for pages that needed rendering, versus the scanner's SSRF-safe fetch and Cheerio) and
 * compares the facts that the rules depend on. A mismatch is not automatically an Agent 1 bug (pages change between requests),
 * but each one must be explained in docs/seo/agent-1-test-results.md.
 *
 *   npx tsx scripts/validate-extraction.ts <reports-dir> [--out file.json]
 */
import fs from 'node:fs';
import path from 'node:path';
import { JSDOM, VirtualConsole } from 'jsdom';
import { chromium } from 'playwright-core';
import type { SeoAuditReport } from '../src/modules/seo-auditor/types';

interface Facts {
  status: number | null;
  redirects: number;
  finalUrl: string;
  title: string | null;
  description: string | null;
  canonical: string | null;
  robotsMeta: string | null;
  xRobots: string | null;
  lang: string | null;
  h1: number;
  h2: number;
  anchorsWithHref: number;
  imgs: number;
  imgsNoAltAttr: number;
  jsonLdBlocks: number;
  jsonLdTypes: string[];
  words: number;
}

const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

function factsFromHtml(html: string, url: string): Omit<Facts, 'status' | 'redirects' | 'finalUrl' | 'xRobots'> {
  const dom = new JSDOM(html, { url, virtualConsole: new VirtualConsole() });
  const d = dom.window.document;
  const meta = (n: string) => d.querySelector(`meta[name="${n}" i]`)?.getAttribute('content') ?? null;
  const canon = [...d.querySelectorAll('link[rel]')].find((l) => (l.getAttribute('rel') ?? '').toLowerCase().split(/\s+/).includes('canonical'));
  const robots = [meta('robots'), meta('googlebot')].filter(Boolean).join(', ') || null;
  const types = new Set<string>();
  let blocks = 0;
  for (const s of d.querySelectorAll('script[type="application/ld+json"]')) {
    blocks++;
    try {
      const walk = (n: unknown) => {
        if (Array.isArray(n)) return n.forEach(walk);
        if (n && typeof n === 'object') {
          const t = (n as any)['@type'];
          for (const x of Array.isArray(t) ? t : t ? [t] : []) if (typeof x === 'string') types.add(x);
          Object.values(n as object).forEach(walk);
        }
      };
      walk(JSON.parse(s.textContent ?? ''));
    } catch {
      /* invalid JSON-LD: counted as a block, no types */
    }
  }
  d.querySelectorAll('script,style,noscript,template').forEach((e) => e.remove());
  const text = norm(d.body?.textContent);
  const imgs = [...d.querySelectorAll('img')];
  return {
    title: d.querySelector('title') ? norm(d.querySelector('title')!.textContent) : null,
    description: meta('description') === null ? null : norm(meta('description')),
    canonical: canon?.getAttribute('href') ? new URL(canon.getAttribute('href')!, url).toString() : null,
    robotsMeta: robots,
    lang: d.documentElement.getAttribute('lang'),
    h1: d.querySelectorAll('h1').length,
    h2: d.querySelectorAll('h2').length,
    anchorsWithHref: [...d.querySelectorAll('a[href]')].filter((a) => !/^(mailto|tel|sms):/i.test(a.getAttribute('href')!) && !(a.getAttribute('href')!.startsWith('#') && a.getAttribute('href')!.length > 1)).length,
    imgs: imgs.length,
    imgsNoAltAttr: imgs.filter((i) => !i.hasAttribute('alt')).length,
    jsonLdBlocks: blocks,
    jsonLdTypes: [...types].sort(),
    words: text ? text.split(' ').length : 0,
  };
}

async function plainFacts(url: string): Promise<Facts> {
  let current = url;
  let redirects = 0;
  let res: Response | null = null;
  for (let i = 0; i < 10; i++) {
    res = await fetch(current, { redirect: 'manual', headers: { 'user-agent': 'Mozilla/5.0 (RankPilot verification)', 'accept-language': 'en' } });
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      redirects++;
      current = new URL(res.headers.get('location')!, current).toString();
      continue;
    }
    break;
  }
  const html = await res!.text();
  return { status: res!.status, redirects, finalUrl: current, xRobots: res!.headers.get('x-robots-tag'), ...factsFromHtml(html, current) };
}

async function renderedFacts(url: string): Promise<Facts> {
  const exe = process.env.PLAYWRIGHT_EXECUTABLE_PATH;
  const browser = await chromium.launch(exe ? { executablePath: exe, headless: true } : { channel: 'chrome', headless: true });
  try {
    const page = await (await browser.newContext({ locale: 'en-US' })).newPage();
    const resp = await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 45000 });
    await page.waitForLoadState('networkidle', { timeout: 6000 }).catch(() => undefined);
    const html = await page.content();
    return { status: resp?.status() ?? null, redirects: -1, finalUrl: page.url(), xRobots: resp?.headers()['x-robots-tag'] ?? null, ...factsFromHtml(html, page.url()) };
  } finally {
    await browser.close();
  }
}

function compare(r: SeoAuditReport, f: Facts) {
  const x = r.extracted;
  const o = r.technicalObservations as any;
  const rows: { field: string; agent: unknown; independent: unknown; match: boolean }[] = [];
  const add = (field: string, agent: unknown, independent: unknown, eq: (a: any, b: any) => boolean = (a, b) => a === b) => rows.push({ field, agent, independent, match: eq(agent, independent) });
  add('HTTP status', r.overview.httpStatus, f.status);
  if (f.redirects >= 0) add('redirect hops', (o.redirectChain as unknown[]).length, f.redirects);
  add('final URL', r.overview.finalUrl.replace(/\/$/, ''), f.finalUrl.replace(/\/$/, ''));
  add('title', norm(x.seo.title), norm(f.title));
  add('meta description', x.seo.metaDescription === null ? null : norm(x.seo.metaDescription), f.description);
  add('canonical', x.seo.canonical, f.canonical, (a, b) => (a ?? '').replace(/\/$/, '') === (b ?? '').replace(/\/$/, ''));
  add('robots meta', x.seo.robots.raw, f.robotsMeta, (a, b) => (a ?? '').toLowerCase().replace(/\s/g, '') === (b ?? '').toLowerCase().replace(/\s/g, ''));
  add('X-Robots-Tag', o.xRobotsTag ?? null, f.xRobots);
  add('html lang', x.seo.lang, f.lang);
  add('H1 count', x.headings.counts.h1, f.h1);
  add('H2 count', x.headings.counts.h2, f.h2);
  add('anchors with href (±10%)', x.links.total, f.anchorsWithHref, (a, b) => Math.abs(a - b) <= Math.max(2, 0.1 * b));
  add('images (±10%)', x.images.total, f.imgs, (a, b) => Math.abs(a - b) <= Math.max(2, 0.1 * b));
  add('images without alt attribute (±2)', x.images.withoutAltAttribute, f.imgsNoAltAttr, (a, b) => Math.abs(a - b) <= 2);
  add('JSON-LD blocks', x.structuredData.jsonLdBlocks + x.structuredData.jsonLdParseErrors, f.jsonLdBlocks);
  add('JSON-LD types', [...x.structuredData.schemaTypes].sort().join(','), f.jsonLdTypes.join(','));
  return rows;
}

async function main() {
  const dir = path.resolve(process.argv[2] ?? 'tmp/audits');
  const outFile = process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : null;
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).sort();
  const all: Record<string, unknown> = {};
  for (const file of files) {
    const j = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    if (!j.overview) continue; // failed audit
    const r = j as SeoAuditReport;
    const rendered = !!(r.technicalObservations as any).renderedWithBrowser;
    let facts: Facts;
    try {
      facts = rendered ? await renderedFacts(r.overview.submittedUrl) : await plainFacts(r.overview.submittedUrl);
    } catch (err) {
      console.log(`\n## ${file}\n  independent fetch failed: ${(err as Error).message}`);
      all[file] = { error: (err as Error).message };
      continue;
    }
    const rows = compare(r, facts);
    const bad = rows.filter((x) => !x.match);
    console.log(`\n## ${file}  (${rendered ? 'rendered DOM via Chrome' : 'plain HTML via fetch+jsdom'}) — ${rows.length - bad.length}/${rows.length} fields match`);
    for (const b of bad) console.log(`  MISMATCH ${b.field}: agent=${JSON.stringify(b.agent)} independent=${JSON.stringify(b.independent)}`);
    all[file] = { rendered, matched: rows.length - bad.length, total: rows.length, mismatches: bad };
  }
  if (outFile) fs.writeFileSync(outFile, JSON.stringify(all, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
