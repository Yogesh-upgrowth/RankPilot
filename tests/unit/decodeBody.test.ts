import { describe, expect, it } from 'vitest';
import { decodeBody } from '../../src/modules/scraper/utils/safeHttp';

const html = (meta: string) => Buffer.from(`<html><head><title>BERKSHIRE HATHAWAY INC.</title>${meta}</head><body><a href="/x">link</a></body></html>`, 'latin1');

describe('decodeBody (HTML encoding rules)', () => {
  it('treats a meta-declared UTF-16 / "unicode" charset as UTF-8, like browsers (old MSHTML pages)', () => {
    for (const label of ['unicode', 'utf-16', 'UTF-16LE', 'ucs-2']) {
      const text = decodeBody(html(`<meta content="text/html; charset=${label}" http-equiv="Content-Type">`), null);
      expect(text, label).toContain('<title>BERKSHIRE HATHAWAY INC.</title>');
    }
  });

  it('honours a real UTF-16 byte-order mark', () => {
    const le = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('<title>héllo</title>', 'utf16le')]);
    expect(decodeBody(le, null)).toContain('<title>héllo</title>');
    const be = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('<title>héllo</title>', 'utf16le').swap16()]);
    expect(decodeBody(be, null)).toContain('<title>héllo</title>');
  });

  it('prefers the HTTP charset, then the meta charset, and falls back to UTF-8', () => {
    const latin = Buffer.from('<title>caf\xe9</title>', 'latin1');
    expect(decodeBody(latin, 'text/html; charset=iso-8859-1')).toContain('café');
    expect(decodeBody(Buffer.from('<meta charset="iso-8859-1"><title>caf\xe9</title>', 'latin1'), null)).toContain('café');
    expect(decodeBody(Buffer.from('<title>café</title>', 'utf8'), null)).toContain('café');
    expect(decodeBody(Buffer.from('<title>x</title>'), 'text/html; charset=not-a-real-charset')).toContain('<title>x</title>');
  });
});
