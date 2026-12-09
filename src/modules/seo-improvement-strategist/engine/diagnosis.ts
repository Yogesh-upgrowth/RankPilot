import type { BenchmarkPage, Market } from '../../competitor-benchmark/types';
import type { Diagnosis } from '../types';
import { sectionsOf } from './content';
import { BLOCKER_RULES } from './auditInterpreter';
import { oneLine, type PageInput } from './util';

const TRANSACTIONAL = /\b(buy|price|pricing|order|book(?:ing)?|checkout|cart|purchase|quote|apply now|sign up|subscribe|download|free trial|get started|rent|for sale)\b/i;
const COMMERCIAL = /\b(best|top \d+|vs\.?|versus|compare|comparison|review|reviews|alternatives?|which|pros and cons)\b/i;
const INFORMATIONAL = /\b(what is|what are|how to|how do|why|guide|tutorial|learn|explained|meaning|definition|tips|steps|checklist|examples?)\b/i;
const NAVIGATIONAL = /\b(login|log in|sign in|contact|about us|careers|support|home)\b/i;

/**
 * The page's likely search intent, inferred from its URL, title and headings. It is always labelled as an inference, because a
 * target query was not supplied or cannot be known from the page alone; confidence is low by design.
 */
export function inferIntent(p: PageInput, targetKeyword?: string, bench?: BenchmarkPage | null): Diagnosis['inferredIntent'] {
  const r = p.report;
  // what Google shows for the query is better evidence of intent than the page's own wording
  const serp = bench?.serp;
  if (serp?.dominantFormat && serp.dominantFormat !== 'other') {
    const f = serp.dominantFormat;
    const intent: Diagnosis['inferredIntent']['intent'] = f === 'product_category' ? 'transactional' : f === 'listicle_review' ? 'commercial_investigation' : 'informational';
    const kind = f === 'product_category' ? 'listing or category pages' : f === 'listicle_review' ? 'lists and reviews' : f === 'guide' ? 'guides and articles' : f === 'forum_ugc' ? 'forum discussions' : 'videos';
    const n = serp.formats[f] ?? 0;
    return { intent, basis: `Inferred from Google's results for "${serp.keyword}": ${n} of the top ${Math.min(10, serp.organic.length)} are ${kind} (judged from their titles and URLs).`, isInference: true, confidence: 0.6 };
  }
  const cues = [r.extracted.seo.title ?? '', ...r.extracted.headings.items.slice(0, 8).map((h) => h.text), (() => { try { return new URL(p.url).pathname.replace(/[-_/]/g, ' '); } catch { return ''; } })(), targetKeyword ?? ''].join(' ');
  const hits = { transactional: TRANSACTIONAL.test(cues), commercial: COMMERCIAL.test(cues), informational: INFORMATIONAL.test(cues), navigational: NAVIGATIONAL.test(cues) && r.extracted.mainContent.wordCount < 250 };
  const names = (Object.keys(hits) as (keyof typeof hits)[]).filter((k) => hits[k]);
  const basis = `Inferred from the URL, title and headings${targetKeyword ? ' and the supplied target query' : ' (no target query was supplied)'}: ${names.length ? `wording typical of ${names.join(' and ')} pages` : 'no strong wording either way'}.`;
  if (names.length === 0) return { intent: 'unclear', basis, isInference: true, confidence: 0.2 };
  if (names.length > 1) return { intent: 'mixed', basis, isInference: true, confidence: 0.35 };
  const only = names[0]!;
  return { intent: only === 'commercial' ? 'commercial_investigation' : only, basis, isInference: true, confidence: targetKeyword ? 0.5 : 0.4 };
}

