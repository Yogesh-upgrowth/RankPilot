import type { Bucket } from '../../url-inventory/types';

/**
 * Work items from the URL inventory, grouped by URL template: on a data-driven site one fix in a template repairs every
 * page built from it, so "21,000 unit pages are discovered but not indexed" is one item, not 21,000.
 *
 *   technical (C)   Google cannot or may not index the pages (noindex, robots, 404, redirect, canonical, server error):
 *                   a developer task, with the reason Google gave and sample URLs.
 *   indexing (D)    crawled or discovered, not indexed: Google chose not to (thin, duplicate, weak internal links).
 *   no-impressions (B) indexed, never shown: the pages do not match what people search for, or nothing links to them.
 */

export interface TemplateCounts {
  template: string;
  total: number;
  impressions: number;
  A: number;
  B: number;
  C: number;
  D: number;
  unknown: number;
}

export interface WorkItem {
  kind: 'technical' | 'indexing' | 'no_impressions';
  key: string;
  template: string;
  title: string;
  summary: string;
  action: string;
  /** URLs affected */
  count: number;
  share: number;
  score: number;
  developerTask: boolean;
  samples: { url: string; reason: string; impressions: number }[];
}

const MIN_D = 5;
const MIN_B = 5;

const pct = (n: number) => `${Math.round(n * 100)}%`;

export function inventoryWorkItems(
  templates: TemplateCounts[],
  technical: { template: string; reason: string; n: number }[],
  samples: (template: string, bucket: Bucket) => { url: string; reason: string; impressions: number }[],
): WorkItem[] {
  const out: WorkItem[] = [];
  const byT = new Map(templates.map((t) => [t.template, t]));
  for (const r of technical) {
    const t = byT.get(r.template);
    if (!t || r.n < 1) continue;
    const reasonKey = r.reason.toLowerCase().replace(/[^a-z]+/g, '-').slice(0, 40);
    const noindexInSitemap = /noindex/i.test(r.reason);
    out.push({
      kind: 'technical',
      key: `technical:${r.template}:${reasonKey}`,
      template: r.template,
      title: `${r.n} URL${r.n === 1 ? '' : 's'} of ${r.template}: ${r.reason.replace(/\.$/, '')}`,
      summary: noindexInSitemap
        ? `${r.n} URL${r.n === 1 ? ' is' : 's are'} listed in a sitemap or shown in Search Console, but tell${r.n === 1 ? 's' : ''} Google not to index ${r.n === 1 ? 'it' : 'them'}. If the noindex is deliberate (for example a quality gate), the sitemap should not list ${r.n === 1 ? 'it' : 'them'}; if not, the noindex is a bug.`
        : `Google reported this for ${r.n} of the ${t.total} URLs of this template (${pct(r.n / Math.max(1, t.total))}).`,
      action: noindexInSitemap ? 'Make the sitemap and the noindex decision agree: drop intentionally noindexed URLs from the sitemap, or remove the noindex from pages that should rank.' : 'Fix the cause in the template or the server for these URLs, then let the inventory re-check them.',
      count: r.n,
      share: r.n / Math.max(1, t.total),
      score: r.n * (noindexInSitemap ? 1.2 : 1.5),
      developerTask: true,
      samples: samples(r.template, 'C'),
    });
  }
  for (const t of templates) {
    if (t.D >= MIN_D || (t.D >= 2 && t.D / Math.max(1, t.total) >= 0.2)) {
      out.push({
        kind: 'indexing',
        key: `indexing:${t.template}`,
        template: t.template,
        title: `${t.D} URL${t.D === 1 ? '' : 's'} of ${t.template} are crawled or discovered but not indexed`,
        summary: `${pct(t.D / Math.max(1, t.total))} of this template's ${t.total} URLs. Google found them and chose not to index them: usually pages that look alike (a template with little that is specific to each page), thin pages, or pages few internal links point to.`,
        action: 'Check the template\'s page-quality scores (originality, data, internal links). Make each page say something only it can say, link to them from strong pages, and keep deliberately thin variants out of the sitemap (noindex).',
        count: t.D,
        share: t.D / Math.max(1, t.total),
        score: t.D * 0.6,
        developerTask: false,
        samples: samples(t.template, 'D'),
      });
    }
    if (t.B >= MIN_B) {
      out.push({
        kind: 'no_impressions',
        key: `no_impressions:${t.template}`,
        template: t.template,
        title: `${t.B} URL${t.B === 1 ? '' : 's'} of ${t.template} are indexed but never shown in search`,
        summary: `${pct(t.B / Math.max(1, t.total))} of this template's URLs got no impressions in the period. They are indexed, so the cause is relevance: their titles and content do not match what people search for, or they target searches nobody makes.`,
        action: 'Compare these pages\' titles and headings with real queries for similar pages (see the query-term check), and link to them from pages that do get impressions.',
        count: t.B,
        share: t.B / Math.max(1, t.total),
        score: t.B * 0.3,
        developerTask: false,
        samples: samples(t.template, 'B'),
      });
    }
  }
  return out.sort((a, b) => b.score - a.score);
}
