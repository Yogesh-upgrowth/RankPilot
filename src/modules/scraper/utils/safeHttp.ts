import http from 'node:http';
import https from 'node:https';
import zlib from 'node:zlib';
import { config } from '../../../config';
import { FetchError, UnsafeUrlError } from '../../../shared/errors';
import type { RedirectHop } from '../types';
import { siteTokenHeaders } from './siteToken';
import { assertSafeUrl, safeLookup } from './ssrf';

export interface SafeFetchOptions {
  timeoutMs?: number;
  maxBytes?: number;
  maxRedirects?: number;
  userAgent?: string;
  accept?: string;
  headers?: Record<string, string>;
  /** Resolve as soon as the response headers arrive (empty body), without downloading the body. For link checks. */
  statusOnly?: boolean;
}

export interface SafeFetchResponse {
  url: string;
  finalUrl: string;
  status: number;
  headers: http.IncomingHttpHeaders;
  contentType: string | null;
  body: string;
  bytes: number;
  redirectChain: RedirectHop[];
}

const REDIRECT_CODES = new Set([301, 302, 303, 307, 308]);

/**
 * SSRF-hardened HTTP GET.
 *  - Every hop (initial URL and each redirect) goes through assertSafeUrl.
 *  - Sockets connect through safeLookup, which re-validates the resolved IPs at connect time (anti DNS rebinding).
 *  - Redirects are followed manually, bounded, and each Location is re-validated.
 *  - Response size and total time are capped.
 *  - The website's firewall token is worked out per hop, so it is only sent to the website's own hosts (siteToken.ts).
 *
 * Uses node:http(s) rather than global fetch because fetch cannot take a custom DNS lookup without an extra
 * dependency (undici Agent); the connect-time lookup is what makes the SSRF guard rebinding-safe.
 */
export async function safeFetch(url: string, opts: SafeFetchOptions = {}): Promise<SafeFetchResponse> {
  const timeoutMs = opts.timeoutMs ?? config.crawl.requestTimeoutMs;
  const maxRedirects = opts.maxRedirects ?? 5;
  const deadline = Date.now() + timeoutMs;
  const chain: RedirectHop[] = [];
  let current = url;

  for (let hop = 0; hop <= maxRedirects; hop++) {
    const parsed = await assertSafeUrl(current);
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new FetchError(`Timed out after ${timeoutMs}ms`, true, 'timeout');

    const res = await requestOnce(parsed, remaining, opts);

    if (REDIRECT_CODES.has(res.status)) {
      const location = headerStr(res.headers.location);
      chain.push({ url: current, status: res.status, location });
      if (!location) throw new FetchError(`Redirect ${res.status} without Location`, false, 'redirect');
      let next: string;
      try {
        next = new URL(location, current).toString();
      } catch {
        throw new FetchError(`Invalid redirect Location: ${location}`, false, 'redirect');
      }
      current = next;
      continue;
    }

    return {
      url,
      finalUrl: current,
      status: res.status,
      headers: res.headers,
      contentType: headerStr(res.headers['content-type']),
      body: res.body,
      bytes: res.bytes,
      redirectChain: chain,
    };
  }
  throw new FetchError(`Too many redirects (>${maxRedirects})`, false, 'redirect');
}

function headerStr(v: string | string[] | undefined): string | null {
  if (Array.isArray(v)) return v[0] ?? null;
  return v ?? null;
}

