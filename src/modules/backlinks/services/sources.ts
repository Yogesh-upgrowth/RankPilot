import { load } from 'cheerio';
import { config } from '../../../config';
import { AppError, ServiceUnavailableError } from '../../../shared/errors';
import { logger } from '../../../shared/logger';
import { safeFetch } from '../../scraper/utils/safeHttp';
import { BacklinkDomain, BacklinkLink, DomainRank, type BacklinkSource } from '../models';
import { logRun, saveDomains, saveLinks, toDomain } from './core';

/** Replaceable in tests. */
export const sourceDeps = {
  fetch: (url: string, init?: RequestInit) => fetch(url, init),
  fetchPage: (url: string) => safeFetch(url, { timeoutMs: 15_000, maxBytes: 3 * 1024 * 1024, maxRedirects: 4 }),
};

// ------------------------------------------------------------------------------------------------ 1. Bing Webmaster Tools
const BING = 'https://ssl.bing.com/webmaster/api.svc/json';

async function bing<T>(method: string, params: Record<string, string>): Promise<T> {
  const key = config.backlinks.bingKey;
  if (!key) throw new ServiceUnavailableError('Set BING_WEBMASTER_API_KEY (Bing Webmaster Tools > Settings > API access).');
  const q = new URLSearchParams({ ...params, apikey: key });
  const res = await sourceDeps.fetch(`${BING}/${method}?${q}`, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(20_000) });
  const text = await res.text();
  let body: unknown = null;
  try {
    body = JSON.parse(text);
  } catch {
    /* not JSON */
  }
  if (!res.ok) {
    const msg = (body as { Message?: string } | null)?.Message;
    throw new AppError(502, 'BING_FAILED', `Bing Webmaster ${method} answered ${res.status}${msg ? ` (${msg})` : ''}`);
  }
  return ((body as { d?: unknown } | null)?.d ?? body) as T;
}

/**
 * Who links to our site, as Bing sees it: our pages with the most inbound links (GetLinkCounts), then the linking
 * pages and anchors of each (GetUrlLinks). Bounded so one run stays well inside Bing's daily quota.
 */
export async function syncBing(siteUrl: string, opts: { maxPages?: number; detailPages?: number } = {}) {
  const target = toDomain(siteUrl);
  if (!target) throw new AppError(400, 'BAD_SITE', 'siteUrl must be the site as verified in Bing Webmaster Tools, e.g. https://homzrealtor.com/');
  const maxPages = Math.min(50, opts.maxPages ?? 20);
  const detailPages = Math.min(5, opts.detailPages ?? 2);
  const counts: { Url: string; Count: number }[] = [];
  for (let page = 0; page < 5; page++) {
    const r = await bing<{ Links?: { Url?: string; Count?: number }[]; TotalPages?: number }>('GetLinkCounts', { siteUrl, page: String(page) });
    for (const l of r?.Links ?? []) if (l.Url) counts.push({ Url: l.Url, Count: Number(l.Count ?? 0) });
    if (!r?.TotalPages || page + 1 >= r.TotalPages) break;
  }
  counts.sort((a, b) => b.Count - a.Count);
  const rows: { sourceUrl: string; targetUrl: string; anchor: string | null }[] = [];
  for (const c of counts.slice(0, maxPages)) {
    for (let page = 0; page < detailPages; page++) {
      const r = await bing<{ Details?: { Url?: string; AnchorText?: string }[]; TotalPages?: number }>('GetUrlLinks', { siteUrl, link: c.Url, page: String(page) });
      for (const d of r?.Details ?? []) if (d.Url) rows.push({ sourceUrl: d.Url, targetUrl: c.Url, anchor: d.AnchorText ?? null });
      if (!r?.TotalPages || page + 1 >= r.TotalPages) break;
    }
  }
  const links = await saveLinks(target, 'bing', rows);
  const perDomain = new Map<string, number>();
  for (const r of rows) {
    const d = toDomain(r.sourceUrl);
    if (d && d !== target) perDomain.set(d, (perDomain.get(d) ?? 0) + 1);
  }
  const domains = await saveDomains(target, 'bing', [...perDomain].map(([refDomain, n]) => ({ refDomain, linkingPages: n })));
  const result = { target, pagesWithLinks: counts.length, pagesRead: Math.min(maxPages, counts.length), links, referringDomains: domains };
  await logRun('bing', target, { pagesWithLinks: counts.length, links, referringDomains: domains });
  return result;
}

