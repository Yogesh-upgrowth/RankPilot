import type { PageMetrics } from '../../search-console/engine/opportunities';
import type { SeoAuditReport } from '../../seo-auditor/types';
import { queryTermReport, type SiteTermStats } from '../../seo-improvement-strategist/engine/searchAware';
import { detectClaims } from './claims';
import { blindedTokens, closestTwin, shingleSet, stockPhrases, subjectOf } from './originality';

/**
 * The page quality model: every audited page scored 0-100 on what makes a page worth Google's attention and a buyer's
 * time, with each finding naming the fix. Seven dimensions:
 *
 *   originality   (20)  says something only this page can say: not a template with the names swapped, no stock phrases
 *   specificity   (20)  concrete, checkable facts: figures with units, named places and projects, a dated update
 *   intent        (15)  answers what its searchers actually ask (from Search Console queries)
 *   media         (15)  images that are its own, described (alt text), sized, light, not reused across the site
 *   links         (10)  internal links that help (descriptive anchors), and pages that link to it
 *   trust         (10)  who wrote it, when it was updated, where figures come from; no forbidden claims
 *   structure     (10)  one H1, ordered headings, readable paragraphs, enough depth
 *
 * Deterministic and explainable: the same page always gets the same score, and every point lost has a finding.
 */

export type DimensionId = 'originality' | 'specificity' | 'intent' | 'media' | 'links' | 'trust' | 'structure';

export const WEIGHTS: Record<DimensionId, number> = { originality: 20, specificity: 20, intent: 15, media: 15, links: 10, trust: 10, structure: 10 };
export const DIMENSION_LABELS: Record<DimensionId, string> = {
  originality: 'Originality',
  specificity: 'Specific facts and data',
  intent: 'Answers what searchers ask',
  media: 'Images',
  links: 'Internal links',
  trust: 'Trust (author, date, sources)',
  structure: 'Structure and readability',
};

export interface QualityFinding {
  id: string;
  dimension: DimensionId;
  severity: 'high' | 'medium' | 'low';
  title: string;
  detail: string;
  action: string;
}

export interface DimensionScore {
  id: DimensionId;
  label: string;
  score: number;
  weight: number;
  /** false when the dimension could not be judged (e.g. no Search Console data): it counts as neutral */
  assessed: boolean;
}

export interface QualityReport {
  url: string;
  score: number;
  grade: 'excellent' | 'good' | 'fair' | 'weak' | 'poor';
  dimensions: DimensionScore[];
  findings: QualityFinding[];
  strengths: string[];
  signals: Record<string, number | string | boolean | null>;
}

export interface QualityPeer {
  url: string;
  text: string;
  title: string | null;
  h1: string | null;
  images: string[];
  links: string[];
}

export interface QualityInput {
  url: string;
  report: SeoAuditReport;
  /** other pages of the same site (for templated wording, reused images, inbound links) */
  peers?: QualityPeer[];
  gsc?: PageMetrics | null;
  site?: SiteTermStats;
  now?: number;
}

const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));
const lerp = (x: number, x0: number, x1: number, y0: number, y1: number) => (x <= x0 ? y0 : x >= x1 ? y1 : y0 + ((x - x0) / (x1 - x0)) * (y1 - y0));
const pct = (n: number) => `${Math.round(n * 100)}%`;
const pathOf = (u: string) => {
  try {
    const x = new URL(u);
    return `${x.hostname.toLowerCase()}${x.pathname.replace(/\/+$/, '') || '/'}`;
  } catch {
    return u;
  }
};

const GENERIC_ANCHORS = /^(?:click here|here|read more|more|view|view details|details|know more|learn more|see more|link|this|explore|check now|enquire now|contact)$/i;
const AUTHORITATIVE = /\b(?:gov\.in|nic\.in|haryanarera\.gov\.in|hrera|rera|haryana\.gov|dtcp|india\.gov|mohua|censusindia|rbi\.org\.in|wikipedia\.org)\b/i;
const FILENAME_ALT = /^[\w-]+\.(?:jpe?g|png|webp|avif|gif|svg)$|^(?:img|image|photo|picture|banner|dsc|pxl)[\s_-]*\d*$/i;

