import type { CheckResult, ExtractedPage, SiteContext } from '../types';
import { check, notEvaluated, pass } from './checkHelpers';
import type { ScoringConfig } from './scoringConfig';

export interface ScoreInput {
  page: ExtractedPage;
  site: SiteContext;
  cfg: ScoringConfig;
}

type Scorer = (i: ScoreInput) => CheckResult[];

// ---------------------------------------------------------------- Title & Meta (15)
export const scoreTitleMeta: Scorer = ({ page, site, cfg }) => {
  const c = 'titleMeta' as const;
  const out: CheckResult[] = [];
  const title = page.seo.title;
  const desc = page.seo.metaDescription;

  if (title === null || title === '') {
    out.push(check({ id: 'title-present', category: c, title: 'Title tag present', possible: 3, fraction: 0, status: 'fail', severity: 'critical',
      evidence: title === null ? 'No <title> element found' : '<title> is empty', explanation: 'The title is the primary on-page signal shown in search results and browser tabs.',
      recommendation: 'Add a unique, descriptive <title> that reflects the page topic.' }));
    out.push(notEvaluated({ id: 'title-length', category: c, title: 'Title length', evidence: 'No title to measure', explanation: 'Skipped because the title is missing (already penalized above).' }));
  } else {
    out.push(pass({ id: 'title-present', category: c, title: 'Title tag present', possible: 3, evidence: `"${title}"`, explanation: 'A title tag exists.' }));
    const len = title.length;
    const t = cfg.title;
    if (len >= t.minLength && len <= t.maxLength) {
      out.push(pass({ id: 'title-length', category: c, title: 'Title length', possible: 4, evidence: `${len} characters`, explanation: `Within the ${t.minLength}-${t.maxLength} character range that usually displays fully in results.` }));
    } else {
      const soft = len >= t.softMin && len <= t.softMax;
      out.push(check({ id: 'title-length', category: c, title: 'Title length', possible: 4, fraction: soft ? 0.5 : 0, status: soft ? 'warn' : 'fail', severity: soft ? 'low' : 'medium',
        evidence: `${len} characters`, explanation: `Titles outside ${t.minLength}-${t.maxLength} characters risk being truncated or under-describing the page.`,
        recommendation: len < t.minLength ? 'Expand the title with the primary topic and a qualifier.' : 'Shorten the title so the key terms appear before truncation.' }));
    }
  }

  if (desc === null || desc === '') {
    out.push(check({ id: 'description-present', category: c, title: 'Meta description present', possible: 3, fraction: 0, status: 'fail', severity: 'high',
      evidence: desc === null ? 'No meta description found' : 'Meta description is empty', explanation: 'Search engines often use the meta description as the result snippet.',
      recommendation: 'Write a unique meta description summarizing the page.' }));
    out.push(notEvaluated({ id: 'description-length', category: c, title: 'Meta description length', evidence: 'No description to measure', explanation: 'Skipped because the description is missing (already penalized above).' }));
  } else {
    out.push(pass({ id: 'description-present', category: c, title: 'Meta description present', possible: 3, evidence: `"${desc.slice(0, 120)}${desc.length > 120 ? '…' : ''}"`, explanation: 'A meta description exists.' }));
    const len = desc.length;
    const d = cfg.description;
    if (len >= d.minLength && len <= d.maxLength) {
      out.push(pass({ id: 'description-length', category: c, title: 'Meta description length', possible: 3, evidence: `${len} characters`, explanation: `Within ${d.minLength}-${d.maxLength} characters.` }));
    } else {
      const soft = len >= d.softMin && len <= d.softMax;
      out.push(check({ id: 'description-length', category: c, title: 'Meta description length', possible: 3, fraction: soft ? 0.5 : 0, status: soft ? 'warn' : 'fail', severity: 'low',
        evidence: `${len} characters`, explanation: `Descriptions outside ${d.minLength}-${d.maxLength} characters are likely to be truncated or too thin.`,
        recommendation: len < d.minLength ? 'Expand the description to summarize the page value.' : 'Trim the description to fit a typical snippet.' }));
    }
  }

  if (site.duplicateTitleCount === undefined && site.duplicateDescriptionCount === undefined) {
    out.push(notEvaluated({ id: 'metadata-unique', category: c, title: 'Metadata unique within project', evidence: 'No crawl-wide context supplied', explanation: 'Duplicate detection needs other pages from the same crawl project.' }));
  } else {
    const dt = site.duplicateTitleCount ?? 0;
    const dd = site.duplicateDescriptionCount ?? 0;
    if (dt === 0 && dd === 0) {
      out.push(pass({ id: 'metadata-unique', category: c, title: 'Metadata unique within project', possible: 2, evidence: 'No other page shares this title or description', explanation: 'Unique metadata helps pages stand apart in results.' }));
    } else {
      out.push(check({ id: 'metadata-unique', category: c, title: 'Metadata unique within project', possible: 2, fraction: 0, status: 'warn', severity: 'medium',
        evidence: `${dt} other page(s) share the title; ${dd} other page(s) share the description`, explanation: 'Duplicate titles/descriptions make pages harder to distinguish and may signal duplicate content.',
        recommendation: 'Give each page a unique title and description.' }));
    }
  }
  return out;
};

