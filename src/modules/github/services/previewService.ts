import * as cheerio from 'cheerio';
import { config } from '../../../config';
import { AppError } from '../../../shared/errors';
import type { OverrideEntry } from '../editor/overrides';
import { ghRequest, installationToken } from './githubApi';
import { assertRepo } from './repoService';

/**
 * Preview verification: before RankPilot merges a pull request by itself, it opens the preview deployment of that exact
 * commit and reads every changed page, checking that the page still answers 200 and shows the approved title and
 * description. A green build only proves the site compiled; this proves the change renders as intended.
 *
 * The preview URL comes from GitHub's deployment records for the commit (Vercel writes them), read with the app's own
 * token. A protected preview is opened with the website project's "Protection Bypass for Automation" secret
 * (SITE_PREVIEW_BYPASS_SECRET), which is sent only to hosts on the allowed list, over https.
 */

export interface PreviewLookup {
  state: 'ready' | 'pending' | 'failed' | 'none' | 'forbidden';
  url: string | null;
  environment: string | null;
}

export interface PageExpectation {
  path: string;
  /** the exact title, or (with `titleIncludes`) words the title must contain */
  title?: string;
  titleIncludes?: string;
  description?: string;
  descriptionIncludes?: string;
}

export interface PageCheck {
  path: string;
  ok: boolean;
  status: number | null;
  title: string | null;
  description: string | null;
  problems: string[];
}

export interface PreviewResult {
  status: 'passed' | 'failed' | 'unavailable';
  url: string | null;
  pages: PageCheck[];
  note: string;
}

/** Replaceable in tests so nothing contacts the network. */
export const previewDeps = { fetch: (url: string, init: RequestInit) => fetch(url, init) };

const forbidden = (e: unknown) => e instanceof AppError && (e.statusCode === 403 || e.statusCode === 404);

/** The preview deployment GitHub records for one commit (newest first), and whether it is ready. */
export async function findPreview(installationId: number, repo: string, sha: string): Promise<PreviewLookup> {
  assertRepo(repo);
  const token = await installationToken(installationId);
  let deployments: { id: number; environment?: string; created_at?: string }[];
  try {
    deployments = await ghRequest(token, 'GET', `/repos/${repo}/deployments?sha=${encodeURIComponent(sha)}&per_page=10`);
  } catch (e) {
    if (forbidden(e)) return { state: 'forbidden', url: null, environment: null };
    throw e;
  }
  const previews = (deployments ?? []).filter((d) => !/production/i.test(d.environment ?? '')).sort((a, b) => Date.parse(b.created_at ?? '') - Date.parse(a.created_at ?? ''));
  if (!previews.length) return { state: 'none', url: null, environment: null };
  let sawPending = false;
  for (const d of previews) {
    const statuses = (await ghRequest<{ state: string; environment_url?: string; target_url?: string }[]>(token, 'GET', `/repos/${repo}/deployments/${d.id}/statuses?per_page=5`).catch(() => [])) ?? [];
    const latest = statuses[0];
    if (!latest) {
      sawPending = true;
      continue;
    }
    if (latest.state === 'success') {
      const url = latest.environment_url || latest.target_url || null;
      if (url && isAllowedPreviewUrl(url)) return { state: 'ready', url: new URL(url).origin, environment: d.environment ?? null };
      continue;
    }
    if (['pending', 'queued', 'in_progress'].includes(latest.state)) sawPending = true;
    else if (['failure', 'error'].includes(latest.state) && !sawPending) return { state: 'failed', url: null, environment: d.environment ?? null };
  }
  return { state: sawPending ? 'pending' : 'none', url: null, environment: null };
}

/** Whether the website's host finished putting one commit live, from GitHub's deployment records. */
export async function findProduction(installationId: number, repo: string, sha: string): Promise<'ready' | 'pending' | 'failed' | 'none' | 'forbidden'> {
  assertRepo(repo);
  const token = await installationToken(installationId);
  try {
    const all = (await ghRequest<{ id: number; environment?: string }[]>(token, 'GET', `/repos/${repo}/deployments?sha=${encodeURIComponent(sha)}&per_page=10`)) ?? [];
    const live = all.filter((d) => /production/i.test(d.environment ?? ''));
    if (!live.length) return 'none';
    const states = await Promise.all(live.map(async (d) => ((await ghRequest<{ state: string }[]>(token, 'GET', `/repos/${repo}/deployments/${d.id}/statuses?per_page=5`)) ?? [])[0]?.state));
    if (states.some((s) => s === 'success' || s === 'inactive')) return 'ready'; // inactive: a newer deployment has replaced it
    return states.some((s) => !s || ['pending', 'queued', 'in_progress'].includes(s)) ? 'pending' : 'failed';
  } catch (e) {
    if (forbidden(e)) return 'forbidden';
    throw e;
  }
}

/** Only https preview hosts on the allowed list (default: *.vercel.app) are ever opened, or sent the bypass secret. */
export function isAllowedPreviewUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (u.protocol !== 'https:' || u.username || u.password) return false;
    const host = u.hostname.toLowerCase();
    return config.preview.hostSuffixes.some((s) => host === s.replace(/^\./, '') || host.endsWith(s.startsWith('.') ? s : `.${s}`));
  } catch {
    return false;
  }
}