export function scorePageQuality(i: QualityInput): QualityReport {
  const ex = i.report.extracted;
  const text = ex.mainContent.text ?? '';
  const words = ex.mainContent.wordCount ?? text.split(/\s+/).filter(Boolean).length;
  const title = ex.seo.title ?? null;
  const h1s = ex.headings.items.filter((h) => h.level === 1);
  const h1 = h1s[0]?.text ?? null;
  const findings: QualityFinding[] = [];
  const strengths: string[] = [];
  const signals: QualityReport['signals'] = { words };
  const find = (f: QualityFinding) => findings.push(f);
  const dims: Record<DimensionId, { score: number; assessed: boolean }> = {} as never;

  // ------------------------------------------------------------------ originality
  {
    let s = 100;
    const subject = subjectOf(i.url, title, h1);
    const own = shingleSet(blindedTokens(text, subject));
    const peers = (i.peers ?? []).filter((p) => pathOf(p.url) !== pathOf(i.url) && p.text.length > 200).map((p) => ({ url: p.url, shingles: shingleSet(blindedTokens(p.text, subjectOf(p.url, p.title, p.h1))) }));
    const twin = own.size >= 20 ? closestTwin(own, peers) : null;
    signals.templateOverlap = twin ? Math.round(twin.overlap * 100) / 100 : null;
    if (twin && twin.overlap >= 0.35) {
      s -= lerp(twin.overlap, 0.35, 0.9, 15, 70);
      find({
        id: 'templated-wording',
        dimension: 'originality',
        severity: twin.overlap >= 0.6 ? 'high' : 'medium',
        title: `${pct(twin.overlap)} of the wording repeats another page with only names and numbers changed`,
        detail: `Compared with ${twin.url}, after ignoring numbers and each page's own names, ${pct(twin.overlap)} of this page's word sequences are the same. Google treats such pages as near-duplicates and indexes few of them.`,
        action: 'Keep the shared data blocks, but add what only this page can say: its own figures and comparisons, the projects or streets it covers, a local fact a visitor cannot get from the sibling page.',
      });
    } else if (twin && peers.length) strengths.push('Its wording is its own, not a template shared with other pages.');
    const stock = stockPhrases(text);
    const perK = words ? (stock.length / words) * 1000 : 0;
    signals.stockPhrases = stock.length;
    if (stock.length >= 2 || perK >= 2) {
      s -= Math.min(35, 6 * stock.length);
      find({
        id: 'stock-phrases',
        dimension: 'originality',
        severity: stock.length >= 5 ? 'high' : 'medium',
        title: `${stock.length} stock phrase${stock.length === 1 ? '' : 's'} where a fact should be`,
        detail: `Found: ${[...new Set(stock)].slice(0, 6).map((x) => `"${x}"`).join(', ')}. Phrases like these appear on thousands of property pages and say nothing a buyer can check.`,
        action: 'Replace each with the specific fact it stands for (which amenities, how far, what the price is, compared with what).',
      });
    }
    if (words < 120) s -= 25;
    dims.originality = { score: clamp(s), assessed: true };
  }

  // ------------------------------------------------------------------ specificity
  {
    const figures = (text.match(/(?:₹|\brs\.?\s*)?\d[\d,]*(?:\.\d+)?\s*(?:%|crores?|cr\b|lakhs?|lacs?|sq\.?\s*ft|sqft|km|kms|m\b|acres?|bhk|minutes?|mins?|units|towers|floors|projects|listings)/gi) ?? []).length;
    const sentences = text.split(/(?<=[.!?])\s+/).filter((x) => x.length > 20);
    const dataSentences = sentences.filter((x) => (x.match(/\d/g) ?? []).length >= 2).length;
    const names = (text.match(/\b(?:[A-Z][a-z0-9]+(?:\s+[A-Z][a-z0-9]+){1,3})\b/g) ?? []).length;
    const density = words ? (figures / words) * 100 : 0;
    signals.figuresPer100Words = Math.round(density * 10) / 10;
    signals.dataSentences = dataSentences;
    let s = lerp(density, 0, 3, 15, 85) + lerp(words ? (names / words) * 100 : 0, 0, 4, 0, 10);
    const modified = ex.dateModified ?? ex.datePublished;
    const ageDays = modified ? ((i.now ?? Date.now()) - Date.parse(modified)) / 86_400_000 : null;
    signals.daysSinceUpdate = ageDays === null || Number.isNaN(ageDays) ? null : Math.round(ageDays);
    if (ageDays !== null && !Number.isNaN(ageDays) && ageDays <= 120) s += 10;
    if (density < 1 && words >= 100) {
      find({
        id: 'few-facts',
        dimension: 'specificity',
        severity: density < 0.4 ? 'high' : 'medium',
        title: `Few concrete facts: ${Math.round(density * 10) / 10} figures per 100 words`,
        detail: `${figures} figure${figures === 1 ? '' : 's'} with a unit in ${words} words. A page buyers trust lets them compare: prices and their range, rate per sq ft, how many listings or projects, sizes, possession, distances with a source.`,
        action: 'Add the figures this page\'s visitors compare, computed from the site\'s own data (never typed by hand), each with its date. A small table is often the clearest form.',
      });
    } else if (density >= 2) strengths.push('It is rich in concrete, checkable figures.');
    if (ageDays === null || Number.isNaN(ageDays)) find({ id: 'no-update-date', dimension: 'specificity', severity: 'low', title: 'No date of the last update', detail: 'Neither the page nor its structured data says when its figures were last updated.', action: 'Show "Data updated on <date>" next to computed figures, and set dateModified in the structured data.' });
    dims.specificity = { score: clamp(s), assessed: true };
  }

  // ------------------------------------------------------------------ intent
  {
    if (i.gsc && i.gsc.queries?.length) {
      const r = queryTermReport({ auditId: '', url: i.url, report: i.report }, i.gsc, i.site);
      const weight = r.terms.reduce((n, t) => n + t.weight, 0);
      const answered = r.terms.reduce((n, t) => n + (t.onPage ? t.weight : 0), 0);
      const inHeads = r.terms.reduce((n, t) => n + (t.inTitle || t.inH1 ? t.weight : 0), 0);
      const share = weight ? answered / weight : 1;
      const headShare = weight ? inHeads / weight : 1;
      signals.intentAnswered = Math.round(share * 100) / 100;
      let s = 40 + 45 * share + 15 * headShare;
      const unanswered = r.terms.filter((t) => !t.onPage).slice(0, 3);
      if (unanswered.length) {
        s -= 5 * unanswered.length;
        find({ id: 'unanswered-queries', dimension: 'intent', severity: unanswered[0]!.impressionShare >= 0.3 ? 'high' : 'medium', title: `Searchers ask what the page never answers: ${unanswered.map((t) => `"${t.term.replace(/-/g, ' ')}"`).join(', ')}`, detail: `Words from this page's own Search Console queries that the page text does not contain (${unanswered.map((t) => `${pct(t.impressionShare)} of impressions`).join(', ')}).`, action: 'Answer each one briefly and specifically, from a reliable source, near the top if it is the main question.' });
      }
      if (r.narrower.length) signals.narrowerQueries = r.narrower.length;
      if (share >= 0.9 && r.terms.length) strengths.push('It answers what its searchers ask.');
      dims.intent = { score: clamp(s), assessed: true };
    } else dims.intent = { score: 60, assessed: false };
  }

  // ------------------------------------------------------------------ media
  {
    const imgs = ex.images.items.filter((m) => !(m.width !== null && m.height !== null && (m.width < 64 || m.height < 64)) && !/\.svg(\?|$)|logo|icon|sprite|favicon/i.test(m.src));
    signals.images = imgs.length;
    let s: number;
    if (!imgs.length) {
      s = 25;
      find({ id: 'no-images', dimension: 'media', severity: 'medium', title: 'No content image', detail: 'The page shows no photo, plan or chart of its own (logos and icons are not counted).', action: 'Add an image only this page has: a photo of the place or project, a floor plan, a chart of its prices. Describe it in the alt text.' });
    } else {
      const altOk = imgs.filter((m) => m.alt && m.alt.trim().length >= 12 && m.alt.trim().split(/\s+/).length >= 3 && !FILENAME_ALT.test(m.alt.trim())).length;
      const altShare = altOk / imgs.length;
      const sized = imgs.filter((m) => m.width !== null && m.height !== null).length / imgs.length;
      const modern = imgs.filter((m) => /\.(?:webp|avif)(\?|$)|[?&](?:fm|format)=(?:webp|avif)|\/_next\/image/i.test(m.src)).length / imgs.length;
      const lazy = imgs.slice(1).filter((m) => m.loading === 'lazy').length / Math.max(1, imgs.length - 1);
      const dupAlts = imgs.length - new Set(imgs.map((m) => (m.alt ?? '').trim().toLowerCase()).filter(Boolean)).size - imgs.filter((m) => !m.alt).length;
      const peers = (i.peers ?? []).filter((p) => pathOf(p.url) !== pathOf(i.url));
      const reused = peers.length >= 3 ? imgs.filter((m) => peers.filter((p) => p.images.includes(m.src)).length / peers.length >= 0.5).length : 0;
      signals.altShare = Math.round(altShare * 100) / 100;
      signals.reusedImages = reused;
      s = 45 + 25 * altShare + 10 * sized + 10 * modern + 5 * lazy + (ex.structuredData.openGraph?.['og:image'] ? 5 : 0) - Math.min(25, reused * 8);
      if (altShare < 0.8) find({ id: 'weak-alt-text', dimension: 'media', severity: altShare < 0.4 ? 'medium' : 'low', title: `${imgs.length - altOk} of ${imgs.length} images lack a useful description`, detail: 'Alt text that is missing, a file name, or a couple of words tells search engines and screen readers nothing about the image.', action: 'Describe what each image shows and where ("3 BHK living room, M3M Golf Estate, Sector 65").' });
      if (dupAlts > 1) find({ id: 'duplicate-alt-text', dimension: 'media', severity: 'low', title: `${dupAlts + 1} images share the same alt text`, detail: 'Several images carry one description, so none of them is described.', action: 'Give each image its own description.' });
      if (reused) find({ id: 'reused-images', dimension: 'media', severity: reused >= 2 ? 'medium' : 'low', title: `${reused} image${reused === 1 ? ' is' : 's are'} reused on most other pages`, detail: `The same image appears on at least half of the ${peers.length} other audited pages: stock or layout images that do not show this page's subject.`, action: 'Lead with an image of this page\'s own subject; keep shared images decorative (empty alt) or remove them.' });
      if (sized < 0.7) find({ id: 'unsized-images', dimension: 'media', severity: 'low', title: 'Images without width and height', detail: `${pct(1 - sized)} of images have no dimensions, so the layout jumps while they load (Core Web Vitals: CLS).`, action: 'Set width and height (or an aspect ratio) on every image.' });
      if (modern < 0.5 && imgs.length >= 2) find({ id: 'heavy-formats', dimension: 'media', severity: 'low', title: 'Images are not in a modern format', detail: 'Most images are JPEG or PNG; WebP or AVIF are usually much lighter at the same quality.', action: 'Serve WebP/AVIF (Next.js Image does this automatically).' });
      if (altShare >= 0.9 && !reused) strengths.push('Its images are described and its own.');
    }
    dims.media = { score: clamp(s), assessed: true };
  }

  // ------------------------------------------------------------------ links
  {
    const host = (() => {
      try {
        return new URL(i.url).hostname.toLowerCase();
      } catch {
        return '';
      }
    })();
    const internal = ex.links.items.filter((l) => l.isInternal && !/^#|^mailto:|^tel:/i.test(l.href) && pathOf(l.href) !== pathOf(i.url));
    const unique = new Set(internal.map((l) => pathOf(l.href)));
    const descriptive = internal.filter((l) => l.anchorText.trim().length >= 4 && !GENERIC_ANCHORS.test(l.anchorText.trim())).length;
    const descShare = internal.length ? descriptive / internal.length : 0;
    const peers = (i.peers ?? []).filter((p) => pathOf(p.url) !== pathOf(i.url));
    const inbound = peers.filter((p) => p.links.some((h) => pathOf(h) === pathOf(i.url))).length;
    signals.internalLinks = unique.size;
    signals.inboundFromAudited = peers.length ? inbound : null;
    const s = lerp(unique.size, 0, 15, 15, 60) + 25 * descShare + (peers.length >= 3 ? (inbound ? 15 : 0) : 8);
    if (unique.size < 5) find({ id: 'few-internal-links', dimension: 'links', severity: 'medium', title: `Only ${unique.size} internal link${unique.size === 1 ? '' : 's'}`, detail: 'Visitors and crawlers reach related pages through links; a page that links to few is a dead end.', action: 'Link to the pages a visitor would want next: the parent area, sibling areas, the matching configurations and budgets, the projects mentioned.' });
    if (internal.length >= 5 && descShare < 0.6) find({ id: 'vague-anchors', dimension: 'links', severity: 'low', title: `${internal.length - descriptive} links say "view details", "click here" or similar`, detail: 'Link text tells search engines what the linked page is about.', action: 'Name the destination in the link ("3 BHK flats in Sector 65").' });
    if (peers.length >= 3 && !inbound && host) find({ id: 'no-inbound-links', dimension: 'links', severity: 'medium', title: 'No other audited page links here', detail: `None of the ${peers.length} other pages audited with it links to this page.`, action: 'Link to it from related pages with strong traffic (its parent area, sibling areas).' });
    dims.links = { score: clamp(s), assessed: true };
  }

  // ------------------------------------------------------------------ trust
  {
    const schema = ex.structuredData.schemaTypes.map((t) => t.toLowerCase());
    const author = ex.author ?? ex.mainContent.byline;
    const dated = Boolean(ex.dateModified ?? ex.datePublished);
    const org = schema.some((t) => /organization|realestateagent|localbusiness/.test(t));
    const crumbs = schema.includes('breadcrumblist');
    const cites = ex.links.items.some((l) => !l.isInternal && AUTHORITATIVE.test(l.href));
    const about = ex.links.items.some((l) => l.isInternal && /\/(?:about|contact|team|authors?)\b/i.test(l.href));
    const forbidden = detectClaims(text).filter((c) => c.forbidden);
    const s = 15 + (author ? 20 : 0) + (dated ? 20 : 0) + (org ? 15 : 0) + (crumbs ? 10 : 0) + (cites ? 10 : 0) + (about ? 10 : 0) - Math.min(30, forbidden.length * 15);
    if (!author) find({ id: 'no-author', dimension: 'trust', severity: 'low', title: 'No author or reviewer named', detail: 'Nothing says who wrote or checked the page.', action: 'Name the person responsible for the content and link to their profile (for computed pages: the team and the data source).' });
    if (!cites && detectClaims(text).some((c) => c.kind === 'rera' || c.kind === 'price')) find({ id: 'no-sources', dimension: 'trust', severity: 'medium', title: 'Figures and registrations without a source', detail: 'The page states prices or RERA details but links to no official source.', action: 'Link each registration to the HRERA record and say where computed figures come from.' });
    if (forbidden.length) find({ id: 'forbidden-claims', dimension: 'trust', severity: 'high', title: 'The page states a RERA status', detail: `"${forbidden[0]!.text}": ${forbidden[0]!.forbidden}`, action: 'Show the registration number and link to the regulator\'s record instead.' });
    if (author && dated && cites) strengths.push('It says who wrote it, when, and where its figures come from.');
    dims.trust = { score: clamp(s), assessed: true };
  }

  // ------------------------------------------------------------------ structure
  {
    const hs = ex.headings.items;
    let skips = 0;
    for (let k = 1; k < hs.length; k++) if (hs[k]!.level > hs[k - 1]!.level + 1) skips++;
    const h2 = hs.filter((h) => h.level === 2).length;
    const paras = ex.mainContent.paragraphCount || 1;
    const avgPara = words / paras;
    const sentences = text.split(/(?<=[.!?])\s+/).filter((x) => x.trim().length > 0);
    const avgSentence = sentences.length ? words / sentences.length : words;
    signals.h1Count = h1s.length;
    signals.avgParagraphWords = Math.round(avgPara);
    const s = (h1s.length === 1 ? 25 : 5) + (skips ? 5 : 15) + lerp(h2, 0, 4, 0, 20) + (avgPara <= 120 ? 15 : 5) + (avgSentence <= 25 ? 10 : 3) + lerp(words, 100, 600, 0, 15);
    if (h1s.length !== 1) find({ id: 'h1-count', dimension: 'structure', severity: 'medium', title: h1s.length ? `${h1s.length} main headings (H1)` : 'No main heading (H1)', detail: 'A page should have one H1 that says what it is about.', action: 'Keep exactly one H1.' });
    if (skips) find({ id: 'heading-skips', dimension: 'structure', severity: 'low', title: 'Heading levels skip', detail: `${skips} place${skips === 1 ? '' : 's'} where a heading jumps more than one level (e.g. H2 to H4).`, action: 'Use heading levels in order.' });
    if (avgPara > 150) find({ id: 'long-paragraphs', dimension: 'structure', severity: 'low', title: `Paragraphs average ${Math.round(avgPara)} words`, detail: 'Long blocks of text are skipped on a phone.', action: 'Break them into short paragraphs, lists or a table.' });
    if (words < 200) find({ id: 'thin', dimension: 'structure', severity: 'medium', title: `Only ${words} words of main content`, detail: 'There is little on the page beyond navigation and listings.', action: 'Add the explanation a buyer needs on this page (what the area or project is like, how prices compare, what to check).' });
    dims.structure = { score: clamp(s), assessed: true };
  }

  const dimensions: DimensionScore[] = (Object.keys(WEIGHTS) as DimensionId[]).map((id) => ({ id, label: DIMENSION_LABELS[id], score: dims[id].score, weight: WEIGHTS[id], assessed: dims[id].assessed }));
  const total = dimensions.reduce((n, d) => n + d.weight, 0);
  const score = clamp(dimensions.reduce((n, d) => n + d.score * d.weight, 0) / total);
  const grade = score >= 85 ? 'excellent' : score >= 70 ? 'good' : score >= 55 ? 'fair' : score >= 40 ? 'weak' : 'poor';
  const order = { high: 0, medium: 1, low: 2 };
  findings.sort((a, b) => order[a.severity] - order[b.severity] || WEIGHTS[b.dimension] - WEIGHTS[a.dimension]);
  return { url: i.url, score, grade, dimensions, findings, strengths, signals };
}

/** The peer view of an audit report (what other pages are compared on). */
export function peerOf(url: string, r: SeoAuditReport): QualityPeer {
  const ex = r.extracted;
  return { url, text: ex.mainContent.text ?? '', title: ex.seo.title ?? null, h1: ex.headings.items.find((h) => h.level === 1)?.text ?? null, images: ex.images.items.map((m) => m.src), links: ex.links.items.filter((l) => l.isInternal).map((l) => l.href) };
}