// ---------------------------------------------------------------- Headings (15)
export const scoreHeadings: Scorer = ({ page }) => {
  const c = 'headings' as const;
  const h = page.headings;
  const out: CheckResult[] = [];
  const h1 = h.counts.h1;

  if (h1 === 0) {
    out.push(check({ id: 'h1-present', category: c, title: 'H1 present', possible: 6, fraction: 0, status: 'fail', severity: 'high', evidence: 'No <h1> found',
      explanation: 'The H1 tells users and crawlers the main topic of the page.', recommendation: 'Add one H1 describing the main topic.' }));
  } else if (h.items.find((x) => x.level === 1)?.text === '') {
    out.push(check({ id: 'h1-present', category: c, title: 'H1 present', possible: 6, fraction: 0.2, status: 'fail', severity: 'high', evidence: 'The H1 is empty',
      explanation: 'An empty H1 carries no topical signal.', recommendation: 'Put the main topic text inside the H1.' }));
  } else {
    out.push(pass({ id: 'h1-present', category: c, title: 'H1 present', possible: 6, evidence: `"${h.items.find((x) => x.level === 1)!.text}"`, explanation: 'An H1 exists.' }));
  }

  if (h1 > 1) {
    // HTML5 permits multiple H1s; flag for review with a small deduction rather than a hard failure.
    out.push(check({ id: 'h1-single', category: c, title: 'Single H1', possible: 3, fraction: 0.67, status: 'review', severity: 'low', evidence: `${h1} H1 headings`,
      explanation: 'Multiple H1s are valid HTML5 but can blur the main topic. Flagged for review, not treated as an error.', recommendation: 'Confirm each H1 is intentional; otherwise demote extras to H2.' }));
  } else if (h1 === 1) {
    out.push(pass({ id: 'h1-single', category: c, title: 'Single H1', possible: 3, evidence: 'Exactly one H1', explanation: 'A single H1 gives an unambiguous main topic.' }));
  } else {
    out.push(notEvaluated({ id: 'h1-single', category: c, title: 'Single H1', evidence: 'No H1', explanation: 'Covered by the missing H1 check.' }));
  }

  if (h.items.length === 0) {
    out.push(check({ id: 'heading-hierarchy', category: c, title: 'Heading hierarchy', possible: 3, fraction: 0, status: 'fail', severity: 'medium', evidence: 'No headings on page',
      explanation: 'Headings structure the content for readers and crawlers.', recommendation: 'Structure content with H2/H3 sections.' }));
  } else if (h.skippedLevels.length === 0 && h.startsWithH1) {
    out.push(pass({ id: 'heading-hierarchy', category: c, title: 'Heading hierarchy', possible: 3, evidence: `${h.items.length} headings, no skipped levels`, explanation: 'Headings descend logically.' }));
  } else {
    const problems = [!h.startsWithH1 ? 'first heading is not an H1' : '', ...h.skippedLevels.slice(0, 3).map((s) => `H${s.from} followed by H${s.to}`)].filter(Boolean);
    out.push(check({ id: 'heading-hierarchy', category: c, title: 'Heading hierarchy', possible: 3, fraction: 0.33, status: 'warn', severity: 'low', evidence: problems.join('; '),
      explanation: 'Skipped heading levels weaken the document outline and accessibility.', recommendation: 'Use heading levels in order (H1 > H2 > H3) without skipping.' }));
  }

  if (h.items.length === 0) {
    out.push(notEvaluated({ id: 'headings-non-empty', category: c, title: 'No empty headings', evidence: 'No headings', explanation: 'Nothing to check.' }));
  } else if (h.emptyCount === 0) {
    out.push(pass({ id: 'headings-non-empty', category: c, title: 'No empty headings', possible: 1, evidence: 'All headings contain text', explanation: 'Every heading is meaningful.' }));
  } else {
    out.push(check({ id: 'headings-non-empty', category: c, title: 'No empty headings', possible: 1, fraction: 0, status: 'fail', severity: 'low', evidence: `${h.emptyCount} empty heading(s)`,
      explanation: 'Empty headings confuse assistive technology and add no SEO value.', recommendation: 'Remove empty heading tags or add text.' }));
  }

  if (h.items.length === 0) {
    out.push(notEvaluated({ id: 'headings-unique', category: c, title: 'No duplicate headings', evidence: 'No headings', explanation: 'Nothing to check.' }));
  } else if (h.duplicates.length === 0) {
    out.push(pass({ id: 'headings-unique', category: c, title: 'No duplicate headings', possible: 2, evidence: 'All headings are unique', explanation: 'Distinct headings describe distinct sections.' }));
  } else {
    out.push(check({ id: 'headings-unique', category: c, title: 'No duplicate headings', possible: 2, fraction: 0.5, status: 'warn', severity: 'low',
      evidence: `Repeated: ${h.duplicates.slice(0, 3).map((d) => `"${d}"`).join(', ')}`, explanation: 'Repeated heading text can indicate boilerplate or poorly differentiated sections.',
      recommendation: 'Make repeated headings specific to their section.' }));
  }
  return out;
};