/** What this page does well and badly, from audit evidence only. Strengths are listed so a good page is not presented as a list of faults. */
export function diagnose(p: PageInput, recCount: number, targetKeyword?: string, bench?: BenchmarkPage | null, market?: Market): Diagnosis {
  const r = p.report;
  const by = new Map(r.ruleResults.map((x) => [x.ruleId, x]));
  const ok = (id: string) => by.get(id)?.status === 'passed';
  const strengths: string[] = [];
  if (ok('TECH-001') && ok('TECH-003') && ok('TECH-004')) strengths.push('The page returns 200, is not noindexed and is not blocked by robots.txt, so it can be indexed.');
  if (ok('ONP-001') && ok('ONP-002')) strengths.push('It has a descriptive title of a sensible length.');
  if (ok('ONP-005')) strengths.push('It has a meta description.');
  if (ok('ONP-007')) strengths.push('It has one clear main heading.');
  if (ok('CQ-001')) strengths.push(`It has substantial main content (${r.extracted.mainContent.wordCount} words).`);
  if (r.extracted.structuredData.jsonLdBlocks > 0 && ok('SD-005')) strengths.push(`Its structured data (${r.extracted.structuredData.schemaTypes.slice(0, 3).join(', ')}) has the required properties.`);

  const failed = r.ruleResults.filter((x) => x.status === 'failed' && !x.synthetic && x.severity !== 'informational');
  const warned = r.ruleResults.filter((x) => x.status === 'warning' && !x.synthetic && x.severity !== 'informational');
  const weaknesses: string[] = [];
  const blockers = failed.filter((x) => BLOCKER_RULES.has(x.ruleId));
  if (blockers.length) weaknesses.push(`It cannot be indexed as itself: ${blockers.map((b) => b.ruleName.toLowerCase()).join('; ')}.`);
  for (const f of failed.filter((x) => !BLOCKER_RULES.has(x.ruleId)).slice(0, 4)) weaknesses.push(`Failed: ${f.ruleName}.`);
  if (warned.length) weaknesses.push(`${warned.length} check${warned.length === 1 ? '' : 's'} need attention (${warned.slice(0, 3).map((w) => w.ruleName.toLowerCase()).join('; ')}${warned.length > 3 ? '; …' : ''}).`);
  const serp = bench?.serp;
  if (serp) {
    const checked = Math.min(10, serp.organic.length);
    if (serp.ownPosition !== null) strengths.push(`It ranks #${serp.ownPosition} on Google for "${serp.keyword}" (checked ${serp.retrievedAt.slice(0, 10)}).`);
    else if (serp.ownRankedUrl) weaknesses.push(`For "${serp.keyword}", Google ranks another page of this site (${serp.ownRankedUrl}), not this one, in the top ${checked}.`);
    else weaknesses.push(`It is not in Google's top ${checked} for "${serp.keyword}" (checked ${serp.retrievedAt.slice(0, 10)}).`);
  }

  const notAssessed: string[] = ['Whether the content is factually correct (no external verification was run).', 'Real indexing status, rankings and queries: Search Console data is not connected.'];
  if (!targetKeyword) notAssessed.push('Whether the page satisfies a specific search query: no target query was supplied.');
  if (bench) {
    notAssessed.push('Backlinks and site authority of this page and its competitors (not measured; they also decide rankings).');
    const unread = bench.competitors.filter((c) => !c.profile || c.fetch.status !== 'ok');
    if (unread.length) notAssessed.push(`The content of ${unread.length} competitor page${unread.length === 1 ? '' : 's'} that could not be read: ${unread.slice(0, 5).map((c) => `${c.domain} (${c.fetch.status.replace(/_/g, ' ')})`).join(', ')}.`);
    if (bench.serp) notAssessed.push(`Results for a particular city, device or day: Google was checked once for ${market?.location ?? market?.country ?? bench.serp.market.country} as a whole, in ${market?.language ?? bench.serp.market.language}.`);
    else notAssessed.push('Which pages rank on Google for this search: automatic discovery was off, so only the pages you named were compared.');
  }
  if (r.scanner.jsDependent && !r.scanner.renderedWithBrowser) notAssessed.push('Content shown by JavaScript: the page could not be rendered.');
  if (r.extracted.mainContent.textTruncated) notAssessed.push('Text beyond the stored excerpt: the page text was truncated in the audit.');

  const seo = r.overview.overallSeoScore;
  const summary = blockers.length
    ? `This page has a problem that stops it being indexed as itself, so fixing that comes before anything else.`
    : recCount === 0
      ? `The audit found nothing that needs fixing${seo !== null ? ` (SEO ${seo})` : ''}, and no evidence-backed improvement was identified. That is a valid result, not a gap in the analysis.`
      : `${recCount} evidence-backed improvement${recCount === 1 ? '' : 's'} identified${seo !== null ? `; current SEO score ${seo}` : ''}.`;
  return { summary: oneLine(summary), strengths, weaknesses, inferredIntent: inferIntent(p, targetKeyword, bench), notAssessed };
}

export { sectionsOf };
