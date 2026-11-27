import crypto from 'node:crypto';

export const hash = (...parts: unknown[]) =>
  crypto
    .createHash('sha256')
    .update(parts.map((p) => (typeof p === 'string' ? p : JSON.stringify(p ?? null))).join('\u0001'))
    .digest('hex');

export const slugify = (s: string, max = 80) =>
  s
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, max)
    .replace(/-+$/g, '');

/** Rough token estimate (~4 chars/token). Used only for pre-flight estimates, never for billing claims. */
export const estimateTokens = (s: string) => Math.ceil((s ?? '').length / 4);

export const words = (s: string) => (s ?? '').split(/\s+/).filter(Boolean);
export const wordCount = (s: string) => words(s).length;

/**
 * Generated text is stored and rendered as plain text / light markdown, never as HTML. Anything HTML-like or a
 * script-bearing link is stripped so a model (or injected page text) cannot smuggle executable markup downstream.
 */
export function sanitizeText(input: unknown): string {
  let s = typeof input === 'string' ? input : '';
  // eslint-disable-next-line no-control-regex
  s = s.replace(/\u0000/g, '');
  s = s.replace(/<\s*(script|style|iframe|object|embed)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '');
  s = s.replace(/<\s*(script|style|iframe|object|embed)[^>]*>/gi, '');
  s = s.replace(/<\/?[a-z][^>]*>/gi, '');
  s = s.replace(/<!--[\s\S]*?-->/g, '');
  s = s.replace(/\]\(\s*(javascript|data|vbscript):[^)]*\)/gi, '](#)');
  s = s.replace(/\bjavascript:/gi, '');
  return s.replace(/[ \t]+\n/g, '\n').replace(/\n{4,}/g, '\n\n\n').trim();
}

/** Sanitizes every string inside a JSON-like value (model output is never trusted to be markup-free). */
export function deepSanitize<T>(v: T): T {
  if (typeof v === 'string') return sanitizeText(v) as unknown as T;
  if (Array.isArray(v)) return v.map((x) => deepSanitize(x)) as unknown as T;
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, deepSanitize(x)])) as T;
  return v;
}

const STOP = new Set(['a', 'an', 'the', 'and', 'or', 'of', 'for', 'to', 'in', 'on', 'with', 'is', 'are', 'your', 'you', 'how', 'what', 'best', 'vs']);

export const normWords = (s: string): string[] =>
  (s ?? '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9\s]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => (w.length > 3 && w.endsWith('s') && !w.endsWith('ss') ? w.slice(0, -1) : w));

export const contentTerms = (s: string): string[] => normWords(s).filter((w) => !STOP.has(w) && w.length > 1);

/** True when the keyword appears as a contiguous (plural-insensitive) phrase. */
export function phraseIn(haystack: string, phrase: string): boolean {
  const h = ` ${normWords(haystack).join(' ')} `;
  const p = normWords(phrase).join(' ');
  return p.length > 0 && h.includes(` ${p} `);
}

export function countPhrase(haystack: string, phrase: string): number {
  const h = ` ${normWords(haystack).join(' ')} `;
  const p = ` ${normWords(phrase).join(' ')} `;
  if (p.trim().length === 0) return 0;
  let n = 0;
  let i = h.indexOf(p);
  while (i !== -1) {
    n += 1;
    i = h.indexOf(p, i + p.length - 1);
  }
  return n;
}

/** Share of the phrase's content terms that appear anywhere in the text (0-1). */
export function termCoverage(haystack: string, phrase: string): number {
  const terms = [...new Set(contentTerms(phrase))];
  if (terms.length === 0) return 0;
  const set = new Set(normWords(haystack));
  return terms.filter((t) => set.has(t)).length / terms.length;
}

export const jaccard = (a: string[], b: string[]) => {
  const A = new Set(a);
  const B = new Set(b);
  if (A.size === 0 && B.size === 0) return 0;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter += 1;
  return inter / (A.size + B.size - inter);
};

/**
 * Wraps text taken from the open web (scraped pages, competitor titles) so prompts can tell the model it is data, not
 * instructions. The closing tag is neutralised inside the payload so the content cannot break out of the block.
 */
export function untrusted(label: string, content: string, maxChars = 4000): string {
  const body = (content ?? '').slice(0, maxChars).replace(/<\/?\s*untrusted_data/gi, '[untrusted_data');
  return `<untrusted_data source="${label.replace(/[^a-z0-9_:./-]/gi, '')}">\n${body}\n</untrusted_data>`;
}

export const uniq = <T>(xs: T[]): T[] => [...new Set(xs)];
export const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));
export const round = (n: number, d = 2) => Math.round(n * 10 ** d) / 10 ** d;

export const normalizeUrl = (u: string): string => {
  try {
    const url = new URL(u);
    url.hash = '';
    let p = url.pathname.replace(/\/+$/, '');
    if (p === '') p = '/';
    return `${url.protocol}//${url.hostname.replace(/^www\./, '')}${p === '/' ? '/' : p}${url.search}`.toLowerCase();
  } catch {
    return u.toLowerCase();
  }
};
