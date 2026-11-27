import { config } from '../../../config';
import { ProviderError } from './interfaces';

export type FetchLike = (
  url: string,
  init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

export interface HttpOptions {
  timeoutMs?: number;
  retries?: number;
  baseDelayMs?: number;
  fetchImpl?: FetchLike;
  sleep?: (ms: number) => Promise<void>;
}

const defaultSleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * JSON request with a hard timeout and a bounded retry budget (network errors, 429, 5xx; exponential backoff).
 * Provider responses are untrusted: callers must validate the parsed value (zod) before using it.
 */
export async function requestJson(
  provider: string,
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: unknown },
  opts: HttpOptions = {},
): Promise<unknown> {
  const timeoutMs = opts.timeoutMs ?? config.research.providerTimeoutMs;
  const retries = opts.retries ?? config.research.providerRetries;
  const base = opts.baseDelayMs ?? 400;
  const doFetch: FetchLike = opts.fetchImpl ?? ((u, i) => fetch(u, i as RequestInit));
  const sleep = opts.sleep ?? defaultSleep;
  let lastErr: ProviderError | undefined;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const res = await doFetch(url, {
        method: init.method ?? 'POST',
        headers: { 'content-type': 'application/json', accept: 'application/json', ...init.headers },
        body: init.body === undefined ? undefined : JSON.stringify(init.body),
        signal: AbortSignal.timeout(timeoutMs),
      });
      const text = await res.text();
      if (!res.ok) {
        const retryable = res.status === 429 || res.status >= 500;
        // Never echo the response body into errors: it may reflect request data or credentials.
        throw new ProviderError(`${provider} responded with HTTP ${res.status}`, provider, retryable, res.status);
      }
      try {
        return JSON.parse(text);
      } catch {
        throw new ProviderError(`${provider} returned invalid JSON`, provider, false, res.status);
      }
    } catch (err) {
      const pe =
        err instanceof ProviderError
          ? err
          : new ProviderError(`${provider} request failed: ${(err as Error).name === 'TimeoutError' ? 'timeout' : (err as Error).message}`, provider, true);
      lastErr = pe;
      if (!pe.retryable || attempt === retries) break;
      await sleep(base * 2 ** attempt);
    }
  }
  throw lastErr!;
}
