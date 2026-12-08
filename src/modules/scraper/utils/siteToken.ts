import { config } from '../../../config';

/**
 * The header the website's own Vercel firewall rule checks ("If request header x-rankpilot-token equals the secret,
 * bypass"), so audits of your own site are not challenged or rate limited. See docs/ops/handoff-access.md.
 */
export const SITE_TOKEN_HEADER = 'x-rankpilot-token';

/** Replaceable in tests: the local test servers speak plain http. */
export const siteTokenDeps = { requireHttps: true };

/** Whether the URL is on one of the website's own hosts: exactly, or a subdomain of one (www.example.com for example.com). */
export function isOwnSiteHost(url: URL, hosts: readonly string[] = config.siteFetch.hosts): boolean {
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  return hosts.some((h) => host === h || host.endsWith(`.${h}`));
}

/**
 * The firewall token header for a request to this URL, or nothing. The token goes only to SITE_FETCH_HOSTS and only
 * over https: never to a competitor's page, a third-party service, or a redirect target on another host.
 */
export function siteTokenHeaders(u: string | URL): Record<string, string> {
  const token = config.siteFetch.token;
  if (!token) return {};
  let url: URL;
  try {
    url = typeof u === 'string' ? new URL(u) : u;
  } catch {
    return {};
  }
  if (siteTokenDeps.requireHttps && url.protocol !== 'https:') return {};
  return isOwnSiteHost(url) ? { [SITE_TOKEN_HEADER]: token } : {};
}

const MAX_REDIRECTS = 5;

/**
 * fetch() for a URL that may be on the website. When the token applies, redirects are followed by hand and the token is
 * worked out again for every hop, so a redirect to another host never carries it (fetch() keeps custom headers across
 * hosts). Without a token for this URL it is exactly fetchImpl(url, init).
 */
export async function fetchWithSiteToken(url: string, init: RequestInit = {}, fetchImpl: typeof fetch = fetch): Promise<Response> {
  if (!Object.keys(siteTokenHeaders(url)).length) return fetchImpl(url, init);
  let current = url;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
    const headers = new Headers(init.headers);
    headers.delete(SITE_TOKEN_HEADER);
    for (const [k, v] of Object.entries(siteTokenHeaders(current))) headers.set(k, v);
    const res = await fetchImpl(current, { ...init, headers, redirect: 'manual' });
    const location = res.status >= 300 && res.status < 400 ? res.headers.get('location') : null;
    if (!location) return res;
    await res.body?.cancel().catch(() => undefined);
    current = new URL(location, current).toString();
  }
  throw new Error(`Too many redirects (>${MAX_REDIRECTS})`);
}
