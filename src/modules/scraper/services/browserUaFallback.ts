import { config } from '../../../config';
import { logger } from '../../../shared/logger';

export const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const TTL_MS = 5 * 60 * 1000;
const siteKey = (host: string) => host.toLowerCase().replace(/^www\./, '');

/** Hosts (www stripped) the connected Search Console account has verified. Replaceable in tests. */
export const uaFallbackDeps: { loadVerifiedHosts: () => Promise<string[]> } = {
  async loadVerifiedHosts() {
    const { getStatus, listProperties } = await import('../../search-console/services/gscService');
    const status = await getStatus();
    if (!status.connected) return [];
    const { sites } = await listProperties();
    return sites.map((s) => s.siteUrl).map(propertyHost).filter((h): h is string => !!h);
  },
};

/** `sc-domain:example.com` or a URL-prefix property to a bare host. */
export function propertyHost(siteUrl: string): string | null {
  try {
    if (siteUrl.startsWith('sc-domain:')) return siteKey(siteUrl.slice('sc-domain:'.length));
    return siteKey(new URL(siteUrl).hostname);
  } catch {
    return null;
  }
}

let cache: { at: number; hosts: Set<string> } | null = null;
export function resetUaFallbackCache(): void {
  cache = null;
}

async function verifiedHosts(): Promise<Set<string>> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.hosts;
  try {
    cache = { at: Date.now(), hosts: new Set(await uaFallbackDeps.loadVerifiedHosts()) };
  } catch (err) {
    logger.debug({ err: (err as Error).message }, 'could not read verified Search Console hosts; browser UA fallback disabled');
    cache = { at: Date.now() - TTL_MS + 30_000, hosts: new Set() }; // retry the lookup after 30s
  }
  return cache.hosts;
}

/** Whether a failed bot-UA fetch of this URL may be retried with a browser user agent. Never throws. */
export async function mayUseBrowserUa(url: string): Promise<boolean> {
  const mode = config.crawl.browserUaFallback;
  if (mode === 'off') return false;
  if (mode === 'all') return true;
  try {
    return (await verifiedHosts()).has(siteKey(new URL(url).hostname));
  } catch {
    return false;
  }
}

/** URLs whose page was read with the browser user agent (bounded), so the scan can say so in its limitations. */
const used = new Set<string>();
export function markBrowserUaUsed(url: string): void {
  if (used.size > 500) used.clear();
  used.add(url);
}
export function wasBrowserUaUsed(url: string): boolean {
  return used.has(url);
}