function requestOnce(
  url: URL,
  timeoutMs: number,
  opts: SafeFetchOptions,
): Promise<{ status: number; headers: http.IncomingHttpHeaders; body: string; bytes: number }> {
  const maxBytes = opts.maxBytes ?? config.crawl.maxResponseBytes;
  const lib = url.protocol === 'https:' ? https : http;

  return new Promise((resolve, reject) => {
    let settled = false;
    const done = (fn: () => void) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        fn();
      }
    };

    const req = lib.request(
      url,
      {
        method: 'GET',
        lookup: safeLookup as any,
        headers: {
          'user-agent': opts.userAgent ?? config.crawl.userAgent,
          accept: opts.accept ?? 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.5',
          'accept-encoding': 'gzip, deflate, br',
          'accept-language': 'en',
          ...opts.headers,
          ...siteTokenHeaders(url),
        },
      },
      (res) => {
        if (opts.statusOnly) {
          done(() => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: '', bytes: 0 }));
          res.destroy();
          return;
        }
        const encoding = headerStr(res.headers['content-encoding'])?.toLowerCase();
        let stream: NodeJS.ReadableStream = res;
        if (encoding === 'gzip' || encoding === 'x-gzip') stream = res.pipe(zlib.createGunzip());
        else if (encoding === 'deflate') stream = res.pipe(zlib.createInflate());
        else if (encoding === 'br') stream = res.pipe(zlib.createBrotliDecompress());

        const chunks: Buffer[] = [];
        let size = 0;
        stream.on('data', (c: Buffer) => {
          size += c.length;
          if (size > maxBytes) {
            req.destroy();
            done(() => reject(new FetchError(`Response exceeded ${maxBytes} bytes`, false, 'too_large')));
            return;
          }
          chunks.push(c);
        });
        stream.on('end', () => {
          let buf = Buffer.concat(chunks);
          try {
            // .xml.gz sitemaps arrive as raw gzip without Content-Encoding
            if (buf.length > 2 && buf[0] === 0x1f && buf[1] === 0x8b) buf = zlib.gunzipSync(buf, { maxOutputLength: maxBytes });
          } catch {
            /* leave as-is */
          }
          done(() =>
            resolve({ status: res.statusCode ?? 0, headers: res.headers, body: decodeBody(buf, headerStr(res.headers['content-type'])), bytes: buf.length }),
          );
        });
        stream.on('error', (err) => done(() => reject(toFetchError(err))));
        res.on('error', (err) => done(() => reject(toFetchError(err))));
      },
    );

    const timer = setTimeout(() => {
      req.destroy();
      done(() => reject(new FetchError(`Timed out after ${timeoutMs}ms`, true, 'timeout')));
    }, timeoutMs);

    req.on('error', (err) => done(() => reject(toFetchError(err))));
    req.end();
  });
}

function toFetchError(err: unknown): Error {
  if (err instanceof UnsafeUrlError || err instanceof FetchError) return err;
  const e = err as NodeJS.ErrnoException & { cause?: unknown };
  if (e?.cause instanceof UnsafeUrlError) return e.cause;
  // safeLookup rejects with UnsafeUrlError; Node may surface it directly
  if (e?.name === 'AppError' && (e as any).code === 'UNSAFE_URL') return e;
  const code = e?.code ?? '';
  const retryable = ['ECONNRESET', 'ETIMEDOUT', 'ECONNREFUSED', 'EAI_AGAIN', 'EPIPE', 'ENOTFOUND'].includes(code);
  return new FetchError(`${code || 'Network error'}: ${e?.message ?? String(err)}`, retryable || code === '', 'network');
}

/**
 * Decodes a response body to text following the HTML encoding rules:
 *  1. a byte-order mark wins (genuine UTF-16 pages carry one);
 *  2. then the charset in the Content-Type header;
 *  3. then a <meta charset> found in the first bytes. A meta tag cannot truthfully declare UTF-16 (the tag itself was read as
 *     ASCII-compatible bytes), so browsers treat a meta-declared UTF-16 variant, including the label "unicode" that old MSHTML
 *     pages emit, as UTF-8. Without this rule such pages decode as garbage and every extractor sees an empty page.
 */
export function decodeBody(buf: Buffer, contentType: string | null): string {
  if (buf.length >= 2 && buf[0] === 0xff && buf[1] === 0xfe) return new TextDecoder('utf-16le').decode(buf);
  if (buf.length >= 2 && buf[0] === 0xfe && buf[1] === 0xff) return new TextDecoder('utf-16be').decode(buf);
  let charset = /charset=([^;\s]+)/i.exec(contentType ?? '')?.[1]?.replace(/["']/g, '').toLowerCase();
  let fromMeta = false;
  if (!charset) {
    const head = buf.subarray(0, 2048).toString('latin1');
    charset = /<meta[^>]+charset=["']?([\w-]+)/i.exec(head)?.[1]?.toLowerCase();
    fromMeta = !!charset;
    charset ??= 'utf-8';
  }
  try {
    const decoder = new TextDecoder(charset);
    return (fromMeta && decoder.encoding.startsWith('utf-16') ? new TextDecoder('utf-8') : decoder).decode(buf);
  } catch {
    return buf.toString('utf8');
  }
}
