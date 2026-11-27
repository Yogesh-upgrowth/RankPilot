import type { Outcome } from '../types';
import { clip, fail, isArticlePage, notApplicable, notVerifiable, pass, warn, type EvalContext } from './context';

type Ev = (ctx: EvalContext) => Outcome;

const GENERIC_ANCHORS = /^(click here|here|read more|learn more|more|more info|more details|link|this|this link|this page|click|details|continue|continue reading|see more|view more|view|go|visit|download|read|info|page|website|url)\.?$/i;

function articleGate(c: EvalContext): Outcome | null {
  const a = isArticlePage(c);
  return a.article ? null : notApplicable(`This page is not treated as article-type content (${a.basis}), so a byline, date and sources are not expected.`);
}

export const content: Record<string, Ev> = {
  'CQ-001': (c) => {
    const observed = { mainWords: c.mainWords, extractionMethod: c.scan.page.content.article.method, pageWords: c.scan.page.content.page.wordCount };
    if (c.mainWords < c.th.emptyMainContentWords!) {
      const extra = c.scan.jsDependent && !c.scan.renderedWithBrowser ? ' The page needs JavaScript and could not be rendered here, so this may not reflect what visitors see.' : '';
      return fail(`The page has almost no main content (${c.mainWords} words).${extra}`, 'Add substantial, original content that serves the page\'s purpose, or make sure existing content is present in the HTML.', { observed, location: 'Main content', confidence: c.scan.jsDependent && !c.scan.renderedWithBrowser ? 0.5 : 0.85 });
    }
    if (c.mainWords < c.th.thinMainContentWords!) return warn(`The main content is short (${c.mainWords} words). Google sets no ideal length, and a short page can be right for some page types.`, 'Check that the page gives visitors everything they came for. Add depth only where it genuinely helps.', { observed, location: 'Main content', confidence: 0.65 });
    return pass(`The page has ${c.mainWords} words of main content. Length itself is not rewarded.`, { observed, location: 'Main content', confidence: 0.85 });
  },

  'CQ-002': (c) => {
    if (c.mainWords < 150) return notApplicable('The main content is too short for paragraph structure to matter.');
    if (!c.paragraphs.length) return notVerifiable('The text is not marked up with <p> elements, so paragraph structure could not be measured.', 'data_unavailable', { observed: { mainWords: c.mainWords, paragraphs: 0 } });
    const lens = c.paragraphs.map((p) => p.split(/\s+/).length);
    const longest = Math.max(...lens);
    const observed = { paragraphs: c.paragraphs.length, longestParagraphWords: longest, averageWords: Math.round(lens.reduce((a, b) => a + b, 0) / lens.length) };
    if (longest > c.th.wallOfTextWords!) return warn(`The longest paragraph is ${longest} words, which reads as a wall of text.`, 'Break long paragraphs into shorter ones, ideally one idea each.', { observed, location: 'Main content paragraphs', confidence: 0.75 });
    return pass('The content is broken into readable paragraphs.', { observed, location: 'Main content paragraphs', confidence: 0.75 });
  },

  'CQ-003': (c) => {
    if (!c.paragraphs.length) return notApplicable('The page has no paragraphs to compare.');
    const counts = new Map<string, number>();
    for (const p of c.paragraphs) {
      const k = p.trim().toLowerCase();
      if (k.length >= 40) counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    const dup = [...counts.entries()].filter(([, n]) => n >= c.th.duplicateParagraphMin!);
    const observed = { repeated: dup.slice(0, 3).map(([text, n]) => ({ text: clip(text, 100), times: n })) };
    if (dup.length) return warn(`${dup.length} paragraph${dup.length > 1 ? 's are' : ' is'} repeated ${dup[0]![1]}+ times on the page.`, 'Remove repeated boilerplate paragraphs from the main content.', { observed, location: 'Main content paragraphs', confidence: 0.8 });
    return pass('No paragraph is repeated within the main content.', { observed, location: 'Main content paragraphs', confidence: 0.8 });
  },

  'CQ-004': (c) => {
    const gate = articleGate(c);
    if (gate) return gate;
    const e = c.scan.extras;
    if (e.author) return pass(`An author is identified (${clip(e.author, 80)}, from ${e.authorSource}).`, { observed: { author: clip(e.author, 120), source: e.authorSource }, location: e.authorSource ?? undefined, confidence: 0.8 });
    return warn('No author or byline was found.', 'Add a visible byline, ideally linking to an author page, so readers can see who created the content. Use accurate information only.', { observed: { author: null }, location: 'Meta tags / structured data / byline', confidence: 0.75 });
  },

  'CQ-005': (c) => {
    const gate = articleGate(c);
    if (gate) return gate;
    const e = c.scan.extras;
    if (e.datePublished || e.dateModified) return pass(`A ${e.datePublished ? 'publication' : 'modification'} date is present (${e.datePublished ?? e.dateModified}, from ${e.dateSource}).`, { observed: { datePublished: e.datePublished, dateModified: e.dateModified, source: e.dateSource }, location: e.dateSource ?? undefined, confidence: 0.8 });
    return warn('No publication or modification date was found.', 'Show when the article was published and last substantially updated (visibly and in Article markup). Do not change dates without substantially changing the content.', { observed: { datePublished: null, dateModified: null }, location: 'Meta tags / structured data / <time>', confidence: 0.75 });
  },

  'CQ-006': (c) => {
    const gate = articleGate(c);
    if (gate) return gate;
    const n = c.scan.extras.mainContentExternalLinks;
    if (n >= 1) return pass(`The main content links to ${n} external source${n > 1 ? 's' : ''}.`, { observed: { externalLinksInMainContent: n }, location: 'Main content links', confidence: 0.7 });
    return notVerifiable('No outbound links were found in the main content. Whether this content needs cited sources depends on the claims it makes, which an automated check cannot judge.', 'needs_manual_review', { observed: { externalLinksInMainContent: 0 }, location: 'Main content links' });
  },

  'CQ-011': (c) => {
    const n = c.scan.extras.adMarkers;
    return notVerifiable(
      n > 0 ? `${n} advertising element${n > 1 ? 's were' : ' was'} detected in the markup. Whether they distract from the content is a visual judgement that needs a human.` : 'No advertising markers were detected. Whether anything distracts from the content (ads, pop-ups, interstitials) is a visual judgement that needs a human.',
      'needs_manual_review',
      { observed: { adMarkersDetected: n }, location: 'Ad containers' },
    );
  },

  'CQ-012': () =>
    notVerifiable('Factual accuracy cannot be established from the page alone, and no automated or AI check can reliably verify facts. A person with subject knowledge should review claims, especially for topics that affect health, money or safety.', 'needs_manual_review', { observed: null }),
};

export const links: Record<string, Ev> = {
  'LNK-001': (c) => {
    const L = c.scan.page.links;
    const internal = L.items.filter((l) => l.isInternal && !l.brokenCandidate).length;
    const observed = { internalLinks: internal, externalLinks: L.externalCount };
    if (internal === 0) return warn('The page has no links to other pages on the same site.', 'Link to related pages on your site with descriptive anchor text so people and Google can find them.', { observed, location: 'Page links', confidence: 0.85, details: { note: 'Only outgoing links are visible in a single-page audit.' } });
    return pass(`The page links to ${internal} internal destination${internal > 1 ? 's' : ''}.`, { observed, location: 'Page links', confidence: 0.9 });
  },

  'LNK-002': (c) => {
    const items = c.scan.page.links.items.filter((l) => !l.brokenCandidate);
    if (!items.length) return notApplicable('The page has no links to assess.');
    const empty = items.filter((l) => !l.anchorText.trim());
    const generic = items.filter((l) => l.anchorText.trim() && GENERIC_ANCHORS.test(l.anchorText.trim()));
    const withText = items.length - empty.length;
    const genericShare = withText ? generic.length / withText : 0;
    const observed = { links: items.length, emptyAnchors: empty.length, genericAnchors: generic.length, examples: [...empty.slice(0, 3).map((l) => `(empty) → ${clip(l.href, 70)}`), ...generic.slice(0, 3).map((l) => `"${l.anchorText}" → ${clip(l.href, 70)}`)] };
    if (empty.length >= 3 && empty.length / items.length >= 0.2) return warn(`${empty.length} of ${items.length} links have no anchor text (no text, image alt or label).`, 'Give every link descriptive text; for image links, add descriptive alt text.', { observed, location: '<a> elements', confidence: 0.85 });
    if (generic.length >= 3 && genericShare >= c.th.genericAnchorShareWarn!) return warn(`${generic.length} links use generic text such as "${generic[0]!.anchorText}".`, 'Replace generic link text with words describing the destination.', { observed, location: '<a> elements', confidence: 0.85 });
    return pass('Link text is descriptive; empty and generic anchors are rare.', { observed, location: '<a> elements', confidence: 0.8 });
  },

  'LNK-003': (c) => {
    const L = c.scan.page.links;
    if (!L.items.length) return notApplicable('The page has no <a href> links.');
    const bad = L.items.filter((l) => l.brokenCandidate);
    const observed = { totalAnchors: L.items.length, notCrawlable: bad.length, reasons: [...new Set(bad.map((b) => b.brokenReason))], examples: bad.slice(0, 4).map((b) => clip(`${b.anchorText || '(no text)'} → ${b.brokenReason}`, 90)) };
    if (!bad.length) return pass('All <a> links have crawlable hrefs.', { observed, location: '<a href>', confidence: 0.9 });
    const rec = 'Use real URLs in href attributes instead of "#", javascript: or empty values, so Google can follow the links.';
    const share = bad.length / L.items.length;
    // A few placeholder links (menu toggles, buttons styled as links) are normal and cost Google nothing; flag a real share.
    // A hard failure needs a meaningful absolute number: on a tiny page, three hidden "Reload" placeholders are not a crawlability problem.
    if (share >= 0.25 && bad.length >= 10) return fail(`${bad.length} of ${L.items.length} <a> links have no crawlable destination (empty, "#" or javascript:).`, rec, { observed, location: '<a href>', confidence: 0.9 });
    if ((share >= 0.1 && bad.length >= 3) || (bad.length >= 5 && share >= 0.05)) return warn(`${bad.length} of ${L.items.length} <a> links have no crawlable destination.`, rec, { observed, location: '<a href>', confidence: 0.9 });
    return pass(`${bad.length} of ${L.items.length} <a> links (${Math.round(share * 1000) / 10}%) are placeholders without a crawlable destination, too few to matter.`, { observed, location: '<a href>', confidence: 0.85 });
  },

  'LNK-004': (c) => {
    const lc = c.scan.linkCheck;
    if (!lc.enabled) return notVerifiable(lc.reason ?? 'Link destination checks were not performed.', 'data_unavailable', { observed: { uniqueDestinations: lc.uniqueDestinations } });
    if (!lc.checked.length) return notApplicable('The page has no http(s) links to check.');
    const broken = lc.checked.filter((l) => l.verdict === 'broken');
    const unverified = lc.checked.filter((l) => l.verdict === 'unverified');
    const observed = {
      checked: lc.checked.length,
      broken: broken.map((b) => ({ url: clip(b.url, 120), status: b.status, kind: b.kind, note: b.note })),
      unverified: unverified.length,
      notChecked: lc.notChecked,
      uniqueDestinations: lc.uniqueDestinations,
    };
    const resolved = lc.checked.length - unverified.length;
    if (resolved === 0) return notVerifiable(`None of the ${lc.checked.length} checked links could be verified (destinations refused or did not answer).`, 'data_unavailable', { observed, location: 'Link destinations' });
    const note = lc.notChecked ? ` ${lc.notChecked} more link destination${lc.notChecked > 1 ? 's were' : ' was'} not checked (limit).` : '';
    if (!broken.length) return pass(`${resolved} checked link${resolved > 1 ? 's' : ''} resolved without errors${unverified.length ? ` (${unverified.length} could not be verified)` : ''}.${note}`, { observed, location: 'Link destinations', confidence: 0.85 });
    const share = broken.length / resolved;
    const rec = 'Fix or remove links to missing pages, or redirect the old URLs.';
    return share >= c.th.brokenLinkShareWarn!
      ? fail(`${broken.length} of ${resolved} verified links are broken (404/410/5xx or unresolvable).${note}`, rec, { observed, location: 'Link destinations', confidence: 0.9 })
      : warn(`${broken.length} of ${resolved} verified links are broken.${note}`, rec, { observed, location: 'Link destinations', confidence: 0.9 });
  },

  'LNK-005': (c) => {
    const ext = c.scan.page.links.items.filter((l) => !l.isInternal && !l.brokenCandidate);
    if (ext.length < c.th.nofollowAllExternalMin!) return notApplicable(`The page has fewer than ${c.th.nofollowAllExternalMin} external links.`);
    const nf = ext.filter((l) => l.isNofollow).length;
    const observed = { externalLinks: ext.length, nofollowed: nf };
    if (nf === ext.length) return warn(`All ${ext.length} external links are marked nofollow.`, 'Use nofollow (or sponsored/ugc) only for links you do not trust or that are paid or user-generated; ordinary editorial citations can be left unmarked.', { observed, location: 'rel attributes', confidence: 0.8 });
    return pass('nofollow is not applied to every external link.', { observed, location: 'rel attributes', confidence: 0.85 });
  },
};
