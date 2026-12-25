import crypto from 'node:crypto';
import { config } from '../../../config';
import { AppError, NotFoundError, ValidationError } from '../../../shared/errors';
import { startSiteAudit } from '../../seo-auditor/services/siteAuditService';
import { GoogleSearchConsoleClient, canWrite, gscRuntime, scopeWanted } from '../client/googleClient';
import { rankOpportunities, type PageMetrics } from '../engine/opportunities';
import { GscConnection, GscOAuthState, GscSnapshot, type LeanDoc } from '../models';
import type { SyncBody } from '../types';
import { decryptToken, encryptToken } from './tokenCrypto';

const STATE_TTL_MS = 10 * 60 * 1000;
const MAX_PAGES_STORED = 2000;

/** A one-time state stored in MongoDB, so whichever instance receives Google's redirect can check it. */
async function newState(): Promise<string> {
  const state = crypto.randomBytes(24).toString('hex');
  await GscOAuthState.create({ state, expiresAt: new Date(Date.now() + STATE_TTL_MS) });
  return state;
}

/** Consumes the state atomically: true once for a valid, unexpired state, false for anything else. */
async function takeState(state: string | undefined): Promise<boolean> {
  if (!state || !/^[a-f0-9]{48}$/.test(state)) return false;
  const doc = await GscOAuthState.findOneAndDelete({ state, expiresAt: { $gt: new Date() } }).lean();
  return Boolean(doc);
}

/** Where the refresh token comes from: a connection made in the app, else GOOGLE_REFRESH_TOKEN from the environment. */
async function refreshToken(): Promise<{ token: string; source: 'database' | 'env' } | null> {
  const c = await GscConnection.findOne({ key: 'default' }).lean();
  if (c) return { token: decryptToken(String(c.refreshTokenEnc)), source: 'database' };
  const env = config.research.google.refreshToken;
  return env ? { token: env, source: 'env' } : null;
}
async function accessToken(): Promise<string> {
  const rt = await refreshToken();
  if (!rt) throw new AppError(409, 'GSC_NOT_CONNECTED', 'Search Console is not connected. Use "Connect Search Console" first.');
  return gscRuntime.client.accessToken(rt.token);
}

export async function getStatus() {
  const configured = GoogleSearchConsoleClient.isConfigured();
  const c = await GscConnection.findOne({ key: 'default' }).lean();
  const env = Boolean(config.research.google.refreshToken);
  // A stored token can be dead (Google Testing mode expires it after 7 days). Check it now, so the page asks for a reconnect
  // up front instead of failing halfway through a run. The access token is cached, so this is one call per hour at most.
  let needsReconnect = false;
  let reconnectReason: string | undefined;
  if (configured && (c || env)) {
    try {
      await accessToken();
    } catch (e) {
      if (e instanceof AppError && e.code === 'GSC_RECONNECT_NEEDED') { needsReconnect = true; reconnectReason = e.message; }
    }
  }
  return {
    configured,
    connected: (Boolean(c) || env) && !needsReconnect,
    needsReconnect,
    reconnectReason,
    source: c ? 'database' : env ? 'env' : null,
    connectedAt: c?.connectedAt ?? null,
    scope: c?.scope ?? scopeWanted(),
    readOnly: !canWrite(c?.scope),
    redirectUri: config.research.google.redirectUri ?? null,
    redirectUriSource: config.research.google.redirectUriSource ?? null,
    note: configured ? undefined : 'Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, plus GOOGLE_REDIRECT_URI or PUBLIC_BASE_URL.',
  };
}

export async function startConnect(): Promise<{ url: string }> {
  if (!GoogleSearchConsoleClient.isConfigured()) throw new AppError(503, 'GSC_NOT_CONFIGURED', 'Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET, plus GOOGLE_REDIRECT_URI or PUBLIC_BASE_URL, first.');
  return { url: gscRuntime.client.authUrl(await newState()) };
}

/** Called when Google sends the browser back. Throws a short, user-safe error; nothing secret is put in a message. */
export async function completeConnect(state: string | undefined, code: string | undefined): Promise<void> {
  if (!(await takeState(state))) throw new AppError(400, 'GSC_BAD_STATE', 'The sign-in link expired or was not started here. Start again from "Connect Search Console".');
  if (!code) throw new AppError(400, 'GSC_NO_CODE', 'Google did not return an authorisation code.');
  const t = await gscRuntime.client.exchangeCode(code);
  if (!t.refreshToken) throw new AppError(502, 'GSC_NO_REFRESH_TOKEN', 'Google returned no refresh token. Remove RankPilot at myaccount.google.com/permissions and connect again.');
  await GscConnection.findOneAndUpdate({ key: 'default' }, { key: 'default', refreshTokenEnc: encryptToken(t.refreshToken), scope: t.scope ?? scopeWanted(), connectedAt: new Date() }, { upsert: true, new: true });
}

