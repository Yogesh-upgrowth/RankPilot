import { load } from 'cheerio';
import { extractPage } from '../../scraper/extractors';
import { safeFetch } from '../../scraper/utils/safeHttp';
import type { MobileParityEvidence, MobileParityDifference } from '../types';

/**
 * A generic smartphone browser identity. It deliberately does not claim to be Googlebot: this tool does not impersonate Google, so a
 * site that serves Googlebot something special would not be caught (that is the cloaking check, which stays manual).
 */
export const MOBILE_USER_AGENT = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36';

const MIN_WORDS = 25; // below this the HTML is an app shell and a word comparison says nothing
const SHORTFALL = 0.8; // mobile may hold up to 20% fewer words / links before it is reported

interface Signals {
  title: string | null;
  description: string | null;
  canonical: string | null;
  h1: string | null;
  noindex: boolean;
  words: number;
  internalLinks: number;
  schemaTypes: string[];
  jsonLdBlocks: number;
}

const norm = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim() || null;

function signalsOf(html: string, url: string, xRobots: string | null): Signals {
  const $ = load(html);
  const page = extractPage({ html, requestedUrl: url, finalUrl: url, statusCode: 200, contentType: 'text/html', xRobotsTag: xRobots, redirectChain: [] });
  const robots = `${$('meta[name="robots" i]').attr('content') ?? ''} ${$('meta[name="googlebot" i]').attr('content') ?? ''} ${xRobots ?? ''}`.toLowerCase();
  return {
    title: norm($('head > title').first().text()),
    description: norm($('meta[name="description" i]').first().attr('content')),
    canonical: norm($('link[rel~="canonical" i]').first().attr('href')),
    h1: norm($('h1').first().text()),
    noindex: /(^|[\s,])(noindex|none)([\s,]|$)/.test(robots),
    words: page.content.article.wordCount,
    internalLinks: page.links.internalCount,
    schemaTypes: [...page.structuredData.schemaTypes].sort(),
    jsonLdBlocks: page.structuredData.jsonLd.length,
  };
}

/** Compares what the same URL returned to a desktop and to a smartphone user agent. Pure: no network. */
export function compareVersions(desktopHtml: string, mobileHtml: string, url: string, headers: { desktopXRobots?: string | null; mobileXRobots?: string | null } = {}): { differences: MobileParityDifference[]; comparedWords: boolean } {
  const d = signalsOf(desktopHtml, url, headers.desktopXRobots ?? null);
  const m = signalsOf(mobileHtml, url, headers.mobileXRobots ?? null);
  const out: MobileParityDifference[] = [];
  const text = (field: string, label: string, a: string | null, b: string | null) => {
    if (a !== b) out.push({ field, label, desktop: a, mobile: b, severity: 'notable' });
  };

  if (m.noindex && !d.noindex) out.push({ field: 'noindex', label: 'noindex directive', desktop: 'indexable', mobile: 'noindex', severity: 'critical' });
  text('title', 'Title', d.title, m.title);
  text('description', 'Meta description', d.description, m.description);
  text('canonical', 'Canonical', d.canonical, m.canonical);
  text('h1', 'Main heading (H1)', d.h1, m.h1);

  const comparedWords = d.words >= MIN_WORDS && m.words >= 0;
  if (comparedWords && m.words < d.words * SHORTFALL) out.push({ field: 'content', label: 'Words of main content', desktop: d.words, mobile: m.words, severity: 'notable' });
  if (d.internalLinks >= 5 && m.internalLinks < d.internalLinks * SHORTFALL) out.push({ field: 'links', label: 'Internal links', desktop: d.internalLinks, mobile: m.internalLinks, severity: 'notable' });
  if (d.schemaTypes.join('|') !== m.schemaTypes.join('|') || d.jsonLdBlocks !== m.jsonLdBlocks) {
    out.push({ field: 'structured_data', label: 'Structured data', desktop: `${d.jsonLdBlocks} block(s): ${d.schemaTypes.join(', ') || 'none'}`, mobile: `${m.jsonLdBlocks} block(s): ${m.schemaTypes.join(', ') || 'none'}`, severity: 'notable' });
  }
  return { differences: out, comparedWords };
}

/**
 * Google indexes the mobile version of a page, so content, metadata and structured data that exist only on desktop are not used.
 * Fetches the page once with a smartphone user agent and compares it with the first (desktop) request. This sees only what the
 * server sends; content hidden or removed by CSS or JavaScript on a phone is not detected.
 */
export async function checkMobileParity(url: string, desktop: { html: string; status: number; xRobotsTag: string | null }, timeoutMs: number): Promise<MobileParityEvidence> {
  const base = { mobileUserAgent: MOBILE_USER_AGENT, desktopStatus: desktop.status };
  let separateMobileUrl: string | null = null;
  try {
    const hint = load(desktop.html)('link[rel~="alternate" i][media]').toArray().map((el) => (load(desktop.html)(el).attr('href') ?? '').trim()).find(Boolean);
    if (hint) separateMobileUrl = new URL(hint, url).toString();
  } catch {
    /* ignore a malformed alternate */
  }
  try {
    const res = await safeFetch(url, { timeoutMs, maxBytes: 2_000_000, maxRedirects: 5, userAgent: MOBILE_USER_AGENT });
    const xr = (Array.isArray(res.headers['x-robots-tag']) ? res.headers['x-robots-tag'].join(', ') : res.headers['x-robots-tag']) ?? null;
    const sameHost = (() => {
      try {
        return new URL(res.finalUrl).hostname.replace(/^www\./, '') === new URL(url).hostname.replace(/^www\./, '');
      } catch {
        return true;
      }
    })();
    if (res.status >= 400) {
      return { ...base, status: 'compared', mobileStatus: res.status, mobileFinalUrl: res.finalUrl, separateMobileUrl, comparedWords: false, differences: [{ field: 'status', label: 'HTTP status', desktop: desktop.status, mobile: res.status, severity: 'critical' }] };
    }
    if (!/html/i.test(res.contentType ?? 'html')) return { ...base, status: 'unavailable', mobileStatus: res.status, mobileFinalUrl: res.finalUrl, separateMobileUrl, comparedWords: false, differences: [], note: `The smartphone request returned ${res.contentType}, not HTML.` };
    const { differences, comparedWords } = compareVersions(desktop.html, res.body, url, { desktopXRobots: desktop.xRobotsTag, mobileXRobots: xr });
    if (!sameHost) separateMobileUrl = res.finalUrl;
    return { ...base, status: 'compared', mobileStatus: res.status, mobileFinalUrl: res.finalUrl, separateMobileUrl, comparedWords, differences };
  } catch (err) {
    return { ...base, status: 'unavailable', mobileStatus: null, mobileFinalUrl: null, separateMobileUrl, comparedWords: false, differences: [], note: `The smartphone request failed (${(err as Error).message.slice(0, 80)}).` };
  }
}
