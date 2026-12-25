import { config } from '../../../config';
import { AppError } from '../../../shared/errors';

/** Read-only: this scope cannot change anything in Search Console. */
export const READ_SCOPE = 'https://www.googleapis.com/auth/webmasters.readonly';
/** Read and write (resubmit sitemaps), only when SEARCH_CONSOLE_WRITE is on and the OAuth app lists the scope. */
export const WRITE_SCOPE = 'https://www.googleapis.com/auth/webmasters';
export const scopeWanted = (): string => (config.discovery.searchConsoleWrite ? WRITE_SCOPE : READ_SCOPE);
/** Whether a granted scope list (space separated) includes the write scope. */
export const canWrite = (scope: string | null | undefined): boolean => (scope ?? '').split(/\s+/).includes(WRITE_SCOPE);
/** @deprecated the scope asked for at connect time; kept for callers that read it */
export const SCOPE = READ_SCOPE;
const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://searchconsole.googleapis.com/webmasters/v3';
const INSPECT_API = 'https://searchconsole.googleapis.com/v1/urlInspection/index:inspect';

export interface GscRow {
  keys: string[];
  clicks: number;
  impressions: number;
  ctr: number;
  position: number;
}
export interface GscSite {
  siteUrl: string;
  permissionLevel: string;
}
export interface QueryBody {
  startDate: string;
  endDate: string;
  dimensions: Array<'page' | 'query' | 'date' | 'country'>;
  rowLimit: number;
  /** only what people saw in AI Overviews and AI Mode (clicks, impressions and CTR; no searches and no position) */
  scope?: 'generativeAi';
}

/** What Google's URL Inspection API says about one URL (only the fields RankPilot reads). */
export interface UrlInspection {
  verdict: string | null;
  coverageState: string | null;
  indexingState: string | null;
  robotsTxtState: string | null;
  pageFetchState: string | null;
  googleCanonical: string | null;
  userCanonical: string | null;
  lastCrawlTime: string | null;
}

export class GscApiError extends AppError {
  constructor(status: number, message: string) {
    super(status === 403 || status === 401 ? 403 : 502, status === 403 ? 'GSC_FORBIDDEN' : 'GSC_API_ERROR', message);
  }
}

type FetchFn = typeof fetch;

/** Thin Google OAuth + Search Console API client. Tokens and secrets are never logged or put in error messages. */
export class GoogleSearchConsoleClient {
  private cached?: { token: string; expiresAt: number; for: string };
  constructor(private readonly fetchFn: FetchFn = (...a) => fetch(...a)) {}

  static credentials() {
    const g = config.research.google;
    return { clientId: g.clientId, clientSecret: g.clientSecret, redirectUri: g.redirectUri };
  }
  static isConfigured(): boolean {
    const g = GoogleSearchConsoleClient.credentials();
    return Boolean(g.clientId && g.clientSecret && g.redirectUri);
  }

  authUrl(state: string): string {
    const g = GoogleSearchConsoleClient.credentials();
    const q = new URLSearchParams({
      client_id: g.clientId ?? '',
      redirect_uri: g.redirectUri ?? '',
      response_type: 'code',
      scope: scopeWanted(),
      access_type: 'offline', // a refresh token, so no repeated sign-in
      prompt: 'consent', // Google only returns a refresh token on a consent screen
      include_granted_scopes: 'false',
      state,
    });
    return `${AUTH_URL}?${q.toString()}`;
  }