// ---------------------------------------------------------------- Content (25)
export const scoreContent: Scorer = ({ page, site, cfg }) => {
  const c = 'content' as const;
  const a = page.content.article;
  const res: CheckResult[] = [];
  const t = cfg.content;

  if (a.method === 'none' || a.wordCount === 0) {
    res.push(check({ id: 'main-content-extracted', category: c, title: 'Main content identified', possible: 5, fraction: 0, status: 'fail', severity: 'critical',
      evidence: 'No main content could be extracted', explanation: 'Empty or non-extractable content cannot rank. If the page relies on JavaScript, the crawler may need rendering.',
      recommendation: 'Ensure primary content is present in server-rendered HTML.' }));
  } else if (a.method === 'readability') {
    res.push(pass({ id: 'main-content-extracted', category: c, title: 'Main content identified', possible: 5, evidence: `Readability extracted ${a.wordCount} words`, explanation: 'A clear main content block was identified.' }));
  } else {
    res.push(check({ id: 'main-content-extracted', category: c, title: 'Main content identified', possible: 5, fraction: 0.6, status: 'warn', severity: 'low',
      evidence: `Used ${a.method} fallback extraction (${a.wordCount} words)`, explanation: 'No clear article body was detected, so semantic landmarks or the page body were used.',
      recommendation: 'Wrap primary content in <main> or <article> to make it unambiguous.' }));
  }

  // Length is only a threshold check: reaching it earns full points; more words never earn more.
  const w = a.wordCount;
  if (w >= t.thinWords) {
    res.push(pass({ id: 'content-depth', category: c, title: 'Not thin content', possible: 7, evidence: `${w} words`, explanation: `Above the ${t.thinWords}-word thin-content indicator. Length alone is not a quality signal.` }));
  } else if (w >= t.criticalThinWords) {
    res.push(check({ id: 'content-depth', category: c, title: 'Not thin content', possible: 7, fraction: w / t.thinWords * 0.7, status: 'warn', severity: 'medium', evidence: `${w} words`,
      explanation: `Below the ${t.thinWords}-word thin-content indicator. Some pages (contact, product) are legitimately short.`, recommendation: 'Confirm the page fully answers its intent; add substantive content if not.' }));
  } else {
    res.push(check({ id: 'content-depth', category: c, title: 'Not thin content', possible: 7, fraction: 0, status: 'fail', severity: 'high', evidence: `${w} words`,
      explanation: `Under ${t.criticalThinWords} words is a strong thin-content indicator.`, recommendation: 'Add substantive, useful content or consolidate/noindex the page.' }));
  }

  const pc = a.paragraphCount;
  if (pc === 0) {
    res.push(check({ id: 'paragraph-structure', category: c, title: 'Paragraph structure', possible: 4, fraction: 0, status: 'fail', severity: 'medium', evidence: 'No <p> paragraphs in main content',
      explanation: 'Content outside paragraph elements is harder to parse and read.', recommendation: 'Use <p> elements for body text.' }));
  } else {
    const avg = a.paragraphs.reduce((s, p) => s + p.split(/\s+/).length, 0) / a.paragraphs.length;
    const ok = pc >= t.minParagraphs && avg >= t.minAvgParagraphWords && avg <= t.maxAvgParagraphWords;
    res.push(ok
      ? pass({ id: 'paragraph-structure', category: c, title: 'Paragraph structure', possible: 4, evidence: `${pc} paragraphs, avg ${Math.round(avg)} words`, explanation: 'Content is broken into readable paragraphs.' })
      : check({ id: 'paragraph-structure', category: c, title: 'Paragraph structure', possible: 4, fraction: 0.5, status: 'warn', severity: 'low', evidence: `${pc} paragraphs, avg ${Math.round(avg)} words`,
          explanation: `Expected at least ${t.minParagraphs} paragraphs averaging ${t.minAvgParagraphWords}-${t.maxAvgParagraphWords} words.`, recommendation: 'Break long blocks into paragraphs or expand fragmentary text.' }));
  }

  const wph = page.content.structure.wordsPerHeading;
  if (w < t.criticalThinWords) {
    res.push(notEvaluated({ id: 'heading-coverage', category: c, title: 'Heading-to-content coverage', evidence: 'Too little content', explanation: 'Not meaningful for very short pages.' }));
  } else if (wph === null) {
    res.push(check({ id: 'heading-coverage', category: c, title: 'Heading-to-content coverage', possible: 4, fraction: 0, status: 'warn', severity: 'low', evidence: `${w} words with no headings in main content`,
      explanation: 'Long content without headings is hard to scan.', recommendation: 'Add descriptive subheadings.' }));
  } else if (wph <= t.maxWordsPerHeadingSection) {
    res.push(pass({ id: 'heading-coverage', category: c, title: 'Heading-to-content coverage', possible: 4, evidence: `~${wph} words per heading`, explanation: 'Headings break the content into scannable sections.' }));
  } else {
    res.push(check({ id: 'heading-coverage', category: c, title: 'Heading-to-content coverage', possible: 4, fraction: 0.5, status: 'warn', severity: 'low', evidence: `~${wph} words per heading`,
      explanation: `Sections average more than ${t.maxWordsPerHeadingSection} words.`, recommendation: 'Add subheadings to long sections.' }));
  }

  if (site.duplicateContentCount === undefined) {
    res.push(notEvaluated({ id: 'content-unique', category: c, title: 'Content unique within project', evidence: 'No crawl-wide context supplied', explanation: 'Duplicate-content detection needs other pages from the same crawl project.' }));
  } else if (a.wordCount === 0 || site.duplicateContentCount === 0) {
    res.push(a.wordCount === 0
      ? notEvaluated({ id: 'content-unique', category: c, title: 'Content unique within project', evidence: 'No content', explanation: 'Nothing to compare.' })
      : pass({ id: 'content-unique', category: c, title: 'Content unique within project', possible: 5, evidence: 'No other page has identical main content', explanation: 'Main content is unique within this crawl.' }));
  } else {
    res.push(check({ id: 'content-unique', category: c, title: 'Content unique within project', possible: 5, fraction: 0, status: 'fail', severity: 'high', evidence: `${site.duplicateContentCount} other page(s) have identical main content`,
      explanation: 'Exact duplicate content competes with itself; this is a duplicate candidate, not proof of a penalty.', recommendation: 'Consolidate, canonicalize, or differentiate the duplicated pages.' }));
  }

  res.push(notEvaluated({ id: 'semantic-relevance', category: c, title: 'Semantic relevance & search intent', evidence: 'AI analysis not enabled in Module 1',
    explanation: 'Reserved for a future SemanticAnalyzer integration; deterministic scoring never guesses intent.' }));
  return res;
};

