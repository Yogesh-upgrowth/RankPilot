/**
 * Telling search engines about changed pages after a campaign is published: Search Console (resubmit the sitemaps, so
 * Google reads them again) and IndexNow (Bing, Yandex, Seznam, Naver and others share one ping). Both are free. Each
 * returns what happened in plain words; neither throws for a missing setting.
 */
import { config } from '../../config';
import { INDEXNOW_FILE, INDEXNOW_KEY } from '../../shared/indexNow';
import { canWrite } from '../search-console/client/googleClient';
import { GscConnection } from '../search-console/models';
import * as gsc from '../search-console/services/gscService';

export interface StepResult {
  /** waiting: it happens by itself once the pull request is merged and the pages show the change */
  status: 'done' | 'skipped' | 'failed' | 'waiting';
  detail: string;
}

const API = 'https://searchconsole.googleapis.com/webmasters/v3';

export const notifyDeps = {
  fetch: (url: string, init: RequestInit) => fetch(url, { ...init, signal: AbortSignal.timeout(20_000) }),
  accessToken: () => gsc.getAccessToken(),
  grantedScope: async (): Promise<string | null> => ((await GscConnection.findOne({ key: 'default' }).lean()) as { scope?: string } | null)?.scope ?? null,
};

/** Resubmits every sitemap Search Console knows for the property. Needs the write scope (handoff task 4). */
export async function resubmitSitemaps(siteUrl: string): Promise<StepResult> {
  const scope = await notifyDeps.grantedScope().catch(() => null);
  if (!canWrite(scope)) {
    return {
      status: 'skipped',
      detail: 'Search Console was connected read-only. Set SEARCH_CONSOLE_WRITE=true, add the "webmasters" scope to the Google sign-in app (handoff task 4) and connect Search Console again; then RankPilot can resubmit the sitemaps.',
    };
  }
  let token: string;
  try {
    token = await notifyDeps.accessToken();
  } catch (e) {
    return { status: 'failed', detail: `Search Console sign-in failed: ${(e as Error).message}` };
  }
  const site = encodeURIComponent(siteUrl);
  const list = await notifyDeps.fetch(`${API}/sites/${site}/sitemaps`, { headers: { authorization: `Bearer ${token}` } });
  if (!list.ok) return { status: 'failed', detail: `Search Console would not list the sitemaps (HTTP ${list.status}).` };
  const paths = (((await list.json().catch(() => ({}))) as { sitemap?: { path?: string }[] }).sitemap ?? []).map((s) => s.path).filter((p): p is string => !!p);
  if (!paths.length) return { status: 'skipped', detail: 'Search Console lists no sitemap for this property. Add one in Search Console > Sitemaps first.' };
  const done: string[] = [];
  const failed: string[] = [];
  for (const p of paths.slice(0, 20)) {
    const r = await notifyDeps.fetch(`${API}/sites/${site}/sitemaps/${encodeURIComponent(p)}`, { method: 'PUT', headers: { authorization: `Bearer ${token}` } });
    (r.ok ? done : failed).push(`${p}${r.ok ? '' : ` (HTTP ${r.status})`}`);
  }
  if (!done.length) return { status: 'failed', detail: `Google refused every sitemap: ${failed.join(', ')}.` };
  return { status: 'done', detail: `Google was asked to read ${done.length} sitemap${done.length === 1 ? '' : 's'} again${failed.length ? `; refused: ${failed.join(', ')}` : ''}.` };
}

/**
 * The IndexNow key of a website: the one set for this server, else the one the website itself shows (its own, or the one
 * RankPilot's first pull request added). Such a key is public: search engines read it at the same address.
 */
async function keyOf(host: string): Promise<{ key: string; at: string } | null> {
  const own = `https://${host}${config.discovery.indexNowKeyPath}`;
  if (config.discovery.indexNowKey) return { key: config.discovery.indexNowKey, at: own };
  for (const at of [`https://${host}/${INDEXNOW_FILE}`, own]) {
    const r = await notifyDeps.fetch(at, { headers: { 'user-agent': config.crawl.userAgent } }).catch(() => null);
    const key = r?.ok ? (await r.text().catch(() => '')).trim() : '';
    if (INDEXNOW_KEY.test(key)) return { key, at };
  }
  return null;
}

/** Tells Bing, Yandex and the others that share IndexNow about the URLs. */
export async function pingIndexNow(urls: string[]): Promise<StepResult> {
  const byHost = new Map<string, string[]>();
  for (const u of urls) {
    try {
      const h = new URL(u).host;
      byHost.set(h, [...(byHost.get(h) ?? []), u]);
    } catch {
      /* not a URL */
    }
  }
  if (!byHost.size) return { status: 'skipped', detail: 'No page address to send.' };
  const notes: string[] = [];
  let ok = 0;
  for (const [host, list] of byHost) {
    const k = await keyOf(host);
    if (!k) {
      notes.push(`${host}: the website shows no key file yet; RankPilot’s next pull request adds one`);
      continue;
    }
    const r = await notifyDeps.fetch('https://api.indexnow.org/indexnow', {
      method: 'POST',
      headers: { 'content-type': 'application/json; charset=utf-8' },
      body: JSON.stringify({ host, key: k.key, keyLocation: k.at, urlList: list.slice(0, 10_000) }),
    }).catch((e: Error) => ({ ok: false, status: 0, statusText: e.message }) as Response);
    if (r.ok) {
      ok += list.length;
      continue;
    }
    const why: Record<number, string> = { 400: 'the request was not accepted', 403: 'the key file was not found on the site or does not match', 422: 'the pages are not on the key file’s site', 429: 'too many pings; try later' };
    notes.push(`${host}: ${why[r.status] ?? `HTTP ${r.status}`}`);
  }
  if (!ok) return notes.every((n) => n.includes('no key file yet')) ? { status: 'skipped', detail: `Bing and others were not told: ${notes.join('; ')}.` } : { status: 'failed', detail: `IndexNow refused: ${notes.join('; ')}.` };
  return { status: 'done', detail: `${ok} page${ok === 1 ? '' : 's'} sent to IndexNow (Bing, Yandex and others)${notes.length ? `; refused: ${notes.join('; ')}` : ''}.` };
}
