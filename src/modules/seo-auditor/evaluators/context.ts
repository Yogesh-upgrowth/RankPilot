import { ARTICLE_CONTENT_TYPES, type AuditInput, type KnowledgeBase, type Outcome, type ScanEvidence, type UnverifiableKind } from '../types';

/** Everything an evaluator may look at. Evaluators are pure functions of this context. */
export interface EvalContext {
  input: AuditInput;
  scan: ScanEvidence;
  kb: KnowledgeBase;
  /** thresholds from scoring-config.json */
  th: Record<string, number>;
  title: string | null;
  metaDescription: string | null;
  h1s: string[];
  mainText: string;
  mainWords: number;
  paragraphs: string[];
  /** All visible text the scanner extracted (title, headings, body paragraphs, lists, link text, image alt) */
  visibleText: string;
  /** significant terms of the target keyword (lower-case, singularised), or null when none was supplied */
  keywordTerms: string[] | null;
}

// ---------------------------------------------------------------- outcome helpers
export const pass = (reason: string, o: Partial<Outcome> = {}): Outcome => ({ status: 'passed', reason, ...o });
export const warn = (reason: string, recommendation: string, o: Partial<Outcome> = {}): Outcome => ({ status: 'warning', reason, recommendation, ...o });
export const fail = (reason: string, recommendation: string, o: Partial<Outcome> = {}): Outcome => ({ status: 'failed', reason, recommendation, ...o });
export const notApplicable = (reason: string, o: Partial<Outcome> = {}): Outcome => ({ status: 'not_applicable', reason, ...o });
export const notVerifiable = (reason: string, kind: UnverifiableKind, o: Partial<Outcome> = {}): Outcome => ({ status: 'not_verifiable', reason, unverifiableKind: kind, ...o });

// ---------------------------------------------------------------- text helpers
export const STOP_WORDS = new Set(
  ('a an the and or but if then else of to in on at by for with from as is are was were be been being it its this that these those you your we our they their he she his her i me my not no do does did can could should would will just so than too very about into over under up down out off more most other some such only own same also how what which who whom when where why all any both each few ' +
    'vs via per etc').split(/\s+/),
);

const WORD_RE = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;
export const tokenize = (s: string): string[] => (s.toLowerCase().match(WORD_RE) ?? []).map((w) => w.replace(/^['’-]+|['’-]+$/g, '')).filter(Boolean);

/** Light singularisation so "audits" matches "audit". Only for words that are long enough to be safe. */
export const stem = (w: string): string => {
  if (w.length > 4 && w.endsWith('ies')) return `${w.slice(0, -3)}y`;
  if (w.length > 4 && w.endsWith('es') && /(s|x|z|ch|sh)es$/.test(w)) return w.slice(0, -2);
  if (w.length > 3 && w.endsWith('s') && !w.endsWith('ss')) return w.slice(0, -1);
  return w;
};

export const significantTerms = (s: string): string[] => {
  const all = tokenize(s);
  const sig = all.filter((w) => !STOP_WORDS.has(w) && (w.length > 1 || /\p{N}/u.test(w)));
  return [...new Set((sig.length ? sig : all).map(stem))];
};

export const termSet = (s: string): Set<string> => new Set(tokenize(s).map(stem));

export interface TermMatch {
  level: 'full' | 'partial' | 'none';
  present: string[];
  missing: string[];
  /** the keyword appears as a contiguous phrase */
  phrase: boolean;
}

export function matchTerms(terms: string[], text: string, rawKeyword?: string): TermMatch {
  const set = termSet(text);
  const present = terms.filter((t) => set.has(t));
  const missing = terms.filter((t) => !set.has(t));
  const phrase = rawKeyword ? text.toLowerCase().includes(rawKeyword.toLowerCase().trim()) : false;
  return { level: missing.length === 0 ? 'full' : present.length === 0 ? 'none' : 'partial', present, missing, phrase };
}

