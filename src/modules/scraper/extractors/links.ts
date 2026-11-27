import type { CheerioAPI } from 'cheerio';
import type { LinkData, LinksData } from '../types';
import { isSameSite, normalizeWhitespace, parseHttpUrl } from '../utils/url';

const SKIP_SCHEMES = /^(mailto|tel|sms|whatsapp|geo|data|blob):/i;

export function extractLinks($: CheerioAPI, base: string, pageUrl: string): LinksData {
  const rootHost = new URL(pageUrl).hostname;
  const items: LinkData[] = [];

  $('a[href]').each((_, el) => {
    const $el = $(el);
    const raw = ($el.attr('href') ?? '').trim();
    if (SKIP_SCHEMES.test(raw)) return;
    // same-page fragment links (#section) are navigation aids, not crawlable links
    if (raw.startsWith('#') && raw.length > 1) return;

    const anchorText =
      normalizeWhitespace($el.text()) ||
      normalizeWhitespace($el.find('img[alt]').first().attr('alt') ?? '') ||
      normalizeWhitespace($el.attr('aria-label') ?? $el.attr('title') ?? '');
    const rel = ($el.attr('rel') ?? '').toLowerCase().split(/\s+/).filter(Boolean);

    let brokenReason: string | null = null;
    let href = raw;
    if (raw === '' || raw === '#') brokenReason = 'empty or placeholder href';
    else if (/^javascript:/i.test(raw)) brokenReason = 'javascript: pseudo-link';
    else {
      const u = parseHttpUrl(raw, base);
      if (!u) brokenReason = 'malformed or unsupported URL';
      else href = u.toString();
    }

    items.push({
      href,
      anchorText,
      isInternal: brokenReason ? false : isSameSite(href, rootHost),
      target: $el.attr('target') ?? null,
      rel,
      isNofollow: rel.includes('nofollow'),
      brokenCandidate: brokenReason !== null,
      brokenReason,
    });
  });

  const valid = items.filter((l) => !l.brokenCandidate);
  return {
    items,
    internalCount: valid.filter((l) => l.isInternal).length,
    externalCount: valid.filter((l) => !l.isInternal).length,
    nofollowCount: items.filter((l) => l.isNofollow).length,
    brokenCandidateCount: items.filter((l) => l.brokenCandidate).length,
  };
}
