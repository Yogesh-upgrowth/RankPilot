import { safeFetch } from '../../scraper/utils/safeHttp';

/** HTTP status of /favicon.ico on the page's host (headers only, SSRF-protected), or null when it could not be requested. */
export async function probeRootFavicon(pageUrl: string, timeoutMs: number): Promise<number | null> {
  try {
    const res = await safeFetch(new URL('/favicon.ico', pageUrl).toString(), { timeoutMs, statusOnly: true, maxRedirects: 3 });
    return res.status;
  } catch {
    return null;
  }
}
