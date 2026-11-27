import type { Outcome } from '../types';
import { checkStructuredData } from './sdProperties';
import { STOP_WORDS, clip, fail, fleschReadingEase, jsonLdItems, notApplicable, notVerifiable, pass, registrableDomain, robotsFor, significantTerms, stem, termSet, tokenize, typesOf, warn, type EvalContext } from './context';

type Ev = (ctx: EvalContext) => Outcome;

const LOCAL_BUSINESS_TYPES = new Set(['LocalBusiness', 'Restaurant', 'Store', 'CafeOrCoffeeShop', 'FoodEstablishment', 'Dentist', 'Physician', 'LegalService', 'RealEstateAgent', 'AutomotiveBusiness', 'HealthAndBeautyBusiness', 'HomeAndConstructionBusiness', 'LodgingBusiness', 'ProfessionalService', 'FinancialService', 'Hotel', 'BarOrPub', 'Bakery', 'MedicalBusiness']);
const ARTICLE_TYPES = new Set(['Article', 'NewsArticle', 'BlogPosting']);
const VISIBLE_NAME_TYPES = new Set([...ARTICLE_TYPES, 'Product', 'Recipe', 'Event', 'Course', 'SoftwareApplication', 'Book', 'Movie', ...LOCAL_BUSINESS_TYPES]);

function allTypes(c: EvalContext): string[] {
  const s = c.scan;
  return [...new Set([...s.page.structuredData.schemaTypes, ...s.extras.microdataTypes, ...s.extras.rdfaTypes])];
}

const sdCache = new WeakMap<object, ReturnType<typeof checkStructuredData>>();
const sdReport = (c: EvalContext) => {
  const key = c.scan as object;
  let r = sdCache.get(key);
  if (!r) sdCache.set(key, (r = checkStructuredData(c.scan.page.structuredData.jsonLd, c.kb.structuredData)));
  return r;
};

