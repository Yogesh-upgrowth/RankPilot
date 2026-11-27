import type { ProviderName, RedirectHop } from '../types';

export interface RawPage {
  html: string;
  finalUrl: string;
  statusCode: number;
  contentType: string | null;
  xRobotsTag: string | null;
  redirectChain: RedirectHop[];
  creditsUsed?: number;
}

export interface ProviderFetchOptions {
  timeoutMs: number;
}

export interface PageProvider {
  readonly name: ProviderName;
  /** false when the provider cannot run (no API key, disabled, no browser) */
  isAvailable(): boolean;
  fetch(url: string, opts: ProviderFetchOptions): Promise<RawPage>;
  /** Release long-lived resources (a browser). Optional: only the Playwright provider holds any. */
  close?(): Promise<void>;
}