// ---------------------------------------------------------------- Links (15)
export const scoreLinks: Scorer = ({ page, cfg }) => {
  const c = 'links' as const;
  const l = page.links;
  const out: CheckResult[] = [];

  if (l.internalCount > 0) {
    out.push(pass({ id: 'internal-links', category: c, title: 'Internal links present', possible: 4, evidence: `${l.internalCount} internal link(s)`, explanation: 'Internal links pass context and help crawlers discover pages.' }));
  } else {
    out.push(check({ id: 'internal-links', category: c, title: 'Internal links present', possible: 4, fraction: 0, status: 'fail', severity: 'medium', evidence: 'No internal links',
      explanation: 'Pages without internal links are isolated from the site structure.', recommendation: 'Link to related pages on the same site.' }));
  }

  const real = l.items.filter((x) => !x.brokenCandidate);
  const generic = real.filter((x) => !x.anchorText || cfg.links.genericAnchors.includes(x.anchorText.toLowerCase()));
  if (real.length === 0) {
    out.push(notEvaluated({ id: 'anchor-text', category: c, title: 'Descriptive anchor text', evidence: 'No links', explanation: 'Nothing to evaluate.' }));
  } else if (generic.length === 0) {
    out.push(pass({ id: 'anchor-text', category: c, title: 'Descriptive anchor text', possible: 4, evidence: 'All links have descriptive anchor text', explanation: 'Descriptive anchors tell users and crawlers what the target is about.' }));
  } else {
    const ratio = generic.length / real.length;
    out.push(check({ id: 'anchor-text', category: c, title: 'Descriptive anchor text', possible: 4, fraction: ratio < 0.1 ? 0.75 : ratio < 0.3 ? 0.5 : 0.25, status: 'warn', severity: 'low',
      evidence: `${generic.length}/${real.length} links are empty or generic (e.g. ${generic.slice(0, 2).map((g) => `"${g.anchorText || '(empty)'}"→${g.href}`).join(', ')})`,
      explanation: 'Generic or empty anchors give little context.', recommendation: 'Use anchor text that describes the destination.' }));
  }

  if (l.brokenCandidateCount === 0) {
    out.push(pass({ id: 'broken-link-candidates', category: c, title: 'No broken-link candidates', possible: 3, evidence: 'All hrefs are well-formed', explanation: 'No empty, placeholder or malformed hrefs. (HTTP status of targets is not verified in Module 1.)' }));
  } else {
    out.push(check({ id: 'broken-link-candidates', category: c, title: 'No broken-link candidates', possible: 3, fraction: l.brokenCandidateCount <= 2 ? 0.5 : 0, status: 'warn', severity: 'medium',
      evidence: `${l.brokenCandidateCount} candidate(s): ${l.items.filter((x) => x.brokenCandidate).slice(0, 3).map((x) => x.brokenReason).join('; ')}`,
      explanation: 'Empty, placeholder, javascript: or malformed hrefs are not crawlable.', recommendation: 'Replace with real URLs or use <button> for actions.' }));
  }

  const internal = real.filter((x) => x.isInternal);
  const nf = internal.filter((x) => x.isNofollow).length;
  if (internal.length === 0) {
    out.push(notEvaluated({ id: 'internal-nofollow', category: c, title: 'Internal links followable', evidence: 'No internal links', explanation: 'Nothing to evaluate.' }));
  } else if (nf / internal.length <= cfg.links.maxNofollowInternalRatio) {
    out.push(pass({ id: 'internal-nofollow', category: c, title: 'Internal links followable', possible: 2, evidence: `${nf}/${internal.length} internal links are nofollow`, explanation: 'Internal link equity is not being withheld.' }));
  } else {
    out.push(check({ id: 'internal-nofollow', category: c, title: 'Internal links followable', possible: 2, fraction: 0, status: 'warn', severity: 'medium', evidence: `${nf}/${internal.length} internal links are nofollow`,
      explanation: 'Nofollow on many internal links blocks crawl and equity flow.', recommendation: 'Remove nofollow from internal links unless intentional.' }));
  }

  const total = real.length;
  out.push(total <= cfg.links.maxLinks
    ? pass({ id: 'link-volume', category: c, title: 'Reasonable link volume', possible: 2, evidence: `${total} links`, explanation: `At most ${cfg.links.maxLinks} links.` })
    : check({ id: 'link-volume', category: c, title: 'Reasonable link volume', possible: 2, fraction: 0, status: 'warn', severity: 'low', evidence: `${total} links`,
        explanation: 'Very high link counts dilute link signals and hurt usability.', recommendation: 'Prune non-essential links.' }));
  return out;
};