export const structuredData: Record<string, Ev> = {
  'SD-001': (c) => {
    const s = c.scan;
    const types = allTypes(c);
    const formats = [s.page.structuredData.jsonLd.length || s.page.structuredData.jsonLdParseErrors ? 'JSON-LD' : null, s.extras.microdataTypes.length ? 'Microdata' : null, s.extras.rdfaTypes.length ? 'RDFa' : null].filter(Boolean);
    const observed = { formats, types };
    if (formats.length) return pass(`Structured data found (${formats.join(', ')}): ${types.slice(0, 8).join(', ') || 'types not declared'}.`, { observed, location: 'JSON-LD / Microdata / RDFa', confidence: 0.95 });
    return warn('No structured data was found. It is optional and is not scored.', 'Consider structured data only if it fits a feature relevant to this page (for example BreadcrumbList or Article). It is not required for Search or for AI features.', { observed, location: 'JSON-LD / Microdata / RDFa', confidence: 0.95 });
  },

  'SD-002': (c) => {
    const sd = c.scan.page.structuredData;
    const blocks = sd.jsonLd.length + sd.jsonLdParseErrors;
    if (!blocks) return notApplicable('The page has no JSON-LD blocks.');
    const observed = { jsonLdBlocks: blocks, parseErrors: sd.jsonLdParseErrors };
    if (sd.jsonLdParseErrors) return fail(`${sd.jsonLdParseErrors} of ${blocks} JSON-LD block${blocks > 1 ? 's' : ''} could not be parsed as JSON.`, 'Fix the JSON syntax (commas, quotes, brackets). Validate with the Rich Results Test.', { observed, location: '<script type="application/ld+json">', confidence: 0.97 });
    return pass(`All ${blocks} JSON-LD block${blocks > 1 ? 's' : ''} parse as valid JSON.`, { observed, location: '<script type="application/ld+json">', confidence: 0.97 });
  },

  'SD-003': (c) => {
    const roots = c.scan.page.structuredData.jsonLd;
    if (!roots.length) return notApplicable('The page has no parsed JSON-LD.');
    const flat = roots.flatMap((r) => (Array.isArray(r) ? r : [r])).filter((r): r is Record<string, unknown> => !!r && typeof r === 'object');
    const problems: string[] = [];
    for (const [i, node] of flat.entries()) {
      const ctxVal = node['@context'];
      const hasContext = typeof ctxVal === 'string' ? /schema\.org/i.test(ctxVal) : Array.isArray(ctxVal) ? ctxVal.some((x) => typeof x === 'string' && /schema\.org/i.test(x)) : !!ctxVal && JSON.stringify(ctxVal).includes('schema.org');
      if (!hasContext) problems.push(`block ${i + 1}: no schema.org @context`);
      const hasType = typesOf(node).length > 0 || (Array.isArray(node['@graph']) && (node['@graph'] as unknown[]).some((g) => g && typeof g === 'object' && typesOf(g as Record<string, unknown>).length));
      if (!hasType) problems.push(`block ${i + 1}: no @type`);
    }
    const observed = { blocks: flat.length, problems };
    if (problems.length) return warn(`JSON-LD structure problems: ${problems.slice(0, 3).join('; ')}.`, 'Give each JSON-LD block "@context": "https://schema.org" and an "@type".', { observed, location: 'JSON-LD', confidence: 0.9 });
    return pass('JSON-LD blocks declare the schema.org vocabulary and types.', { observed, location: 'JSON-LD', confidence: 0.9 });
  },

  'SD-004': (c) => {
    const rep = sdReport(c);
    if (!rep.itemsChecked) return notApplicable(`None of the page's structured-data types has a property table on Google's feature pages${rep.uncheckedTypes.length ? ` (not checked: ${rep.uncheckedTypes.slice(0, 6).join(', ')})` : ''}. Use the Rich Results Test for full validation.`);
    const observed = { itemsChecked: rep.itemsChecked, notEligible: rep.notEligible.map((f) => ({ type: f.type, feature: f.feature, missing: f.missingRequired, source: f.featureUrl })), uncheckedTypes: rep.uncheckedTypes };
    if (rep.notEligible.length) return fail(`Required properties are missing: ${rep.notEligible.slice(0, 5).map((f) => `${f.type} for "${f.feature}" (${f.missingRequired.slice(0, 4).join(', ')})`).join('; ')}.`, 'Add the required properties (Google lists them per feature) so the markup is eligible for the rich result, or remove the markup. Validate with the Rich Results Test.', { observed, location: 'JSON-LD', confidence: 0.85 });
    return pass(`${rep.itemsChecked} structured-data item${rep.itemsChecked > 1 ? 's include' : ' includes'} the properties Google requires for its documented features${rep.uncheckedTypes.length ? ` (no applicable Google property table, so not checked: ${rep.uncheckedTypes.slice(0, 6).join(', ')})` : ''}.`, { observed, location: 'JSON-LD', confidence: 0.85 });
  },

  'SD-005': (c) => {
    const rep = sdReport(c);
    if (!rep.itemsChecked) return notApplicable("No structured-data type on the page has a recommended-property table on Google's feature pages.");
    const gaps = rep.recommendedGaps.filter((g) => !g.nested);
    const observed = { itemsChecked: rep.itemsChecked, gaps: gaps.map((g) => ({ type: g.type, feature: g.feature, missing: g.missingRecommended, source: g.featureUrl })) };
    // Google calls these properties optional, so their absence is a note and never a penalty.
    if (gaps.length) return pass(`All required properties are present. Some optional (recommended) ones are absent: ${gaps.slice(0, 4).map((g) => `${g.type} (${g.missingRecommended.slice(0, 6).join(', ')})`).join('; ')}. Add them only where the information is accurate and useful.`, { observed, location: 'JSON-LD', confidence: 0.85 });
    return pass('The recommended properties Google documents for the top-level items are present.', { observed, location: 'JSON-LD', confidence: 0.85 });
  },

  'SD-006': (c) => {
    const items = jsonLdItems(c.scan.page.structuredData.jsonLd);
    const checks: { type: string; field: string; value: string; share: number }[] = [];
    const vis = termSet(c.visibleText);
    for (const it of items) {
      const t = typesOf(it).find((x) => VISIBLE_NAME_TYPES.has(x));
      if (!t) continue;
      const field = ARTICLE_TYPES.has(t) ? 'headline' : 'name';
      const val = typeof it[field] === 'string' ? (it[field] as string) : null;
      if (!val || !val.trim()) continue;
      const terms = significantTerms(val);
      if (!terms.length) continue;
      checks.push({ type: t, field, value: clip(val, 100), share: terms.filter((x) => vis.has(x)).length / terms.length });
    }
    if (!checks.length) return notApplicable('No marked-up name or headline was available to compare with the page text.');
    const mismatched = checks.filter((x) => x.share < 0.6);
    const observed = { compared: checks.map((x) => ({ ...x, share: Math.round(x.share * 100) / 100 })) };
    if (mismatched.length) return warn(`The marked-up ${mismatched[0]!.field} "${mismatched[0]!.value}" is not visible on the page (${Math.round(mismatched[0]!.share * 100)}% of its words appear).`, 'Structured data must describe content visitors can see. Make the markup match the visible content, or remove the markup.', { observed, location: 'JSON-LD vs page text', confidence: 0.6 });
    return pass('Marked-up names/headlines are visible on the page. This is a partial check: Google notes quality guidelines are not fully testable by tools.', { observed, location: 'JSON-LD vs page text', confidence: 0.6 });
  },

  'SD-007': (c) => {
    const types = allTypes(c);
    if (!types.length) return notApplicable('The page has no structured data.');
    return notVerifiable('Whether this markup makes the page eligible for a rich result, and whether Google shows one, cannot be determined here. Use the Rich Results Test and Search Console. Valid markup does not guarantee a rich result.', 'needs_manual_review', { observed: { types }, location: 'Rich Results Test / Search Console' });
  },
};