export const clip = (s: string | null | undefined, n = 160): string => {
  const t = (s ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1)}…` : t;
};

// ---------------------------------------------------------------- page-type helpers
const ARTICLE_LD = /^(Article|NewsArticle|BlogPosting|TechArticle|ScholarlyArticle|Report)$/;

/**
 * True when authorship, dates and sources are expected: the caller said so through contentType, or (when no
 * contentType was given) the page declares itself an article through structured data or og:type.
 */
export function isArticlePage(ctx: EvalContext): { article: boolean; basis: string } {
  const ct = ctx.input.contentType;
  if (ct) return { article: ARTICLE_CONTENT_TYPES.includes(ct), basis: `content type supplied: ${ct}` };
  const types = ctx.scan.page.structuredData.schemaTypes;
  if (types.some((t) => ARTICLE_LD.test(t))) return { article: true, basis: 'structured data declares an Article type' };
  if ((ctx.scan.extras.ogType ?? '').toLowerCase() === 'article') return { article: true, basis: 'og:type is article' };
  return { article: false, basis: 'no content type supplied and none detected' };
}

// ---------------------------------------------------------------- robots directive parsing
const DIRECTIVES = new Set(['all', 'noindex', 'nofollow', 'none', 'nosnippet', 'noarchive', 'notranslate', 'noimageindex', 'indexifembedded', 'max-snippet', 'max-image-preview', 'max-video-preview', 'unavailable_after', 'nocache']);

export interface RobotsDirectives {
  noindex: boolean;
  nosnippet: boolean;
  maxSnippetZero: boolean;
  unavailableAfter: Date | null;
  expired: boolean;
  /** directive strings that applied to Googlebot, with where they came from */
  applied: { source: string; value: string }[];
}

const GOOGLE_AGENTS = new Set(['googlebot', 'robots']);

/**
 * Parses meta robots / googlebot values and the X-Robots-Tag header for the directives that apply to Googlebot.
 * A directive prefixed with another crawler's name (for example "bingbot: noindex") does not apply.
 */
export function parseRobots(sources: { source: string; value: string | null }[], now = new Date()): RobotsDirectives {
  const out: RobotsDirectives = { noindex: false, nosnippet: false, maxSnippetZero: false, unavailableAfter: null, expired: false, applied: [] };
  for (const { source, value } of sources) {
    if (!value) continue;
    // unavailable_after carries a date that may itself contain a comma ("Sat, 25 Jun 2030 ..."); pull it out first.
    let remaining = value;
    const ua = /unavailable_after\s*:\s*((?:[A-Za-z]{3,9},\s*)?[0-9A-Za-z:+\-/. ]+)/i.exec(remaining);
    if (ua) {
      const d = new Date(ua[1]!.trim());
      if (!Number.isNaN(d.getTime())) {
        out.unavailableAfter = d;
        out.applied.push({ source, value: `unavailable_after: ${ua[1]!.trim()}` });
        if (d.getTime() < now.getTime()) {
          out.expired = true;
          out.noindex = true;
        }
      }
      remaining = remaining.replace(ua[0], '');
    }
    let agent: string | null = null;
    for (const rawToken of remaining.split(',')) {
      let token = rawToken.trim().toLowerCase();
      if (!token) continue;
      const m = /^([a-z0-9_-]+)\s*:\s*(.+)$/.exec(token);
      if (m && !DIRECTIVES.has(m[1]!) ) {
        agent = m[1]!; // "googlebot: noindex" starts an agent scope
        token = m[2]!.trim();
      }
      if (agent && !GOOGLE_AGENTS.has(agent)) continue;
      const [name, ...rest] = token.split(/\s*:\s*/);
      const arg = rest.join(':').trim();
      if (name === 'noindex' || name === 'none') out.noindex = true;
      if (name === 'nosnippet') out.nosnippet = true;
      if (name === 'max-snippet' && arg === '0') out.maxSnippetZero = true;
      if (DIRECTIVES.has(name!) && ['noindex', 'none', 'nosnippet', 'max-snippet'].includes(name!)) out.applied.push({ source, value: token });
      void arg;
    }
  }
  return out;
}

export function robotsFor(ctx: EvalContext): RobotsDirectives {
  const s = ctx.scan;
  return parseRobots([
    { source: 'robots meta tag', value: s.page.seo.robots.raw },
    { source: 'X-Robots-Tag header', value: s.xRobotsTag },
  ]);
}

// ---------------------------------------------------------------- structured data helpers
export function jsonLdItems(jsonLd: unknown[]): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  const walk = (n: unknown, depth = 0) => {
    if (!n || typeof n !== 'object' || depth > 8) return;
    if (Array.isArray(n)) return n.forEach((x) => walk(x, depth + 1));
    const o = n as Record<string, unknown>;
    out.push(o);
    for (const v of Object.values(o)) if (v && typeof v === 'object') walk(v, depth + 1);
  };
  walk(jsonLd);
  return out;
}

export const typesOf = (o: Record<string, unknown>): string[] => {
  const t = o['@type'];
  return typeof t === 'string' ? [t] : Array.isArray(t) ? t.filter((x): x is string => typeof x === 'string') : [];
};

export const hasValue = (v: unknown): boolean => {
  if (v === null || v === undefined) return false;
  if (typeof v === 'string') return v.trim().length > 0;
  if (Array.isArray(v)) return v.length > 0;
  return true;
};

const TWO_LEVEL_SUFFIXES = new Set(['co.uk', 'org.uk', 'ac.uk', 'gov.uk', 'me.uk', 'com.au', 'net.au', 'org.au', 'edu.au', 'gov.au', 'co.in', 'net.in', 'org.in', 'co.jp', 'ne.jp', 'or.jp', 'co.nz', 'org.nz', 'com.br', 'com.cn', 'com.mx', 'com.tr', 'com.sg', 'com.hk', 'co.za', 'co.kr']);

/** The registrable domain of a host (example.co.uk for www.example.co.uk): a small, dependency-free approximation of eTLD+1. */
export function registrableDomain(host: string): string {
  const h = host.toLowerCase().replace(/\.$/, '');
  if (/^\d+\.\d+\.\d+\.\d+$/.test(h) || h.includes(':')) return h;
  const parts = h.split('.');
  if (parts.length <= 2) return h;
  return TWO_LEVEL_SUFFIXES.has(parts.slice(-2).join('.')) ? parts.slice(-3).join('.') : parts.slice(-2).join('.');
}

/** Flesch reading ease for English text (syllables estimated by vowel groups). */
export function fleschReadingEase(text: string): number | null {
  const sentences = text.split(/[.!?]+(?:\s|$)/).filter((s) => s.trim().length > 0);
  const wordsList = tokenize(text).filter((w) => /^[a-z'’-]+$/.test(w));
  if (sentences.length === 0 || wordsList.length === 0) return null;
  const syllables = wordsList.reduce((n, w) => {
    const g = w.replace(/e$/, '').match(/[aeiouy]+/g);
    return n + Math.max(1, g ? g.length : 1);
  }, 0);
  return 206.835 - 1.015 * (wordsList.length / sentences.length) - 84.6 * (syllables / wordsList.length);
}
