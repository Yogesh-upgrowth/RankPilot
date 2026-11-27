/** Finds the Next.js file(s) that render a URL, from the repository's file list alone (no code is read). */
export interface RouteCandidate { file: string; score: number; dynamic: boolean }

const PAGE_EXT = '(?:tsx|jsx|ts|js|mdx)';

/** The URL segments a page file serves, with route groups `(x)` and parallel slots `@x` removed; null when the file is not a page. */
export function routeSegments(file: string): string[] | null {
  const app = new RegExp(`^(?:src/)?app/(?:(.*)/)?page\\.${PAGE_EXT}$`).exec(file);
  if (app) return (app[1] ?? '').split('/').filter((s) => s && !/^\(.*\)$/.test(s) && !s.startsWith('@'));
  const pages = new RegExp(`^(?:src/)?pages/(.+)\\.${PAGE_EXT}$`).exec(file);
  if (pages) {
    const parts = pages[1]!.split('/');
    if (parts[0] === 'api' || parts[parts.length - 1]!.startsWith('_')) return null;
    if (parts[parts.length - 1] === 'index') parts.pop();
    return parts;
  }
  return null;
}

/** How well a route pattern fits the URL path segments, or null when it does not fit. Static segments score highest. */
export function matchRoute(pattern: string[], url: string[]): { score: number; dynamic: boolean } | null {
  let score = 0;
  let dynamic = false;
  for (let i = 0; i < pattern.length; i++) {
    const p = pattern[i]!;
    if (/^\[\[?\.\.\./.test(p)) { dynamic = true; return i <= url.length ? { score: score - 5, dynamic } : null; }
    if (i >= url.length) return null;
    if (/^\[.+\]$/.test(p)) { dynamic = true; score -= 1; continue; }
    if (p.toLowerCase() !== url[i]!.toLowerCase()) return null;
    score += 10;
  }
  return pattern.length === url.length ? { score, dynamic } : null;
}

export function locatePages(paths: string[], pageUrl: string): RouteCandidate[] {
  const urlSegs = new URL(pageUrl).pathname.split('/').filter(Boolean).map((s) => decodeURIComponent(s));
  const out: RouteCandidate[] = [];
  for (const file of paths) {
    const segs = routeSegments(file);
    if (!segs) continue;
    const m = matchRoute(segs, urlSegs);
    if (m) out.push({ file, ...m });
  }
  return out.sort((a, b) => b.score - a.score).slice(0, 3);
}

const EXTS = ['', '.ts', '.tsx', '.js', '.jsx', '/index.ts', '/index.tsx', '/index.js'];
const RELEVANT = /seo|meta|title|head|masthead|hero|intro|copy|content/i;

/** Files the page imports that look like they hold titles, descriptions or the page's opening content (at most 3). */
export function relatedFiles(source: string, pageFile: string, allPaths: string[]): string[] {
  const set = new Set(allPaths);
  const dir = pageFile.split('/').slice(0, -1);
  const out: string[] = [];
  for (const m of source.matchAll(/from\s+['"]([^'"]+)['"]/g)) {
    const spec = m[1]!;
    let base: string | null = null;
    if (spec.startsWith('@/')) base = spec.slice(2);
    else if (spec.startsWith('.')) {
      const parts = [...dir];
      for (const s of spec.split('/')) { if (s === '..') parts.pop(); else if (s !== '.') parts.push(s); }
      base = parts.join('/');
    }
    if (!base) continue;
    const roots = spec.startsWith('@/') ? ['', 'src/'] : [''];
    const hit = roots.flatMap((r) => EXTS.map((e) => `${r}${base}${e}`)).find((c) => set.has(c));
    if (hit && !out.includes(hit) && hit !== pageFile && RELEVANT.test(hit.split('/').pop()!)) out.push(hit);
    if (out.length >= 3) break;
  }
  return out;
}