// ---------------------------------------------------------------- Images (10)
export const scoreImages: Scorer = ({ page, cfg }) => {
  const c = 'images' as const;
  const imgs = page.images;
  if (imgs.length === 0) {
    return [notEvaluated({ id: 'images-none', category: c, title: 'Image optimization', evidence: 'No images on page', explanation: 'Category not applicable; it is excluded from the total.' })];
  }
  const out: CheckResult[] = [];
  const missing = imgs.filter((i) => !i.hasAltAttribute);
  out.push(missing.length === 0
    ? pass({ id: 'image-alt', category: c, title: 'Images have alt attributes', possible: 5, evidence: `${imgs.length} image(s), all with alt (empty alt marks decorative)`, explanation: 'Alt text supports accessibility and image search.' })
    : check({ id: 'image-alt', category: c, title: 'Images have alt attributes', possible: 5, fraction: 1 - missing.length / imgs.length, status: missing.length / imgs.length > 0.5 ? 'fail' : 'warn', severity: 'high',
        evidence: `${missing.length}/${imgs.length} missing alt, e.g. ${missing.slice(0, 2).map((m) => m.src).join(', ')}`, explanation: 'Images without an alt attribute are inaccessible and lose image-search context.',
        recommendation: 'Add descriptive alt text (or alt="" for purely decorative images).' }));

  const below = imgs.slice(cfg.images.lazyLoadAfter);
  if (below.length === 0) {
    out.push(notEvaluated({ id: 'image-lazy', category: c, title: 'Below-the-fold images lazy-loaded', evidence: 'Too few images to matter', explanation: 'Not applicable.' }));
  } else {
    const lazy = below.filter((i) => i.loading === 'lazy' || i.dataSrc).length;
    out.push(lazy === below.length
      ? pass({ id: 'image-lazy', category: c, title: 'Below-the-fold images lazy-loaded', possible: 2, evidence: `${lazy}/${below.length} lazy`, explanation: 'Deferred loading improves initial load speed.' })
      : check({ id: 'image-lazy', category: c, title: 'Below-the-fold images lazy-loaded', possible: 2, fraction: lazy / below.length, status: 'warn', severity: 'low', evidence: `${lazy}/${below.length} lazy`,
          explanation: 'Position in the DOM is used as a proxy for "below the fold".', recommendation: 'Add loading="lazy" to images after the first screen.' }));
  }

  const noDims = imgs.filter((i) => !i.width || !i.height);
  out.push(noDims.length === 0
    ? pass({ id: 'image-dimensions', category: c, title: 'Images declare width/height', possible: 2, evidence: 'All images declare dimensions', explanation: 'Reserves layout space and reduces layout shift.' })
    : check({ id: 'image-dimensions', category: c, title: 'Images declare width/height', possible: 2, fraction: 1 - noDims.length / imgs.length, status: 'warn', severity: 'low', evidence: `${noDims.length}/${imgs.length} lack width/height`,
        explanation: 'Missing dimensions can cause layout shift (CLS).', recommendation: 'Set width and height attributes.' }));

  const known = imgs.filter((i) => i.format);
  if (known.length === 0) {
    out.push(notEvaluated({ id: 'image-format', category: c, title: 'Modern image formats', evidence: 'Formats undetectable from URLs', explanation: 'Not evaluated.' }));
  } else {
    const modern = known.filter((i) => ['webp', 'avif', 'svg'].includes(i.format!) || i.inPicture).length;
    const ratio = modern / known.length;
    out.push(ratio >= cfg.images.minModernFormatRatio
      ? pass({ id: 'image-format', category: c, title: 'Modern image formats', possible: 1, evidence: `${modern}/${known.length} WebP/AVIF/SVG`, explanation: 'Modern formats reduce transfer size.' })
      : check({ id: 'image-format', category: c, title: 'Modern image formats', possible: 1, fraction: 0, status: 'warn', severity: 'info', evidence: `${modern}/${known.length} WebP/AVIF/SVG`,
          explanation: 'Format is inferred from the URL, so this is a hint only.', recommendation: 'Serve WebP/AVIF where possible.' }));
  }
  return out;
};