const clean = (s: string | null | undefined) => (s ?? '').replace(/\s+/g, ' ').trim();

/** Reads one page of the preview: status, title and meta description. Same-host redirects are followed (at most 3). */
async function readPage(origin: string, path: string): Promise<{ status: number | null; title: string | null; description: string | null; error: string | null }> {
  let url = new URL(path, origin).toString();
  const headers: Record<string, string> = { 'user-agent': 'RankPilotBot/1.0 (preview check)', accept: 'text/html' };
  if (config.preview.bypassSecret) headers['x-vercel-protection-bypass'] = config.preview.bypassSecret;
  for (let hop = 0; hop < 4; hop++) {
    if (!isAllowedPreviewUrl(url) || new URL(url).origin !== origin) return { status: null, title: null, description: null, error: 'The preview redirected away from its own host.' };
    let res: Response;
    try {
      res = await previewDeps.fetch(url, { headers, redirect: 'manual', signal: AbortSignal.timeout(20_000) });
    } catch {
      return { status: null, title: null, description: null, error: 'The preview did not answer.' };
    }
    if (res.status >= 300 && res.status < 400 && res.headers.get('location')) {
      url = new URL(res.headers.get('location')!, url).toString();
      continue;
    }
    const html = res.ok ? (await res.text()).slice(0, 3_000_000) : '';
    const $ = cheerio.load(html);
    return { status: res.status, title: clean($('head > title').first().text()) || null, description: clean($('meta[name="description"]').attr('content')) || null, error: null };
  }
  return { status: null, title: null, description: null, error: 'Too many redirects.' };
}

/** Checks every changed page on the preview. "unavailable" means it could not be read (not that it is wrong). */
export async function verifyPreview(origin: string, expectations: PageExpectation[]): Promise<PreviewResult> {
  if (!isAllowedPreviewUrl(origin)) return { status: 'unavailable', url: origin, pages: [], note: 'The preview address is not on the allowed list, so it was not opened.' };
  const pages: PageCheck[] = [];
  let unreadable = 0;
  for (const x of expectations.slice(0, 25)) {
    const r = await readPage(origin, x.path);
    const problems: string[] = [];
    if (r.error) problems.push(r.error);
    else if (r.status === 401 || r.status === 403) problems.push(`The preview refused access (${r.status}). Set SITE_PREVIEW_BYPASS_SECRET to the website project's "Protection Bypass for Automation" secret.`);
    else if (r.status !== 200) problems.push(`The page answered ${r.status} on the preview.`);
    if (!problems.length) {
      if (x.title !== undefined && clean(r.title) !== clean(x.title)) problems.push(`The title is "${r.title ?? ''}", expected "${x.title}".`);
      if (x.titleIncludes && !clean(r.title).includes(clean(x.titleIncludes))) problems.push(`The title "${r.title ?? ''}" does not contain "${x.titleIncludes}".`);
      if (x.description !== undefined && clean(r.description) !== clean(x.description)) problems.push(`The description is "${r.description ?? ''}", expected "${x.description}".`);
      if (x.descriptionIncludes && !clean(r.description).includes(clean(x.descriptionIncludes))) problems.push(`The description does not contain "${x.descriptionIncludes}".`);
    } else if (r.error || r.status === 401 || r.status === 403) unreadable++;
    pages.push({ path: x.path, ok: problems.length === 0, status: r.status, title: r.title, description: r.description, problems });
  }
  if (!pages.length) return { status: 'unavailable', url: origin, pages, note: 'There was no page to check.' };
  if (unreadable === pages.length) return { status: 'unavailable', url: origin, pages, note: pages[0]!.problems[0] ?? 'The preview could not be read.' };
  const bad = pages.filter((p) => !p.ok);
  return bad.length
    ? { status: 'failed', url: origin, pages, note: `${bad.length} of ${pages.length} page${pages.length === 1 ? '' : 's'} did not show the change as expected on the preview: ${bad[0]!.path}: ${bad[0]!.problems[0]}` }
    : { status: 'passed', url: origin, pages, note: `All ${pages.length} changed page${pages.length === 1 ? '' : 's'} show the new title and description on the preview.` };
}

/**
 * What each page should show, from the override entries a pull request wrote (and the site's title template). A page
 * whose entry is removed (a revert to the route's own title) is checked for answering 200 only.
 */
export function expectationsFromOverrides(after: Record<string, OverrideEntry | null>, titleSuffix: string | null): PageExpectation[] {
  return Object.entries(after).map(([path, e]) => {
    const x: PageExpectation = { path };
    if (!e) return x;
    if (e.titleAbsolute) x.title = e.titleAbsolute;
    else if (e.title) x.title = `${e.title}${titleSuffix ?? ''}`;
    else if (e.titleAppend) x.titleIncludes = e.titleAppend;
    if (e.description) x.description = e.description;
    else if (e.descriptionAppend) x.descriptionIncludes = e.descriptionAppend;
    return x;
  });
}
