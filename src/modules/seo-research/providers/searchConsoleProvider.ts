import { z } from 'zod';
import { config } from '../../../config';
import type { TargetMarket } from '../types';
import { requestJson, type HttpOptions } from './http';
import { ProviderError, type OwnedSiteProvider, type OwnedSiteQuery } from './interfaces';

/**
 * Google Search Console adapter for OWNED sites only (queries, clicks, impressions, CTR, average position).
 * It is not a competitor keyword database and is never used as one.
 *
 * Authorisation: the operator completes the OAuth consent flow outside this app and supplies GOOGLE_CLIENT_ID,
 * GOOGLE_CLIENT_SECRET and a long-lived GOOGLE_REFRESH_TOKEN via environment variables (never stored in the database,
 * never logged). This module only exchanges the refresh token for a short-lived access token. An in-app OAuth
 * consent flow is NOT implemented. Verified only against mocked HTTP.
 */
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const API = 'https://searchconsole.googleapis.com/webmasters/v3/sites';

export class SearchConsoleProvider implements OwnedSiteProvider {
  readonly name = 'google_search_console' as const;
  readonly cacheable = false;
  readonly costPerRequestUsd = 0;
  private token?: { value: string; expiresAt: number };

  constructor(private readonly http: HttpOptions = {}) {}

  static isConfigured(): boolean {
    const g = config.research.google;
    return Boolean(g.clientId && g.clientSecret && g.refreshToken);
  }

  private async accessToken(): Promise<string> {
    if (this.token && this.token.expiresAt > Date.now() + 30000) return this.token.value;
    const g = config.research.google;
    if (!g.clientId || !g.clientSecret || !g.refreshToken) throw new ProviderError('Google Search Console credentials are not configured', this.name, false);
    // OAuth token endpoint expects form encoding; requestJson sends JSON, which Google also accepts for this endpoint.
    const raw = await requestJson(this.name, TOKEN_URL, { method: 'POST', body: { client_id: g.clientId, client_secret: g.clientSecret, refresh_token: g.refreshToken, grant_type: 'refresh_token' } }, this.http);
    const p = z.object({ access_token: z.string().min(1), expires_in: z.number().optional() }).safeParse(raw);
    if (!p.success) throw new ProviderError('Google token endpoint returned an unexpected response', this.name, false);
    this.token = { value: p.data.access_token, expiresAt: Date.now() + (p.data.expires_in ?? 3600) * 1000 };
    return this.token.value;
  }

  async getOwnedSiteQueries(req: { siteUrl: string; target: TargetMarket; limit: number }): Promise<OwnedSiteQuery[]> {
    const token = await this.accessToken();
    const end = new Date();
    const start = new Date(end.getTime() - 90 * 86400000);
    const iso = (d: Date) => d.toISOString().slice(0, 10);
    const raw = await requestJson(
      this.name,
      `${API}/${encodeURIComponent(req.siteUrl)}/searchAnalytics/query`,
      {
        method: 'POST',
        headers: { authorization: `Bearer ${token}` },
        body: { startDate: iso(start), endDate: iso(end), dimensions: ['query', 'page'], rowLimit: Math.min(req.limit, 25000), ...(req.target.country ? { dimensionFilterGroups: [{ filters: [{ dimension: 'country', operator: 'equals', expression: toIso3(req.target.country) }] }] } : {}) },
      },
      this.http,
    );
    const p = z
      .object({
        rows: z
          .array(z.object({ keys: z.array(z.string()).optional(), clicks: z.number().optional(), impressions: z.number().optional(), ctr: z.number().optional(), position: z.number().optional() }).passthrough())
          .optional(),
      })
      .passthrough()
      .safeParse(raw);
    if (!p.success) throw new ProviderError('Search Console returned an unexpected response', this.name, false);
    return (p.data.rows ?? [])
      .filter((r) => r.keys?.[0])
      .map((r) => ({ query: r.keys![0], page: r.keys![1] ?? null, clicks: r.clicks ?? 0, impressions: r.impressions ?? 0, ctr: r.ctr ?? 0, position: r.position ?? 0 }));
  }
}

const ISO3: Record<string, string> = { US: 'usa', GB: 'gbr', UK: 'gbr', CA: 'can', AU: 'aus', IN: 'ind', DE: 'deu', FR: 'fra', ES: 'esp', IT: 'ita', NL: 'nld', BR: 'bra', MX: 'mex', JP: 'jpn', SG: 'sgp', AE: 'are', ZA: 'zaf' };
const toIso3 = (c: string) => ISO3[c.toUpperCase()] ?? c.toLowerCase();