// ---------------------------------------------------------------- Technical (15)
export const scoreTechnical: Scorer = ({ page, cfg }) => {
  const c = 'technical' as const;
  const s = page.seo;
  const out: CheckResult[] = [];
  const code = page.statusCode;

  out.push(code >= 200 && code < 300
    ? pass({ id: 'http-status', category: c, title: 'HTTP 2xx status', possible: 4, evidence: `HTTP ${code}`, explanation: 'The page returns a successful response.' })
    : check({ id: 'http-status', category: c, title: 'HTTP 2xx status', possible: 4, fraction: 0, status: 'fail', severity: 'critical', evidence: `HTTP ${code}`,
        explanation: 'Error and non-success responses cannot be indexed normally.', recommendation: code >= 400 ? 'Fix the error or redirect the URL.' : 'Link directly to the final URL.' }));

  out.push(s.isHttps
    ? pass({ id: 'https', category: c, title: 'Served over HTTPS', possible: 3, evidence: page.finalUrl, explanation: 'HTTPS is a baseline trust and ranking signal.' })
    : check({ id: 'https', category: c, title: 'Served over HTTPS', possible: 3, fraction: 0, status: 'fail', severity: 'high', evidence: page.finalUrl, explanation: 'Plain HTTP pages are flagged as insecure.', recommendation: 'Serve the site over HTTPS and redirect HTTP.' }));

  if (!s.canonical) {
    out.push(check({ id: 'canonical', category: c, title: 'Canonical URL', possible: 2, fraction: 0.5, status: 'warn', severity: 'low', evidence: 'No canonical link', explanation: 'A self-referencing canonical guards against duplicate URL variants.', recommendation: 'Add <link rel="canonical"> pointing at the preferred URL.' }));
  } else {
    const strip = (u: string) => u.replace(/\/$/, '').replace(/^https?:\/\/(www\.)?/, '');
    const self = strip(s.canonical) === strip(page.finalUrl);
    out.push(self
      ? pass({ id: 'canonical', category: c, title: 'Canonical URL', possible: 2, evidence: `Self-referencing: ${s.canonical}`, explanation: 'Canonical matches the page URL.' })
      : check({ id: 'canonical', category: c, title: 'Canonical URL', possible: 2, fraction: 1, status: 'review', severity: 'info', evidence: `Canonical → ${s.canonical}`, explanation: 'Points to a different URL. Valid if this page is a duplicate variant; review that it is intentional.', recommendation: 'Confirm the canonical target is the preferred page.' }));
  }

  out.push(!s.robots.noindex
    ? pass({ id: 'indexable', category: c, title: 'Indexable', possible: 3, evidence: s.robots.raw ?? s.robots.headerRaw ?? 'No robots restrictions', explanation: 'No noindex directive.' })
    : check({ id: 'indexable', category: c, title: 'Indexable', possible: 3, fraction: 0, status: 'fail', severity: 'critical', evidence: `robots: ${s.robots.raw ?? ''} ${s.robots.headerRaw ?? ''}`.trim(), explanation: 'A noindex directive keeps the page out of search results.', recommendation: 'Remove noindex if the page should rank.' }));

  out.push(s.viewport
    ? pass({ id: 'viewport', category: c, title: 'Viewport meta', possible: 1, evidence: s.viewport, explanation: 'Needed for mobile-friendly rendering.' })
    : check({ id: 'viewport', category: c, title: 'Viewport meta', possible: 1, fraction: 0, status: 'warn', severity: 'medium', evidence: 'No viewport meta', explanation: 'Missing viewport hurts mobile usability.', recommendation: 'Add <meta name="viewport" content="width=device-width, initial-scale=1">.' }));

  out.push(s.lang
    ? pass({ id: 'lang', category: c, title: 'Language declared', possible: 1, evidence: `lang="${s.lang}"`, explanation: 'Declares the content language.' })
    : check({ id: 'lang', category: c, title: 'Language declared', possible: 1, fraction: 0, status: 'warn', severity: 'low', evidence: 'No lang attribute on <html>', explanation: 'Helps engines and assistive tech pick the right language.', recommendation: 'Add lang to the <html> element.' }));

  const hops = page.technical.redirectChain.length;
  out.push(hops <= cfg.technical.maxRedirects
    ? pass({ id: 'redirects', category: c, title: 'Short redirect chain', possible: 1, evidence: `${hops} redirect(s)`, explanation: 'Redirect chain is short.' })
    : check({ id: 'redirects', category: c, title: 'Short redirect chain', possible: 1, fraction: 0, status: 'warn', severity: 'low', evidence: `${hops} redirects`, explanation: 'Long redirect chains waste crawl budget and slow users.', recommendation: 'Link directly to the final URL.' }));
  return out;
};

