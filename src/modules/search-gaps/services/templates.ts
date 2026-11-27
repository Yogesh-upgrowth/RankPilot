import type { Gap, GapKind, ScanPage } from '../types';

/** A fix that repeats across pages built from the same template, shown once instead of once per page. */
export interface TemplateFix {
  /** the URL shape the pages share, e.g. /project-listing/gurgaon/sectors/* */
  pattern: string;
  kind: GapKind;
  term: string;
  /** scanned pages of this pattern that have this gap / all scanned pages of this pattern */
  pagesWithGap: number;
  pagesScanned: number;
  urls: string[];
  /** one concrete page with the text its data would produce, so a developer can see what the template should output */
  example: { url: string; proposed: string | null };
  /** the fix written as a rule for the template */
  rule: string;
  /** all pages that have this gap, in impressions order, with how many impressions they get together */
  impressions: number;
}

/** Last path segments that name a variant of a page rather than the page itself ("/project-listing/gurgaon/some-project/flat"). */
const VARIANT_TAILS = new Set(['flat', 'flats', 'residential', 'commercial', 'rent', 'luxury', 'resale', 'sale', 'buy']);

/** The shape a URL shares with its siblings: the page-specific segment is replaced by "*". */
export function templatePattern(url: string): string {
  let path = '/';
  try {
    path = new URL(url).pathname.replace(/\/+$/, '') || '/';
  } catch {
    return url;
  }
  const segs = path.split('/').filter(Boolean);
  if (segs.length === 0) return '/';
  if (segs.length === 1) return `/${segs[0]}`; // a top-level page is its own template
  const last = segs[segs.length - 1]!;
  if (VARIANT_TAILS.has(last.toLowerCase()) && segs.length >= 3) return `/${[...segs.slice(0, -2), '*', last].join('/')}`;
  return `/${[...segs.slice(0, -1), '*'].join('/')}`;
}

const kindText: Record<GapKind, string> = { description: 'meta description', title: 'title', answer_block: 'line directly under the main heading' };

/**
 * Groups gaps that repeat across pages of one URL pattern. Needs at least `minPages` pages with the same kind and term on the same
 * pattern. The count of pages scanned on the pattern is given so the reader sees "5 of 6", not just "5".
 */
export function groupTemplates(pages: ScanPage[], minPages = 2): TemplateFix[] {
  const scanned = new Map<string, number>();
  const byKey = new Map<string, { pattern: string; kind: GapKind; term: string; items: { page: ScanPage; gap: Gap }[] }>();
  for (const p of pages) {
    if (p.status !== 'gap' && p.status !== 'no_gap') continue;
    const pattern = templatePattern(p.url);
    scanned.set(pattern, (scanned.get(pattern) ?? 0) + 1);
    for (const g of p.gaps ?? []) {
      const key = `${pattern}|${g.kind}|${g.term}`;
      const e = byKey.get(key) ?? { pattern, kind: g.kind, term: g.term, items: [] };
      e.items.push({ page: p, gap: g });
      byKey.set(key, e);
    }
  }
  const out: TemplateFix[] = [];
  for (const e of byKey.values()) {
    if (e.items.length < minPages) continue;
    const sorted = [...e.items].sort((a, b) => b.page.impressions - a.page.impressions);
    const best = sorted.find((x) => x.gap.proposed) ?? sorted[0]!;
    const where = e.kind === 'answer_block' ? 'directly under the main heading' : `in the ${kindText[e.kind]}`;
    out.push({
      pattern: e.pattern,
      kind: e.kind,
      term: e.term,
      pagesWithGap: e.items.length,
      pagesScanned: scanned.get(e.pattern) ?? e.items.length,
      urls: sorted.map((x) => x.page.url),
      example: { url: best.page.url, proposed: best.gap.proposed },
      rule: `On every page matching ${e.pattern}, state the page's own "${e.term}" ${where}, using the value your data already holds for that page.`,
      impressions: sorted.reduce((n, x) => n + x.page.impressions, 0),
    });
  }
  return out.sort((a, b) => b.impressions - a.impressions || b.pagesWithGap - a.pagesWithGap);
}
