import { ValidationError } from '../../../shared/errors';
import { assertSafeUrl } from '../../scraper/utils/ssrf';

const MAX_URL_LENGTH = 2048;

/** Accepts "example.com/page" as a convenience and treats it as https. Anything with another scheme is rejected. */
function withScheme(raw: string): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(raw)) return raw;
  if (/^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^[^/]*:\d+(\/|$)/.test(raw)) return raw; // mailto:, javascript:, file: ... -> rejected below
  return `https://${raw}`;
}

export interface ValidatedUrl {
  url: string;
  /** true when the user omitted the scheme and https was assumed */
  schemeAssumed: boolean;
}

/**
 * Validates a user-supplied URL for auditing. Rejects non-http(s) schemes, credentials in the URL, malformed or
 * over-long URLs, and (through the shared SSRF guard) localhost, private ranges, cloud metadata addresses and
 * disallowed ports. The fragment is dropped because it is never sent to a server.
 */
export async function validateAuditUrl(raw: string): Promise<ValidatedUrl> {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) throw new ValidationError('A URL is required');
  if (trimmed.length > MAX_URL_LENGTH) throw new ValidationError(`URL is longer than ${MAX_URL_LENGTH} characters`);
  // whitespace or any control character (code point below 0x20 or DEL)
  if (/\s/.test(trimmed) || [...trimmed].some((ch) => ch.charCodeAt(0) < 0x20 || ch.charCodeAt(0) === 0x7f)) throw new ValidationError('URL must not contain whitespace or control characters');

  const candidate = withScheme(trimmed);
  const schemeAssumed = candidate !== trimmed;
  let parsed: URL;
  try {
    parsed = new URL(candidate);
  } catch {
    throw new ValidationError('URL is malformed');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new ValidationError('Only http and https URLs can be audited');
  if (parsed.username || parsed.password) throw new ValidationError('URLs containing credentials are not accepted');
  if (!parsed.hostname || !parsed.hostname.includes('.') && !/^\[.*\]$/.test(parsed.hostname)) {
    // single-label hosts (intranet names, "localhost") are never public pages
    throw new ValidationError('URL must have a public host name');
  }
  parsed.hash = '';
  await assertSafeUrl(parsed); // SSRF guard: throws UnsafeUrlError
  return { url: parsed.toString(), schemeAssumed };
}