// ---------------------------------------------------------------- Structured data (5)
export const scoreStructuredData: Scorer = ({ page }) => {
  const c = 'structuredData' as const;
  const sd = page.structuredData;
  const out: CheckResult[] = [];

  if (sd.jsonLd.length > 0) {
    out.push(sd.jsonLdParseErrors === 0
      ? pass({ id: 'json-ld', category: c, title: 'Valid JSON-LD', possible: 3, evidence: `Types: ${sd.schemaTypes.slice(0, 5).join(', ') || '(none declared)'}`, explanation: 'Structured data parses correctly.' })
      : check({ id: 'json-ld', category: c, title: 'Valid JSON-LD', possible: 3, fraction: 0.5, status: 'warn', severity: 'medium', evidence: `${sd.jsonLdParseErrors} block(s) failed to parse`, explanation: 'Invalid JSON-LD is ignored by search engines.', recommendation: 'Fix the JSON syntax.' }));
  } else {
    out.push(check({ id: 'json-ld', category: c, title: 'Valid JSON-LD', possible: 3, fraction: sd.jsonLdParseErrors ? 0 : 0, status: 'warn', severity: 'low', evidence: sd.jsonLdParseErrors ? `${sd.jsonLdParseErrors} block(s) failed to parse` : 'No JSON-LD found',
      explanation: 'Schema.org markup can enable rich results.', recommendation: 'Add relevant schema.org JSON-LD (Article, Product, Organization…).' }));
  }

  const og = sd.openGraph;
  out.push(og.title && og.image
    ? pass({ id: 'open-graph', category: c, title: 'Open Graph metadata', possible: 1, evidence: 'og:title and og:image present', explanation: 'Controls social sharing previews.' })
    : check({ id: 'open-graph', category: c, title: 'Open Graph metadata', possible: 1, fraction: og.title || og.image ? 0.5 : 0, status: 'warn', severity: 'info', evidence: `Present: ${Object.keys(og).join(', ') || 'none'}`, explanation: 'og:title and og:image are the minimum for good share previews.', recommendation: 'Add og:title, og:description, og:image.' }));

  out.push(Object.keys(sd.twitterCard).length > 0
    ? pass({ id: 'twitter-card', category: c, title: 'Twitter Card metadata', possible: 1, evidence: `card=${sd.twitterCard.card ?? 'n/a'}`, explanation: 'Controls previews on X/Twitter.' })
    : check({ id: 'twitter-card', category: c, title: 'Twitter Card metadata', possible: 1, fraction: 0, status: 'warn', severity: 'info', evidence: 'No twitter:* tags', explanation: 'Optional, but improves share previews.', recommendation: 'Add twitter:card and related tags.' }));
  return out;
};
