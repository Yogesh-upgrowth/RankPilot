import { createHash } from 'node:crypto';

const TRACKING_PARAMS = /^(utm_.+|gclid|fbclid|msclkid|mc_cid|mc_eid|_ga|yclid)$/i;

/** Parses a URL, resolving against an optional base. Returns null if invalid or non-http(s). */
export function parseHttpUrl(input: string, base?: string): URL | null {
  try {
    const u = new URL(input.trim(), base);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return null;
    return u;
  } catch {
    return null;
  }
}

/**
 * Canonical form used for deduplication: no fragment, lowercase host, default port removed,
 * tracking params dropped, remaining params sorted, trailing slash removed (except root).
 */
export function normalizeUrl(input: string, base?: string): string | null {
  const u = parseHttpUrl(input, base);
  if (!u) return null;
  u.hash = '';
  if ((u.protocol === 'http:' && u.port === '80') || (u.protocol === 'https:' && u.port === '443')) u.port = '';
  const params = [...u.searchParams.entries()].filter(([k]) => !TRACKING_PARAMS.test(k));
  params.sort(([a], [b]) => a.localeCompare(b));
  u.search = '';
  for (const [k, v] of params) u.searchParams.append(k, v);
  if (u.pathname.length > 1 && u.pathname.endsWith('/')) u.pathname = u.pathname.replace(/\/+$/, '') || '/';
  return u.toString();
}

export function hostOf(url: string): string | null {
  return parseHttpUrl(url)?.hostname.toLowerCase() ?? null;
}

const stripWww = (h: string) => h.replace(/^www\./, '');

/** Same registrable-ish host: ignores a leading "www." (optionally accepts any subdomain). */
export function isSameSite(url: string, rootHost: string, includeSubdomains = false): boolean {
  const host = hostOf(url);
  if (!host) return false;
  const a = stripWww(host);
  const b = stripWww(rootHost.toLowerCase());
  if (a === b) return true;
  return includeSubdomains && a.endsWith(`.${b}`);
}

export function sha256(text: string): string {
  return createHash('sha256').update(text).digest('hex');
}

export function countWords(text: string): number {
  const t = text.trim();
  return t ? t.split(/\s+/).length : 0;
}

export function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

const NON_HTML_EXT = /\.(jpe?g|png|gif|webp|avif|svg|ico|pdf|zip|gz|rar|mp[34]|mov|avi|woff2?|ttf|eot|css|js|json|xml|docx?|xlsx?|pptx?)$/i;

export function looksLikeNonHtmlResource(url: string): boolean {
  const u = parseHttpUrl(url);
  return !!u && NON_HTML_EXT.test(u.pathname);
}