export async function disconnect() {
  const r = await GscConnection.deleteOne({ key: 'default' });
  return { removed: r.deletedCount > 0, note: 'The stored token was deleted here. To revoke access at Google, remove RankPilot at myaccount.google.com/permissions.' };
}

export async function listProperties() {
  return { sites: await gscRuntime.client.listSites(await accessToken()) };
}

const iso = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86400000);

/** Pulls page metrics (this period and the one before) and the queries behind each page, and stores a snapshot. */
export async function sync(body: SyncBody) {
  const token = await accessToken();
  const end = addDays(new Date(), -3); // Search Console data lags by about 2 to 3 days
  const start = addDays(end, -(body.days - 1));
  const prevEnd = addDays(start, -1);
  const prevStart = addDays(prevEnd, -(body.days - 1));
  const c = gscRuntime.client;
  const cur = await c.query(token, body.siteUrl, { startDate: iso(start), endDate: iso(end), dimensions: ['page'], rowLimit: 5000 });
  const prev = await c.query(token, body.siteUrl, { startDate: iso(prevStart), endDate: iso(prevEnd), dimensions: ['page'], rowLimit: 5000 });
  const qrows = await c.query(token, body.siteUrl, { startDate: iso(start), endDate: iso(end), dimensions: ['page', 'query'], rowLimit: 25000 });

  const prevBy = new Map(prev.map((r) => [r.keys[0]!, r]));
  const queriesBy = new Map<string, PageMetrics['queries']>();
  for (const r of qrows) {
    const [page, query] = r.keys;
    if (!page || !query) continue;
    const list = queriesBy.get(page) ?? [];
    list.push({ query, clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position });
    queriesBy.set(page, list);
  }
  const all: PageMetrics[] = cur
    .filter((r) => r.keys[0])
    .map((r) => {
      const url = r.keys[0]!;
      const p = prevBy.get(url);
      return {
        url,
        clicks: r.clicks,
        impressions: r.impressions,
        ctr: r.ctr,
        position: r.position,
        prev: p ? { clicks: p.clicks, impressions: p.impressions, position: p.position } : null,
        queries: (queriesBy.get(url) ?? []).sort((a, b) => b.impressions - a.impressions).slice(0, 10),
      };
    })
    .sort((a, b) => b.impressions - a.impressions);
  const pages = all.slice(0, MAX_PAGES_STORED);
  const doc = await GscSnapshot.create({
    siteUrl: body.siteUrl,
    startDate: iso(start),
    endDate: iso(end),
    days: body.days,
    pages,
    truncated: all.length > pages.length,
    totals: { pages: all.length, clicks: all.reduce((s, p) => s + p.clicks, 0), impressions: all.reduce((s, p) => s + p.impressions, 0) },
  });
  return serializeSnapshot(doc.toObject() as LeanDoc, false);
}

export function serializeSnapshot(d: LeanDoc, withPages: boolean) {
  const base = { id: String(d._id), siteUrl: d.siteUrl, startDate: d.startDate, endDate: d.endDate, days: d.days, totals: d.totals, truncated: !!d.truncated, createdAt: d.createdAt };
  return withPages ? { ...base, pages: d.pages as PageMetrics[] } : base;
}

export async function getSnapshot(id: string) {
  const d = await GscSnapshot.findById(id).lean();
  if (!d) throw new NotFoundError('Search Console snapshot');
  return d as LeanDoc;
}

export async function opportunities(q: { snapshotId?: string; siteUrl?: string; minImpressions: number; limit: number }) {
  let snap: LeanDoc | null = null;
  if (q.snapshotId) snap = (await GscSnapshot.findById(q.snapshotId).lean()) as LeanDoc | null;
  else if (q.siteUrl) snap = (await GscSnapshot.findOne({ siteUrl: q.siteUrl }).sort({ createdAt: -1 }).lean()) as LeanDoc | null;
  else throw new ValidationError('Provide snapshotId or siteUrl');
  if (!snap) throw new NotFoundError('Search Console snapshot (run a sync first)');
  const list = rankOpportunities(snap.pages as PageMetrics[], { minImpressions: q.minImpressions, limit: q.limit });
  return {
    snapshot: serializeSnapshot(snap, false),
    pagesWithImpressions: (snap.pages as PageMetrics[]).filter((p) => p.impressions >= q.minImpressions).length,
    opportunities: list,
    notes: [
      'Estimated extra clicks use a rough assumed CTR-by-position curve; they order pages, they do not forecast results.',
      'Search Console data is about 2 to 3 days old and rounded; pages with no impressions are not listed.',
    ],
  };
}