// ------------------------------------------------------------------------------------------------ 2. CSV exports
/** A small RFC 4180 reader (quoted fields, doubled quotes, commas and newlines inside quotes, tabs or commas). */
export function parseCsv(text: string): string[][] {
  const src = text.replace(/^\uFEFF/, '');
  // a few lines, not just the first: some exports (Keyword Planner) start with a title line that has no separator
  const head = src.split(/\r?\n/, 6).join('\n');
  const sep = (head.match(/\t/g)?.length ?? 0) > (head.match(/,/g)?.length ?? 0) ? '\t' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]!;
    if (quoted) {
      if (ch === '"' && src[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"' && field === '') quoted = true;
    else if (ch === sep) {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      field = '';
      if (row.some((f) => f.trim())) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((f) => f.trim())) rows.push(row);
  return rows;
}

const COLS = {
  sourceUrl: /^(linking page|linking pages? url|source( url| page)?|referring page( url)?|from( url)?|url from|backlink( url)?|page url|referring url)$/,
  targetUrl: /(target( page| url)?|destination|to url|url to|linked page)/,
  anchor: /anchor/,
  domain: /^((linking|referring|source) (site|domain)s?|site|domain|ref(erring)? domain)$/,
  count: /^(linking pages|links|backlinks|incoming links|count|number of links)$/,
};

/**
 * Imports a backlinks export: Search Console (Links > Export: "Top linking sites" or "Latest links"), or any tool's
 * CSV with a linking-page or linking-site column. Page-level rows become links to re-check; site-level rows become
 * referring domains.
 */
export async function importCsv(body: { target: string; csv: string; source?: 'gsc' | 'csv' }) {
  const target = toDomain(body.target);
  if (!target) throw new AppError(400, 'BAD_TARGET', 'target must be a domain, e.g. homzrealtor.com');
  const source: BacklinkSource = body.source ?? 'csv';
  const rows = parseCsv(body.csv);
  if (rows.length < 2) throw new AppError(400, 'EMPTY_CSV', 'The file has no data rows.');
  const head = rows[0]!.map((h) => h.trim().toLowerCase().replace(/\s+/g, ' '));
  const col = (re: RegExp) => head.findIndex((h) => re.test(h));
  const c = { sourceUrl: col(COLS.sourceUrl), targetUrl: col(COLS.targetUrl), anchor: col(COLS.anchor), domain: col(COLS.domain), count: col(COLS.count) };
  // A lone URL column (e.g. GSC "Latest links": "Linking page, Last crawled") is the linking page.
  if (c.sourceUrl < 0 && c.domain < 0) {
    const firstUrl = rows[1]!.findIndex((v) => /^https?:\/\//i.test(v.trim()));
    if (firstUrl >= 0) c.sourceUrl = firstUrl;
  }
  if (c.sourceUrl < 0 && c.domain < 0) throw new AppError(400, 'UNKNOWN_COLUMNS', `No linking-page or linking-site column found (columns: ${head.join(', ').slice(0, 200)}).`);
  const data = rows.slice(1, 50_001);
  let links = 0;
  let domains = 0;
  if (c.sourceUrl >= 0) {
    links = await saveLinks(
      target,
      source,
      data.map((r) => ({ sourceUrl: (r[c.sourceUrl] ?? '').trim(), targetUrl: c.targetUrl >= 0 ? (r[c.targetUrl] ?? '').trim() || null : null, anchor: c.anchor >= 0 ? (r[c.anchor] ?? '').trim() || null : null })),
    );
    const per = new Map<string, number>();
    for (const r of data) {
      const d = toDomain((r[c.sourceUrl] ?? '').trim());
      if (d) per.set(d, (per.get(d) ?? 0) + 1);
    }
    domains = await saveDomains(target, source, [...per].map(([refDomain, n]) => ({ refDomain, linkingPages: n })));
  } else {
    const parsed = data
      .map((r) => ({ refDomain: toDomain(r[c.domain]) ?? '', linkingPages: c.count >= 0 ? Number(String(r[c.count] ?? '').replace(/[^\d]/g, '')) || null : null }))
      .filter((r) => r.refDomain);
    domains = await saveDomains(target, source, parsed);
  }
  await logRun(source, target, { rows: data.length, links, referringDomains: domains });
  return { target, source, rows: data.length, links, referringDomains: domains };
}

// ------------------------------------------------------------------------------------------------ 3. Common Crawl web graph
export interface CcRank {
  harmonicPos?: number | null;
  harmonicVal?: number | null;
  prPos?: number | null;
  prVal?: number | null;
}

/**
 * Results of scripts/backlinks/commoncrawl-refdomains.mjs (run by the monthly GitHub Action): for each target, the
 * domains that link to it in the Common Crawl web graph, with each domain's rank. Sent in parts; `finalize` drops the
 * rows of older releases once a release is complete.
 */
export async function importCommonCrawl(body: { release: string; totalDomains?: number | null; targets: { domain: string; rank?: CcRank | null; refDomains: ({ domain: string } & CcRank)[] }[]; finalize?: boolean }) {
  const out: { target: string; referringDomains: number }[] = [];
  const now = new Date();
  for (const t of body.targets) {
    const target = toDomain(t.domain);
    if (!target) continue;
    const refs = t.refDomains.map((r) => ({ ...r, domain: toDomain(r.domain) ?? '' })).filter((r) => r.domain && r.domain !== target);
    const n = await saveDomains(target, 'commoncrawl', refs.map((r) => ({ refDomain: r.domain })), body.release);
    const rankRows = [...(t.rank ? [{ domain: target, ...t.rank }] : []), ...refs].filter((r) => r.harmonicPos || r.prPos);
    const ops = rankRows.map((r) => ({
      updateOne: {
        filter: { domain: r.domain },
        update: { $set: { harmonicPos: r.harmonicPos ?? null, harmonicVal: r.harmonicVal ?? null, prPos: r.prPos ?? null, prVal: r.prVal ?? null, totalDomains: body.totalDomains ?? null, release: body.release, updatedAt: now } },
        upsert: true,
      },
    }));
    for (let i = 0; i < ops.length; i += 1000) await DomainRank.bulkWrite(ops.slice(i, i + 1000), { ordered: false });
    out.push({ target, referringDomains: n });
    if (body.finalize) await BacklinkDomain.deleteMany({ target, source: 'commoncrawl', release: { $ne: body.release } });
    await logRun('commoncrawl', target, { referringDomains: n, ranks: ops.length }, `release ${body.release}${body.finalize ? ' (complete)' : ''}`);
  }
  return { release: body.release, targets: out };
}

// ------------------------------------------------------------------------------------------------ 4. our own re-check
const REL_ORDER = ['sponsored', 'ugc', 'nofollow'] as const;

/** Reads a linking page and reports whether it still links to the target domain, how (rel) and with what words. */
export function findLink(html: string, pageUrl: string, target: string): { found: boolean; rel: string | null; anchor: string | null; href: string | null } {
  const $ = load(html);
  let best: { rel: string; anchor: string; href: string } | null = null;
  $('a[href]').each((_i, el) => {
    const raw = $(el).attr('href') ?? '';
    let href: URL;
    try {
      href = new URL(raw, pageUrl);
    } catch {
      return;
    }
    if (!/^https?:$/.test(href.protocol) || toDomain(href.hostname) !== target) return;
    const relAttr = ($(el).attr('rel') ?? '').toLowerCase().split(/\s+/);
    const rel = REL_ORDER.find((r) => relAttr.includes(r)) ?? 'follow';
    const anchor = $(el).text().replace(/\s+/g, ' ').trim() || ($(el).find('img').attr('alt') ?? '').trim();
    // a followed link counts for more than a nofollow one on the same page
    if (!best || (best.rel !== 'follow' && rel === 'follow')) best = { rel, anchor, href: href.toString() };
  });
  const b = best as { rel: string; anchor: string; href: string } | null;
  return b ? { found: true, rel: b.rel, anchor: b.anchor || null, href: b.href } : { found: false, rel: null, anchor: null, href: null };
}

/** Re-checks the linking pages we know of (least recently checked first), one fetch per page, within a small budget. */
export async function verifyLinks(opts: { target?: string; max?: number } = {}) {
  const max = Math.max(1, Math.min(opts.max ?? config.backlinks.verifyMax, 200));
  const target = opts.target ? toDomain(opts.target) : null;
  const found = (await BacklinkLink.find({ ...(target ? { target } : {}), status: { $in: ['unverified', 'live', 'error'] } })
    .sort({ checkedAt: 1 })
    .limit(max * 3)
    .lean()) as unknown as { target: string; sourceUrl: string }[];
  // a page known from two sources (say Search Console and Bing) is fetched once
  const seen = new Set<string>();
  const rows = found.filter((r) => !seen.has(`${r.target} ${r.sourceUrl}`) && seen.add(`${r.target} ${r.sourceUrl}`)).slice(0, max);
  const tally = { checked: 0, live: 0, gone: 0, error: 0 };
  for (const row of rows) {
    let set: Record<string, unknown>;
    try {
      const r = await sourceDeps.fetchPage(row.sourceUrl);
      if (r.status === 404 || r.status === 410) set = { status: 'gone', checkNote: `page answered ${r.status}` };
      else if (r.status >= 400) set = { status: 'error', checkNote: `page answered ${r.status}` };
      else {
        const f = findLink(r.body, r.finalUrl, row.target);
        set = f.found ? { status: 'live', rel: f.rel, ...(f.anchor ? { anchor: f.anchor.slice(0, 300) } : {}), checkNote: null } : { status: 'gone', checkNote: 'the page no longer links to us' };
      }
    } catch (e) {
      set = { status: 'error', checkNote: (e as Error).message.slice(0, 200) };
    }
    tally.checked++;
    tally[set.status as 'live' | 'gone' | 'error']++;
    await BacklinkLink.updateMany({ target: row.target, sourceUrl: row.sourceUrl, status: { $ne: 'gone' } }, { $set: { ...set, checkedAt: new Date() } });
  }
  if (tally.checked) await logRun('verify', target, tally);
  logger.info({ ...tally }, 'backlinks re-checked');
  return tally;
}