export const aio: Record<string, Ev> = {
  'AIO-001': (c) => {
    const r = robotsFor(c);
    const ns = c.scan.extras.dataNoSnippet;
    const observed = { nosnippet: r.nosnippet, maxSnippetZero: r.maxSnippetZero, dataNoSnippetElements: ns.elements, wordsInsideDataNoSnippet: ns.wordsInside, mainWords: c.mainWords, directives: r.applied };
    if (r.nosnippet || r.maxSnippetZero) return fail('A nosnippet / max-snippet:0 directive prevents any snippet, so the page is not eligible to be shown as a supporting link in AI Overviews or AI Mode.', 'Remove nosnippet or max-snippet:0 if the page should be eligible. If the restriction is intentional, no change is needed.', { observed, location: 'robots meta tag / X-Robots-Tag', confidence: 0.95 });
    const share = ns.wordsInside / Math.max(1, c.mainWords);
    if (ns.wordsInside >= 50 && share >= 0.5) return fail('Most of the main content is inside data-nosnippet elements, which excludes it from snippets.', 'Remove data-nosnippet from the main content if you want it to be eligible.', { observed, location: 'data-nosnippet', confidence: 0.8 });
    // Google: data-nosnippet only keeps that part out of snippets; the page stays eligible. Flag it only when a real share is excluded.
    if (ns.elements > 0 && share >= 0.1) return warn(`${ns.elements} element${ns.elements > 1 ? 's use' : ' uses'} data-nosnippet covering about ${Math.round(share * 100)}% of the main content; that content is excluded from snippets (the page stays eligible).`, 'Confirm the excluded sections are meant to stay out of snippets.', { observed, location: 'data-nosnippet', confidence: 0.85 });
    if (ns.elements > 0) return pass(`The page stays eligible for snippets. ${ns.elements} small element${ns.elements > 1 ? 's use' : ' uses'} data-nosnippet (${ns.wordsInside} words), which only keeps that text out of snippets.`, { observed, location: 'data-nosnippet', confidence: 0.85 });
    return pass('Nothing in the markup blocks snippets, so the page is not excluded from AI features on snippet grounds. Eligibility also needs the page to be indexed (TECH-003/004); inclusion is never guaranteed.', { observed, location: 'robots meta tag / X-Robots-Tag / data-nosnippet', confidence: 0.9 });
  },

  'AIO-002': (c) => {
    const e = c.scan.extras;
    const observed = { mainWords: c.mainWords, images: e.imageCount };
    if (c.scan.jsDependent && !c.scan.renderedWithBrowser) return notVerifiable('The page needs JavaScript and could not be rendered, so its textual content could not be examined.', 'data_unavailable', { observed });
    if (c.mainWords < 50 && e.imageCount >= 3) return fail(`The page has only ${c.mainWords} words of text but ${e.imageCount} images, so its important content may be locked in images.`, 'Make sure the important information is also available as text on the page.', { observed, location: 'Main content', confidence: 0.7 });
    if (c.mainWords < 50) return warn(`Very little text is available (${c.mainWords} words).`, 'Make sure the page\'s important content is available in textual form.', { observed, location: 'Main content', confidence: 0.7 });
    return pass('The page\'s content is available as text.', { observed, location: 'Main content', confidence: 0.75 });
  },

  'AIO-003': (c) => {
    const t = c.title?.trim();
    const h1 = c.h1s[0]?.trim();
    const opening = c.scan.extras.firstParagraph || c.mainText.slice(0, 600);
    if (!t || !h1 || opening.split(/\s+/).filter(Boolean).length < 8) return notApplicable('A title, a main heading and some opening text are needed to judge whether they agree.');
    const tt = significantTerms(t);
    const ht = significantTerms(h1);
    const o = termSet(opening.slice(0, 600));
    const shared = tt.filter((x) => ht.includes(x));
    const titleHeadingShare = shared.length / Math.max(1, Math.min(tt.length, ht.length));
    const inOpening = [...new Set([...tt, ...ht])].filter((x) => o.has(x));
    const openingShare = inOpening.length / Math.max(1, new Set([...tt, ...ht]).size);
    const observed = { title: clip(t, 100), h1: clip(h1, 100), openingText: clip(opening, 140), titleHeadingShare: Math.round(titleHeadingShare * 100) / 100, openingShare: Math.round(openingShare * 100) / 100 };
    if (titleHeadingShare < 0.2 && openingShare < 0.3) return warn('The title, main heading and opening text share few subject terms, so what the page is about is not immediately clear.', 'Make sure the title, main heading and first paragraph clearly name the same subject.', { observed, location: 'Title / H1 / first paragraph', confidence: 0.55 });
    return pass('The title, main heading and opening text agree on the page\'s subject.', { observed, location: 'Title / H1 / first paragraph', confidence: 0.55 });
  },

  'AIO-004': (c) => {
    const lang = (c.scan.language ?? '').toLowerCase();
    if (!lang.startsWith('en')) return notApplicable(lang ? `The page language is "${lang}"; the readability estimate supports English only.` : 'The page language is not declared, so the English-only readability estimate was not applied.');
    // Flesch is only meaningful for running prose. Navigation, buttons and lists are not sentences, so it is computed on the
    // paragraph (<p>) text alone and skipped when there is not enough of it.
    const prose = c.paragraphs.join(' ');
    const proseWords = prose.split(/\s+/).filter(Boolean).length;
    if (proseWords < c.th.readabilityMinWords!) return notApplicable(`Only ${proseWords} words of running paragraph text were found (at least ${c.th.readabilityMinWords} are needed), so a readability estimate would not be meaningful.`);
    const f = fleschReadingEase(prose);
    if (f === null) return notApplicable('A readability score could not be computed.');
    const observed = { fleschReadingEase: Math.round(f), paragraphWordsAnalysed: proseWords };
    if (f < c.th.readabilityFleschWarnBelow!) return warn(`The text is very hard to read (Flesch reading ease ${Math.round(f)}).`, 'Check that sentences are not unnecessarily long or dense for your audience. Specialist content can legitimately score low.', { observed, location: 'Main content', confidence: 0.5 });
    return pass(`The text reads at an accessible level (Flesch reading ease ${Math.round(f)}).`, { observed, location: 'Main content', confidence: 0.5 });
  },

  'AIO-005': (c) => {
    const e = c.scan.extras;
    const observed = { images: e.imageCount, videoEmbeds: e.videoEmbeds };
    if (e.imageCount > 0 || e.videoEmbeds > 0) return pass('The page includes images or video alongside its text.', { observed, location: '<img> / <video>', confidence: 0.9 });
    return warn('The page has no images or video. Optional and not scored.', 'Where it makes sense, support the text with relevant, high-quality images or video.', { observed, location: '<img> / <video>', confidence: 0.9 });
  },

  'AIO-006': () =>
    notVerifiable('Requires the site owner\'s Search Console data (Search generative AI features inclusion). It cannot be determined from the public page.', 'data_unavailable', { observed: null, location: 'Search Console' }),
};

