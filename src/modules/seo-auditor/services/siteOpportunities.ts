import type { ImprovementOpportunity, SeoAuditReport } from '../types';
import type { CrossPageFinding } from '../types/site';

interface Page {
  url: string;
  report: SeoAuditReport;
}

const INDEXING_RULES = ['TECH-001', 'TECH-002', 'TECH-003', 'TECH-004', 'TECH-010'];
const THIN_WORDS = 150;

const key = (u: string): string => {
  try {
    const x = new URL(u);
    return `${x.hostname.replace(/^www\./, '')}${x.pathname.replace(/\/+$/, '') || '/'}`;
  } catch {
    return u;
  }
};

const status = (p: Page, id: string) => p.report.ruleResults.find((r) => r.ruleId === id)?.status;
const words = (p: Page) => p.report.extracted.mainContent.wordCount;

/**
 * The site-level to-do list, built only from the audited pages. Several of these (near-duplicates, shared canonicals, thin or weakly
 * linked pages) are visible only across pages, which is why a clean page-by-page score can still hide the work that matters for
 * indexing and ranking. It never changes a score. A sample is not the whole site: every item says which audited pages it concerns.
 */
export function buildSiteOpportunities(pages: Page[], crossPage: CrossPageFinding[]): ImprovementOpportunity[] {
  const out: ImprovementOpportunity[] = [];
  const urls = (ps: Page[]) => ps.map((p) => p.url);

  const blockers = pages.filter((p) => INDEXING_RULES.some((id) => status(p, id) === 'failed'));
  if (blockers.length) {
    out.push({
      id: 'indexing-blockers',
      title: `Fix what keeps ${blockers.length} page${blockers.length === 1 ? '' : 's'} out of the index`,
      why: 'A page that is blocked, noindexed, redirected elsewhere or an empty app shell cannot be indexed as itself, so nothing else about it matters until this is fixed.',
      action: "Open each page's failed checks (noindex, robots.txt block, JavaScript redirect, empty initial HTML) and fix those first.",
      impact: 'high',
      kind: 'fix',
      evidence: `${blockers.length} of ${pages.length} audited pages fail an indexing check.`,
      ruleIds: INDEXING_RULES.filter((id) => blockers.some((p) => status(p, id) === 'failed')),
      urls: urls(blockers),
    });
  }

  for (const c of crossPage.filter((x) => x.id === 'near_duplicate_content')) {
    out.push({
      id: 'near-duplicate-content',
      title: `Make ${c.urls.length} near-duplicate pages substantially different`,
      why: 'Google groups pages with largely the same content and shows one of them, so the others can be left out of the index or rank poorly.',
      action: 'Give each page its own substance: facts specific to that page (local details, prices, figures), its own FAQ and its own examples. Do not only swap the name in a template. If two pages cannot be made different, merge them and redirect one to the other.',
      impact: 'high',
      kind: 'fix',
      evidence: c.value,
      ruleIds: [],
      urls: c.urls,
    });
  }

  for (const c of crossPage.filter((x) => x.id === 'shared_canonical')) {
    out.push({
      id: 'shared-canonical',
      title: `Give ${c.urls.length} pages their own canonical`,
      why: 'A canonical tells Google which URL is the preferred copy. Pages that all point to one URL are treated as copies of it and are not indexed on their own.',
      action: "Set each page's canonical to its own URL unless it really is a duplicate of another.",
      impact: 'high',
      kind: 'fix',
      evidence: c.explanation,
      ruleIds: ['TECH-008'],
      urls: c.urls,
    });
  }

  const dupMeta = crossPage.filter((x) => x.id === 'duplicate_title' || x.id === 'duplicate_meta_description' || x.id === 'duplicate_h1');
  if (dupMeta.length) {
    const set = [...new Set(dupMeta.flatMap((c) => c.urls))];
    out.push({
      id: 'unique-titles',
      title: `Write a unique title, description and main heading for ${set.length} pages`,
      why: 'Titles and descriptions that repeat across pages do not tell Google or searchers what is different about each page.',
      action: 'Rewrite them so each one states what is specific to that page.',
      impact: 'medium',
      kind: 'fix',
      evidence: dupMeta.map((c) => `${c.id.replace(/_/g, ' ')}: ${c.urls.length} pages`).join('; '),
      ruleIds: ['ONP-002', 'ONP-006'],
      urls: set,
    });
  }

  const thin = pages.filter((p) => words(p) > 0 && words(p) < THIN_WORDS).sort((a, b) => words(a) - words(b));
  if (thin.length) {
    out.push({
      id: 'thin-pages',
      title: `Add real content to ${thin.length} thin page${thin.length === 1 ? '' : 's'}`,
      why: 'Google sets no word count, but a page with very little text rarely answers a query better than the pages that rank.',
      action: 'Add what searchers need on that page: specifics, examples, FAQs, data. Shortest first.',
      impact: 'medium',
      kind: 'fix',
      evidence: thin.slice(0, 4).map((p) => `${key(p.url)} (${words(p)} words)`).join('; '),
      ruleIds: ['CQ-001'],
      urls: urls(thin),
    });
  }

  const broken = pages.filter((p) => ['warning', 'failed'].includes(status(p, 'LNK-004') ?? ''));
  if (broken.length) {
    out.push({
      id: 'broken-links',
      title: `Fix broken links on ${broken.length} page${broken.length === 1 ? '' : 's'}`,
      why: 'Broken links waste crawl time and are a poor experience. Only the first links on each page are checked, so more may exist.',
      action: "Open each page's link check, then fix or remove the broken destinations. Re-audit to check the rest.",
      impact: 'medium',
      kind: 'fix',
      evidence: `${broken.length} of ${pages.length} audited pages have at least one broken link.`,
      ruleIds: ['LNK-004'],
      urls: urls(broken),
    });
  }

  // pages in the sample that no other audited page links to (only meaningful with enough pages)
  if (pages.length >= 5) {
    const linked = new Set<string>();
    for (const p of pages) {
      for (const l of p.report.extracted.links.items) {
        if (!l.isInternal) continue;
        try {
          linked.add(`${key(p.url)}>${key(new URL(l.href, p.url).toString())}`);
        } catch {
          /* ignore a malformed href */
        }
      }
    }
    const inbound = (p: Page) => pages.some((o) => o !== p && linked.has(`${key(o.url)}>${key(p.url)}`));
    const orphans = pages.filter((p) => new URL(p.url).pathname.replace(/\/+$/, '') !== '' && !inbound(p));
    if (orphans.length) {
      out.push({
        id: 'weakly-linked',
        title: `Link to ${orphans.length} page${orphans.length === 1 ? '' : 's'} that no other audited page links to`,
        why: 'Google finds pages mostly through links and treats pages linked from important pages as more important.',
        action: "Link to each from a relevant hub or related page with descriptive anchor text. Check Search Console's links report: pages outside this sample may already link to them.",
        impact: 'medium',
        kind: 'optional',
        evidence: `Within the ${pages.length} audited pages, none of the other pages links to these. Only the first links on each page are read, so treat this as a lead, not a proof.`,
        ruleIds: ['LNK-001'],
        urls: urls(orphans),
      });
    }
  }

  const optional = pages.filter((p) => {
    const r = p.report.ruleResults.find((x) => x.ruleId === 'SD-005');
    return r?.status === 'passed' && /optional/i.test(r.reason);
  });
  if (optional.length) {
    out.push({
      id: 'optional-structured-data',
      title: `Add optional structured-data properties on ${optional.length} page${optional.length === 1 ? '' : 's'} where accurate`,
      why: 'Google lists them as recommended, not required.',
      action: 'Add only properties you can fill truthfully, ideally once in the shared template.',
      impact: 'low',
      kind: 'optional',
      evidence: `${optional.length} of ${pages.length} audited pages lack some recommended properties.`,
      ruleIds: ['SD-005'],
      urls: urls(optional),
    });
  }

  out.push({
    id: 'search-console',
    title: 'Connect Search Console to see real index status and rankings',
    why: 'Google alone knows which of these pages are indexed, which canonical it chose, and which queries each page ranks for. Without it, the work above is evidence-based but unconfirmed.',
    action: 'Check Page indexing and URL Inspection for the pages above. Direct Search Console data is not connected to RankPilot yet.',
    impact: 'high',
    kind: 'needs_data',
    evidence: 'Search Console data is not part of this audit.',
    ruleIds: [],
  });

  const order = { high: 0, medium: 1, low: 2 } as const;
  return out.sort((a, b) => order[a.impact] - order[b.impact]);
}