/** Starts an Agent 1 audit of the top opportunity pages. Agent 2 can then plan them (same flow as any site audit). */
export async function improve(snapshotId: string, top: number, minImpressions: number, actor: string) {
  const snap = await getSnapshot(snapshotId);
  const list = rankOpportunities(snap.pages as PageMetrics[], { minImpressions, limit: top });
  if (!list.length) throw new ValidationError('No page in this snapshot meets the opportunity rules (try a lower minimum impressions).');
  const urls = list.map((o) => o.url);
  const site = await startSiteAudit({ urls }, actor);
  return { siteAuditId: String(site._id), urls, opportunities: list };
}

export interface RangeMetrics { url: string; clicks: number; impressions: number; ctr: number; position: number }

/** Additive helper: page metrics for an explicit startDate..endDate (YYYY-MM-DD). Pages with no rows come back as zeros. */
export async function queryPagesForRange(siteUrl: string, startDate: string, endDate: string, pages: string[]): Promise<RangeMetrics[]> {
  const token = await accessToken();
  const rows = await gscRuntime.client.query(token, siteUrl, { startDate, endDate, dimensions: ['page'], rowLimit: 25000 });
  const by = new Map(rows.filter((r) => r.keys[0]).map((r) => [r.keys[0]!, r]));
  return pages.map((url) => {
    const r = by.get(url);
    return { url, clicks: r?.clicks ?? 0, impressions: r?.impressions ?? 0, ctr: r?.ctr ?? 0, position: r?.position ?? 0 };
  });
}

/** Every page Search Console has numbers for in startDate..endDate (YYYY-MM-DD), biggest first (at most 25,000). */
export async function pagesInRange(siteUrl: string, startDate: string, endDate: string): Promise<RangeMetrics[]> {
  const rows = await gscRuntime.client.query(await accessToken(), siteUrl, { startDate, endDate, dimensions: ['page'], rowLimit: 25000 });
  return rows.filter((r) => r.keys[0]).map((r) => ({ url: r.keys[0]!, clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position }));
}

/** Clicks and impressions per day, country or page, optionally only from Google's AI answers. */
export async function totalsBy(siteUrl: string, dimension: 'date' | 'country' | 'page', startDate: string, endDate: string, scope?: 'generativeAi'): Promise<{ key: string; clicks: number; impressions: number }[]> {
  const rows = await gscRuntime.client.query(await accessToken(), siteUrl, { startDate, endDate, dimensions: [dimension], rowLimit: 25000, ...(scope ? { scope } : {}) });
  return rows.filter((r) => r.keys[0]).map((r) => ({ key: r.keys[0]!, clicks: r.clicks, impressions: r.impressions }));
}

/** A short-lived access token for other modules that call read-only Search Console endpoints (URL Inspection, sitemaps). */
export async function getAccessToken(): Promise<string> {
  return accessToken();
}

/** The newest stored snapshot for a property, or null. */
export async function latestSnapshot(siteUrl: string): Promise<LeanDoc | null> {
  return (await GscSnapshot.findOne({ siteUrl }).sort({ createdAt: -1 }).lean()) as LeanDoc | null;
}

/**
 * Every (query, page) row Search Console has for a property over `days` (ending three days ago, when the data is
 * complete), for demand mining. Read-only; nothing about the rows leaves this server.
 */
export async function queryDemand(siteUrl: string, days = 90): Promise<{ query: string; page: string; clicks: number; impressions: number; position: number }[]> {
  const token = await accessToken();
  const end = addDays(new Date(), -3);
  const start = addDays(end, -(days - 1));
  const rows = await gscRuntime.client.query(token, siteUrl, { startDate: iso(start), endDate: iso(end), dimensions: ['query', 'page'], rowLimit: 25000 });
  return rows.filter((r) => r.keys[0] && r.keys[1]).map((r) => ({ query: r.keys[0]!, page: r.keys[1]!, clicks: r.clicks, impressions: r.impressions, position: r.position }));
}
