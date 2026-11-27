import { describe, expect, it } from 'vitest';
import { validateAuditUrl } from '../../../src/modules/seo-auditor/scanner/urlValidation';

describe('audit URL validation (SSRF and malformed input)', () => {
  it.each([
    ['ftp://example.com/file', /http and https/],
    ['file:///etc/passwd', /http and https/],
    ['javascript:alert(1)', /http and https/],
    ['https://user:pass@example.com/', /credentials/],
    ['', /required/],
    ['   ', /required/],
    ['https://exa mple.com/', /whitespace/],
    ['https://localhost/', /public host/],
    ['http://intranet/', /public host/],
  ])('rejects %s', async (url, msg) => {
    await expect(validateAuditUrl(url)).rejects.toThrow(msg);
  });

  it.each(['http://127.0.0.1/', 'http://10.0.0.5/admin', 'http://192.168.1.1/', 'http://169.254.169.254/latest/meta-data/', 'http://[::1]/', 'http://0.0.0.0/', 'https://example.com:22/'])('refuses unsafe target %s', async (url) => {
    await expect(validateAuditUrl(url)).rejects.toThrow();
  });

  it('rejects over-long URLs', async () => {
    await expect(validateAuditUrl(`https://example.com/${'a'.repeat(2100)}`)).rejects.toThrow(/longer than/);
  });

  it('accepts a public URL, assumes https when the scheme is omitted, and drops the fragment', async () => {
    const a = await validateAuditUrl('https://example.com/page?x=1#section');
    expect(a.url).toBe('https://example.com/page?x=1');
    const b = await validateAuditUrl('example.com/guide');
    expect(b).toEqual({ url: 'https://example.com/guide', schemeAssumed: true });
  });
});
