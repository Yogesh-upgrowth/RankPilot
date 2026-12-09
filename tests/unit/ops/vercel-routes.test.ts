import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * On Vercel the static pages are served straight from public/ (vercel.json outputDirectory), not through the Express mounts in
 * src/app.ts. A link or asset path that only works under Express (for example /audit/, which Express maps to public/seo-audit)
 * therefore 404s on Vercel. This test resolves every root-relative link and asset of the static pages the way Vercel would:
 * redirects, then a file in public/, then rewrites.
 */

const ROOT = path.resolve(__dirname, '../../..');
const PUBLIC = path.join(ROOT, 'public');
const vercel = JSON.parse(fs.readFileSync(path.join(ROOT, 'vercel.json'), 'utf8')) as {
  outputDirectory: string;
  rewrites: { source: string; destination: string }[];
  redirects: { source: string; destination: string }[];
};

/** Vercel path patterns used in vercel.json: `:name` (one segment), `:name+` (one or more), `:name*` (zero or more). */
function compile(source: string): { re: RegExp; names: string[] } {
  const names: string[] = [];
  const body = source.replace(/[.]/g, '\\.').replace(/\/:(\w+)([+*]?)/g, (_m, name: string, mod: string) => {
    names.push(name);
    if (mod === '+') return '/(.+)';
    if (mod === '*') return '(?:/(.*))?';
    return '/([^/]+)';
  });
  return { re: new RegExp(`^${body}$`), names };
}

function apply(rule: { source: string; destination: string }, p: string): string | null {
  const { re, names } = compile(rule.source);
  const m = re.exec(p);
  if (!m) return null;
  let out = rule.destination;
  names.forEach((n, i) => {
    out = out.replace(new RegExp(`:${n}[+*]?`), m[i + 1] ?? '');
  });
  return out;
}

const isFile = (p: string) => {
  const f = path.join(PUBLIC, decodeURIComponent(p));
  if (!f.startsWith(PUBLIC)) return false;
  if (fs.existsSync(f) && fs.statSync(f).isFile()) return true;
  return fs.existsSync(path.join(f, 'index.html'));
};

/** Where a request path ends up on Vercel: 'function' (the API entry), 'file', or null (a 404). */
function resolve(raw: string, hops = 0): 'function' | 'file' | null {
  if (hops > 5) return null;
  const p = raw.split(/[?#]/)[0]!;
  for (const r of vercel.redirects) {
    const to = apply(r, p);
    if (to && to !== p) return resolve(to, hops + 1);
  }
  if (isFile(p)) return 'file';
  for (const r of vercel.rewrites) {
    const to = apply(r, p);
    if (!to) continue;
    if (to.startsWith('/api/')) return 'function';
    return isFile(to) ? 'file' : null;
  }
  return null;
}

function pages(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? pages(path.join(dir, e.name)) : e.name === 'index.html' ? [path.join(dir, e.name)] : []));
}

/** Root-relative href/src values in the HTML, and root-relative `href: '/...'` literals in the page scripts. */
function references(): { from: string; ref: string }[] {
  const out: { from: string; ref: string }[] = [];
  for (const file of pages(PUBLIC)) {
    const html = fs.readFileSync(file, 'utf8');
    for (const m of html.matchAll(/\b(?:href|src)="(\/[^"]*)"/g)) out.push({ from: path.relative(ROOT, file), ref: m[1]! });
    for (const js of fs.readdirSync(path.dirname(file)).filter((f) => f.endsWith('.js'))) {
      const code = fs.readFileSync(path.join(path.dirname(file), js), 'utf8');
      for (const m of code.matchAll(/\bhref:\s*'(\/[^']*)'/g)) out.push({ from: path.relative(ROOT, path.join(path.dirname(file), js)), ref: m[1]! });
    }
  }
  return out;
}

describe('vercel.json routes for the static pages', () => {
  it('serves public/ as the output directory', () => {
    expect(vercel.outputDirectory).toBe('public');
  });

  it('resolves every root-relative link and asset of the static pages', () => {
    const refs = references();
    expect(refs.length).toBeGreaterThan(5);
    const broken = refs.filter((r) => resolve(r.ref) === null).map((r) => `${r.from}: ${r.ref}`);
    expect(broken).toEqual([]);
  });

  it('serves the audit UI and its assets at /audit/, as Express does', () => {
    expect(resolve('/audit')).toBe('file');
    expect(resolve('/audit/')).toBe('file');
    expect(resolve('/audit/styles.css')).toBe('file');
    expect(resolve('/audit/app.js')).toBe('file');
    expect(resolve('/audit/plan.js')).toBe('file');
  });

  it('sends API paths to the function and keeps a missing file a 404', () => {
    expect(resolve('/api/v1/seo-audits')).toBe('function');
    expect(resolve('/analyze/does-not-exist.js')).toBeNull();
    expect(resolve('/audit/does-not-exist.js')).toBeNull();
  });
});