  private async tokenCall(params: Record<string, string>): Promise<{ access_token: string; expires_in?: number; refresh_token?: string; scope?: string }> {
    const g = GoogleSearchConsoleClient.credentials();
    const res = await this.fetchFn(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ client_id: g.clientId ?? '', client_secret: g.clientSecret ?? '', ...params }).toString(),
      signal: AbortSignal.timeout(20000),
    });
    const data = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; refresh_token?: string; scope?: string; error?: string; error_description?: string };
    if (!res.ok || !data.access_token) {
      // invalid_grant = the token expired or was revoked (a Testing-mode app expires tokens after 7 days)
      if (data.error === 'invalid_grant') throw new AppError(409, 'GSC_RECONNECT_NEEDED', 'Google rejected the stored authorisation (expired or revoked). Connect Search Console again.');
      throw new GscApiError(res.status === 400 ? 401 : res.status, `Google token request failed (${data.error ?? res.status}).`);
    }
    return { access_token: data.access_token, expires_in: data.expires_in, refresh_token: data.refresh_token, scope: data.scope };
  }

  async exchangeCode(code: string): Promise<{ refreshToken: string | null; accessToken: string; scope?: string | null }> {
    const g = GoogleSearchConsoleClient.credentials();
    const t = await this.tokenCall({ code, grant_type: 'authorization_code', redirect_uri: g.redirectUri ?? '' });
    return { refreshToken: t.refresh_token ?? null, accessToken: t.access_token, scope: typeof t.scope === 'string' ? t.scope : null };
  }

  async accessToken(refreshToken: string): Promise<string> {
    if (this.cached && this.cached.for === refreshToken && this.cached.expiresAt > Date.now() + 30000) return this.cached.token;
    const t = await this.tokenCall({ refresh_token: refreshToken, grant_type: 'refresh_token' });
    this.cached = { token: t.access_token, expiresAt: Date.now() + (t.expires_in ?? 3600) * 1000, for: refreshToken };
    return t.access_token;
  }

  private async call<T>(token: string, path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    const res = await this.fetchFn(path.startsWith('https://') ? path : `${API}${path}`, {
      method: init.method ?? 'GET',
      headers: { authorization: `Bearer ${token}`, ...(init.body ? { 'content-type': 'application/json' } : {}) },
      body: init.body ? JSON.stringify(init.body) : undefined,
      signal: AbortSignal.timeout(45000),
    });
    const data = (await res.json().catch(() => ({}))) as T & { error?: { message?: string } };
    if (!res.ok) {
      if (res.status === 429) throw new GscApiError(429, 'Search Console quota reached (URL Inspection allows about 2000 URLs a day per property).');
      const msg = res.status === 403 ? 'This Google account has no access to that Search Console property (or the property string is wrong).' : `Search Console request failed (${res.status}).`;
      throw new GscApiError(res.status, msg);
    }
    return data;
  }

  async listSites(token: string): Promise<GscSite[]> {
    const d = await this.call<{ siteEntry?: GscSite[] }>(token, '/sites');
    return (d.siteEntry ?? []).map((s) => ({ siteUrl: s.siteUrl, permissionLevel: s.permissionLevel }));
  }

  /** Sitemaps Google knows for the property (their URLs, not the pages inside). */
  async listSitemaps(token: string, siteUrl: string): Promise<string[]> {
    const d = await this.call<{ sitemap?: Array<{ path?: string }> }>(token, `/sites/${encodeURIComponent(siteUrl)}/sitemaps`);
    return (d.sitemap ?? []).map((s) => s.path ?? '').filter(Boolean);
  }

  /** Whether Google has indexed one URL, and if not, why. Read-only. */
  async inspectUrl(token: string, siteUrl: string, url: string): Promise<UrlInspection> {
    const d = await this.call<{ inspectionResult?: { indexStatusResult?: Record<string, string | undefined> } }>(token, INSPECT_API, { method: 'POST', body: { inspectionUrl: url, siteUrl } });
    const r = d.inspectionResult?.indexStatusResult ?? {};
    const v = (k: string) => (typeof r[k] === 'string' ? (r[k] as string) : null);
    return { verdict: v('verdict'), coverageState: v('coverageState'), indexingState: v('indexingState'), robotsTxtState: v('robotsTxtState'), pageFetchState: v('pageFetchState'), googleCanonical: v('googleCanonical'), userCanonical: v('userCanonical'), lastCrawlTime: v('lastCrawlTime') };
  }

  async query(token: string, siteUrl: string, body: QueryBody): Promise<GscRow[]> {
    const d = await this.call<{ rows?: Array<Partial<GscRow>> }>(token, `/sites/${encodeURIComponent(siteUrl)}/searchAnalytics/query`, { method: 'POST', body });
    return (d.rows ?? []).map((r) => ({ keys: r.keys ?? [], clicks: r.clicks ?? 0, impressions: r.impressions ?? 0, ctr: r.ctr ?? 0, position: r.position ?? 0 }));
  }
}

/** Replaceable in tests (a fake client) so no test ever contacts Google. */
export const gscRuntime: { client: GoogleSearchConsoleClient } = { client: new GoogleSearchConsoleClient() };