export const spam: Record<string, Ev> = {
  'SPM-001': (c) => {
    // Judged on running paragraph text only: lists, navigation and repeated UI labels ("30 points by ...") are not prose, and
    // repetition there says nothing about keyword stuffing.
    const prose = c.paragraphs.join(' ');
    const words = tokenize(prose);
    if (words.length < 100) return notApplicable(`Only ${words.length} words of running paragraph text were found (at least 100 are needed), so repetition cannot be assessed.`);
    const sig = words.filter((w) => !STOP_WORDS.has(w) && w.length > 2).map(stem);
    const counts = new Map<string, number>();
    for (const w of sig) counts.set(w, (counts.get(w) ?? 0) + 1);
    const top = [...counts.entries()].sort((a, b) => b[1] - a[1])[0];
    const bigrams = new Map<string, number>();
    for (let i = 0; i < sig.length - 1; i++) bigrams.set(`${sig[i]} ${sig[i + 1]}`, (bigrams.get(`${sig[i]} ${sig[i + 1]}`) ?? 0) + 1);
    const topBi = [...bigrams.entries()].sort((a, b) => b[1] - a[1])[0];
    const share = top ? top[1] / words.length : 0;
    const biShare = topBi ? (topBi[1] * 2) / words.length : 0;
    // A page naturally repeats its own subject: terms that appear in the title or main heading are only flagged at the extreme level.
    const subject = new Set([...significantTerms(c.title ?? ''), ...c.h1s.flatMap((h) => significantTerms(h))]);
    const topIsSubject = !!top && subject.has(top[0]);
    const biIsSubject = !!topBi && topBi[0].split(' ').every((t) => subject.has(t));
    const observed = {
      words: words.length,
      mostRepeatedTerm: top ? { term: top[0], count: top[1], sharePct: Math.round(share * 1000) / 10, isPageSubject: topIsSubject } : null,
      mostRepeatedPhrase: topBi ? { phrase: topBi[0], count: topBi[1], sharePct: Math.round(biShare * 1000) / 10, isPageSubject: biIsSubject } : null,
    };
    const min = c.th.keywordStuffingMinOccurrences!;
    const warnShare = c.th.keywordStuffingWarnShare!;
    const extreme = c.th.keywordStuffingExtremeShare!;
    const note = "Natural repetition of a page's own subject is normal. This is a heuristic and a human should judge it.";
    // A heuristic must not hard-fail the page's own subject or brand name (a product page repeats it): that only ever warns.
    if (top && !topIsSubject && top[1] >= min * 1.5 && share >= extreme) return fail(`The term "${top[0]}" makes up ${Math.round(share * 1000) / 10}% of the text (${top[1]} times), an unusually high repetition that reads as keyword stuffing.`, 'Rewrite so the term appears only as often as natural prose needs it.', { observed, location: 'Main content paragraphs', confidence: 0.6, details: { note } });
    const termWarn = !!top && top[1] >= min && share >= (topIsSubject ? extreme : warnShare);
    const phraseWarn = !!topBi && topBi[1] >= min && biShare >= (biIsSubject ? extreme : warnShare);
    if (termWarn || phraseWarn) return warn(`The ${termWarn ? `term "${top![0]}" (${top![1]} times, ${Math.round(share * 1000) / 10}% of the text)` : `phrase "${topBi![0]}" (${topBi![1]} times)`} is repeated heavily.`, 'Check that this repetition reads naturally; if it does not, reduce it.', { observed, location: 'Main content paragraphs', confidence: 0.55, details: { note } });
    return pass('No word or phrase is repeated to an unnatural degree.', { observed, location: 'Main content paragraphs', confidence: 0.6, details: { note } });
  },

  'SPM-002': (c) => {
    const h = c.scan.extras.hiddenInline;
    const observed = { elementsHiddenInline: h.elements, hiddenWords: h.wordsHidden, hiddenLinks: h.linksHidden, samples: h.samples };
    if (h.wordsHidden >= c.th.hiddenTextMinWords! || h.linksHidden >= 3) return warn(`${h.elements} element${h.elements > 1 ? 's carry' : ' carries'} inline styles that hide ${h.wordsHidden} words${h.linksHidden ? ` and ${h.linksHidden} links` : ''} from visitors.`, 'If this content is meant for visitors, make it visible. Hiding text or links to influence ranking violates Google\'s spam policies; hiding for usability (tabs, menus) does not.', { observed, location: 'Inline styles', confidence: 0.5, details: { note: 'Only inline styles are inspected; CSS classes and colour contrast are not evaluated.' } });
    return pass('No substantial text or links are hidden with inline styles. CSS-based hiding is not inspected, so this does not rule it out.', { observed, location: 'Inline styles', confidence: 0.5 });
  },

  'SPM-003': (c) => {
    const e = c.scan.extras;
    // "Another site" means another registrable domain: en.m.wikipedia.org -> en.wikipedia.org, or example.com -> www.example.com, is the same site.
    const reqHost = registrableDomain(new URL(c.scan.requestedUrl).hostname);
    const finalHost = registrableDomain(new URL(c.scan.finalUrl).hostname);
    const observed = { metaRefresh: e.metaRefresh, requestedSite: reqHost, finalSite: finalHost };
    if (e.metaRefresh && e.metaRefresh.delaySeconds <= 1 && e.metaRefresh.url) {
      try {
        const target = registrableDomain(new URL(e.metaRefresh.url, c.scan.finalUrl).hostname);
        if (target !== finalHost) return warn(`An immediate meta refresh sends visitors to another site (${target}).`, 'Avoid redirecting visitors to a different destination. For legitimate moves use a server-side redirect.', { observed, location: '<meta http-equiv="refresh">', confidence: 0.7 });
      } catch {
        /* unparsable refresh target: ignore */
      }
    }
    if (reqHost !== finalHost) return warn(`The submitted URL redirects to a different site (${finalHost}).`, 'Cross-site redirects are fine for genuine site moves; confirm this one is expected.', { observed, location: 'Redirect chain', confidence: 0.6 });
    return pass('No immediate cross-site redirect was detected.', { observed, location: 'Redirects / meta refresh', confidence: 0.6 });
  },

  'SPM-004': () =>
    notVerifiable('Cloaking means showing search engines different content than users. Detecting it would require fetching the page as Googlebot (which this tool does not impersonate) and comparing results, so it cannot be verified from one normal request.', 'needs_manual_review', { observed: null }),

  'SPM-005': () =>
    notVerifiable('Scaled content abuse, scraping and thin affiliation are judged across many pages and the intent behind them. They cannot be decided from a single page and need human review.', 'needs_manual_review', { observed: null }),
};
