import type { UrlInspection } from '../../search-console/client/googleClient';
import type { Bucket } from '../types';

export interface Classification {
  indexed: boolean | null;
  bucket: Bucket;
  reason: string;
  action: string;
}

const lc = (s: string | null | undefined) => (s ?? '').toLowerCase();

/**
 * Turns the answer Google gave for one URL, plus the page's Search Console impressions, into a bucket and a plain next step.
 * Only what Google reported is used. With no inspection, impressions are the only evidence: a page that shows in search is indexed.
 */
export function classify(ins: UrlInspection | null, impressions: number): Classification {
  if (!ins) {
    return impressions > 0
      ? { indexed: true, bucket: 'A', reason: 'It has impressions in Search Console, so Google has it indexed (not inspected).', action: 'Improve the title, description and answer block to win more clicks.' }
      : { indexed: null, bucket: 'unknown', reason: 'Not inspected yet and no impressions, so its index status is not known.', action: 'Inspect it to learn whether Google has indexed it.' };
  }
  const coverage = lc(ins.coverageState);
  const indexed = ins.verdict === 'PASS' || /^(submitted and )?indexed/.test(coverage) || /indexed,? not submitted/.test(coverage);
  if (indexed) {
    return impressions > 0
      ? { indexed: true, bucket: 'A', reason: 'Indexed and shown in search.', action: 'Improve the title, description and answer block to win more clicks.' }
      : { indexed: true, bucket: 'B', reason: 'Indexed, but it got no impressions in the period.', action: 'Check that its content matches what people search for, and link to it from stronger pages.' };
  }
  // not indexed: a technical cause first (the fix is a developer task), otherwise the quality decision Google made
  if (lc(ins.indexingState).includes('blocked_by_meta_tag') || lc(ins.indexingState).includes('blocked_by_http_header') || /noindex/.test(coverage))
    return { indexed: false, bucket: 'C', reason: 'The page tells Google not to index it (noindex).', action: 'If the page should rank, remove the noindex tag or header. If not, leave it.' };
  if (lc(ins.indexingState).includes('blocked_by_robots') || lc(ins.robotsTxtState) === 'disallowed' || /blocked by robots/.test(coverage))
    return { indexed: false, bucket: 'C', reason: 'robots.txt blocks Google from fetching the page.', action: 'Allow the URL in robots.txt if it should rank.' };
  if (/not found|404/.test(coverage) || ins.pageFetchState === 'NOT_FOUND')
    return { indexed: false, bucket: 'C', reason: 'The page returns 404 (not found).', action: 'Remove it from the sitemap and internal links, or restore the page.' };
  if (ins.pageFetchState === 'SOFT_404' || /soft 404/.test(coverage))
    return { indexed: false, bucket: 'C', reason: 'Google sees a thin or empty page that looks like a soft 404.', action: 'Give the page real content or return a proper 404.' };
  if (/redirect/.test(coverage) || ins.pageFetchState === 'REDIRECT_ERROR')
    return { indexed: false, bucket: 'C', reason: 'The URL redirects, so the target is what Google indexes.', action: 'Remove the redirecting URL from the sitemap and links; list the final URL instead.' };
  if (ins.pageFetchState === 'SERVER_ERROR' || ins.pageFetchState === 'ACCESS_DENIED' || /server error|access denied|\b40[13]\b|\b5\d\d\b/.test(coverage))
    return { indexed: false, bucket: 'C', reason: 'Google could not fetch the page (server error or access denied).', action: 'Fix the server response for this URL.' };
  if (/canonical|duplicate/.test(coverage) || (ins.googleCanonical && ins.userCanonical && ins.googleCanonical !== ins.userCanonical))
    return { indexed: false, bucket: 'C', reason: `Google treats another URL as the main version${ins.googleCanonical ? ` (${ins.googleCanonical})` : ''}.`, action: 'Point the canonical tag at the right URL, or make the page clearly different from the one Google chose.' };
  if (/unknown to google/.test(coverage))
    return { indexed: false, bucket: 'D', reason: 'Google does not know this URL yet.', action: 'Keep it in the sitemap and link to it from pages Google already crawls.' };
  if (/crawled/.test(coverage))
    return { indexed: false, bucket: 'D', reason: 'Google crawled the page but chose not to index it (usually thin, duplicate or low-value content).', action: 'Add useful, specific content and internal links, then request indexing in Search Console.' };
  if (/discovered/.test(coverage))
    return { indexed: false, bucket: 'D', reason: 'Google knows the URL but has not crawled it yet (usually weak internal links or low priority).', action: 'Link to it from important pages and keep it in the sitemap.' };
  return { indexed: false, bucket: 'D', reason: ins.coverageState ? `Not indexed: ${ins.coverageState}.` : 'Not indexed, and Google gave no reason.', action: 'Review the page in Search Console URL Inspection.' };
}
