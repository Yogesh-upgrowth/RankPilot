import type { Outcome } from '../types';
import { STOP_WORDS, clip, fail, matchTerms, notApplicable, notVerifiable, pass, significantTerms, stem, termSet, tokenize, warn, type EvalContext } from './context';

type Ev = (ctx: EvalContext) => Outcome;

const GENERIC_TITLES = new Set(['home', 'homepage', 'home page', 'untitled', 'untitled document', 'index', 'welcome', 'page', 'new page', 'default', 'blog', 'products', 'contact', 'contact us', 'about', 'about us', 'login', 'log in', 'dashboard', 'app', 'website', 'my website', 'document', 'title', 'react app', 'vite app', 'loading', 'loading...']);

export const onPage: Record<string, Ev> = {
  'ONP-001': (c) => {
    const t = c.title;
    const where = c.scan.renderedWithBrowser ? '<title> (rendered page)' : '<title>';
    if (t === null || t.trim() === '') return fail(t === null ? 'The page has no <title> element.' : 'The <title> element is empty.', 'Add a descriptive, unique <title> that accurately describes the page.', { observed: { title: t }, location: where, confidence: 0.98 });
    return pass('The page has a title.', { observed: { title: clip(t, 200) }, location: where, confidence: 0.99 });
  },

  'ONP-002': (c) => {
    const t = (c.title ?? '').trim();
    if (!t) return notApplicable('The page has no title to assess.');
    const words = tokenize(t).length;
    const observed = { title: clip(t, 200), characters: t.length, words };
    if (GENERIC_TITLES.has(t.toLowerCase())) return warn(`The title "${t}" is a generic descriptor and does not say what the page is about.`, 'Use a descriptive title that states the page\'s main subject.', { observed, location: '<title>', confidence: 0.85 });
    // A short title that IS the page's main heading on a substantial page is simply the topic ("Microservices"), not a bare brand.
    const sameAsH1 = !!c.h1s[0] && c.h1s[0].trim().toLowerCase() === t.toLowerCase();
    if ((t.length < c.th.titleMinChars! || words <= 2) && sameAsH1 && c.mainWords >= 300) return pass(`The title is short (${t.length} characters) but matches the page's main heading and the page has substantial content, so it reads as the topic.`, { observed, location: '<title>', confidence: 0.6 });
    if (t.length < c.th.titleMinChars! || words <= 2) return warn(`The title is very short (${t.length} characters, ${words} word${words === 1 ? '' : 's'}) and may be only a brand or name rather than a description of the page.`, 'Expand the title so it describes the page\'s main topic, keeping it concise.', { observed, location: '<title>', confidence: 0.7, details: { note: 'Google states no minimum length; this is a heuristic for titles that carry little description.' } });
    if (t.length > c.th.titleMaxChars!) return warn(`The title is long (${t.length} characters) and may be verbose; Google may shorten it in results.`, 'Tighten the title to the essential description. Google sets no character limit, but unnecessarily long titles are discouraged.', { observed, location: '<title>', confidence: 0.7 });
    return pass('The title is descriptive and a reasonable length.', { observed, location: '<title>', confidence: 0.7 });
  },

  'ONP-003': (c) => {
    const t = (c.title ?? '').trim();
    if (!t) return notApplicable('The page has no title to assess.');
    const counts = new Map<string, number>();
    for (const w of tokenize(t).filter((x) => x.length > 3 && !STOP_WORDS.has(x)).map(stem)) counts.set(w, (counts.get(w) ?? 0) + 1);
    const repeated = [...counts.entries()].filter(([, n]) => n >= c.th.titleRepeatedTermCount!);
    const observed = { title: clip(t, 200), repeatedTerms: Object.fromEntries(repeated) };
    if (repeated.length) return warn(`The title repeats "${repeated[0]![0]}" ${repeated[0]![1]} times.`, 'Say each term once; repeating words in the title is keyword stuffing.', { observed, location: '<title>', confidence: 0.85 });
    return pass('The title does not repeat words unnaturally.', { observed, location: '<title>', confidence: 0.85 });
  },

  'ONP-004': (c) => {
    const t = (c.title ?? '').trim();
    if (!t) return notApplicable('The page has no title to assess.');
    const titleTerms = significantTerms(t);
    const h1 = c.h1s[0] ?? '';
    const body = c.mainText.slice(0, 4000);
    if (!h1 && c.mainWords < 60) return notVerifiable('There is not enough heading or body text to compare with the title.', 'data_unavailable', { observed: { title: clip(t, 120), mainWords: c.mainWords } });
    const h1Set = termSet(h1);
    const bodySet = termSet(body);
    const inH1 = titleTerms.filter((x) => h1Set.has(x));
    const inBody = titleTerms.filter((x) => bodySet.has(x));
    const best = Math.max(inH1.length, inBody.length);
    const share = titleTerms.length ? best / titleTerms.length : 1;
    const observed = { title: clip(t, 120), h1: clip(h1, 120), sharedWithH1: inH1, sharedWithContent: inBody.slice(0, 10), share: Math.round(share * 100) / 100 };
    if (share === 0) return warn('None of the title\'s significant words appear in the main heading or the opening content, so the title may not describe the page.', 'Make sure the title accurately describes what the page is about.', { observed, location: '<title> vs H1 / content', confidence: 0.6 });
    return pass('The title shares its subject terms with the page heading or content.', { observed, location: '<title> vs H1 / content', confidence: 0.6 });
  },

  'ONP-005': (c) => {
    const d = c.metaDescription;
    if (d === null || d.trim() === '') return warn(d === null ? 'No meta description was found.' : 'The meta description is empty.', 'Consider a short, accurate meta description summarising the page. Google may still generate a snippet from the page content.', { observed: { metaDescription: d }, location: '<meta name="description">', confidence: 0.95 });
    return pass('The page has a meta description.', { observed: { metaDescription: clip(d, 200) }, location: '<meta name="description">', confidence: 0.99 });
  },

  'ONP-006': (c) => {
    const d = (c.metaDescription ?? '').trim();
    if (!d) return notApplicable('The page has no meta description to assess.');
    const t = (c.title ?? '').trim().toLowerCase();
    const observed = { metaDescription: clip(d, 220), characters: d.length };
    if (t && d.toLowerCase() === t) return warn('The meta description is identical to the title and adds no summary.', 'Write a description that summarises the page rather than repeating its title.', { observed, location: '<meta name="description">', confidence: 0.9 });
    if (d.length < c.th.metaDescriptionMinChars!) return warn(`The meta description is very short (${d.length} characters).`, 'Write a fuller one- or two-sentence summary of the page.', { observed, location: '<meta name="description">', confidence: 0.7, details: { note: 'Google sets no length rule; this is a guide value.' } });
    if (d.length > c.th.metaDescriptionMaxChars!) return warn(`The meta description is very long (${d.length} characters) and is likely to be cut off.`, 'Shorten the description to the most useful summary.', { observed, location: '<meta name="description">', confidence: 0.7, details: { note: 'Google sets no length rule; this is a guide value.' } });
    return pass('The meta description is a useful summary of a reasonable length.', { observed, location: '<meta name="description">', confidence: 0.7 });
  },

  'ONP-007': (c) => {
    const h = c.scan.page.headings;
    const h1s = h.items.filter((i) => i.level === 1);
    const nonEmpty = h1s.filter((i) => i.text.trim());
    const observed = { h1Count: h.counts.h1, h1: nonEmpty.map((i) => clip(i.text, 120)) };
    if (!nonEmpty.length) return warn(h1s.length ? 'The page has an H1 but it is empty.' : 'The page has no H1 main heading.', 'Add a clear main heading that describes the page. Google does not require exactly one H1, but a clear main title helps.', { observed, location: '<h1>', confidence: 0.9 });
    return pass(nonEmpty.length > 1 ? `The page has ${nonEmpty.length} H1 headings. Google does not require a single H1, so this is not a problem in itself.` : 'The page has a clear main heading.', { observed, location: '<h1>', confidence: 0.9 });
  },

  'ONP-008': (c) => {
    const h = c.scan.page.headings;
    if (c.mainWords < 50) return notApplicable('The page has too little main content for its structure to matter.');
    const sub = h.items.filter((i) => i.level >= 2).length;
    const observed = { mainWords: c.mainWords, subheadings: sub, emptyHeadings: h.emptyCount, h1: h.counts.h1 };
    if (h.emptyCount > 0) return warn(`${h.emptyCount} heading element${h.emptyCount > 1 ? 's are' : ' is'} empty.`, 'Remove empty heading elements or give them text.', { observed, location: 'Heading elements', confidence: 0.9 });
    if (c.mainWords >= c.th.subheadingsExpectedAboveWords! && sub === 0) return warn(`The page has about ${c.mainWords} words of content but no subheadings.`, 'Break long content into sections with descriptive headings so readers can scan it.', { observed, location: 'Heading elements', confidence: 0.75 });
    return pass('Headings are present where the content length calls for them and none are empty. Heading order and count are not scored (Google says they do not matter for Search).', { observed, location: 'Heading elements', confidence: 0.75 });
  },

  'ONP-009': (c) => {
    const imgs = c.scan.page.images.filter((i) => {
      if (i.src.startsWith('data:')) return false;
      if ((i.width !== null && i.width <= 16) || (i.height !== null && i.height <= 16)) return false;
      return !/(pixel|spacer|tracking|beacon|1x1)/i.test(i.src);
    });
    if (!imgs.length) return notApplicable('The page has no content images (tiny or tracking images are ignored).');
    const missing = imgs.filter((i) => !i.hasAltAttribute);
    const observed = { contentImages: imgs.length, withoutAltAttribute: missing.length, examples: missing.slice(0, 5).map((i) => clip(i.src, 100)) };
    if (!missing.length) return pass(`All ${imgs.length} content images have an alt attribute (an empty alt is valid for decorative images).`, { observed, location: '<img alt>', confidence: 0.9 });
    const share = missing.length / imgs.length;
    const rec = 'Add descriptive alt text to meaningful images, or alt="" for purely decorative ones.';
    if (share >= 0.5 && missing.length >= 3) return fail(`${missing.length} of ${imgs.length} content images have no alt attribute.`, rec, { observed, location: '<img alt>', confidence: 0.9 });
    return warn(`${missing.length} of ${imgs.length} content images have no alt attribute.`, rec, { observed, location: '<img alt>', confidence: 0.9 });
  },

  'ONP-010': (c) => {
    const u = new URL(c.scan.finalUrl);
    if (u.pathname === '/' || u.pathname === '') return notApplicable('The page is a home page; its URL has no path to describe.');
    const segs = u.pathname.split('/').filter(Boolean).map((s) => { try { return decodeURIComponent(s); } catch { return s; } });
    const opaque = segs.filter((s) => {
      const base = s.replace(/\.[a-z0-9]{2,5}$/i, '');
      return /^[0-9a-f]{16,}$/i.test(base) || /^\d{8,}$/.test(base) || (/^[A-Za-z0-9_-]{22,}$/.test(base) && /\d/.test(base) && /[A-Za-z]/.test(base) && !/-/.test(base));
    });
    const observed = { path: clip(u.pathname, 160), opaqueSegments: opaque };
    if (opaque.length) return warn('The URL contains a long random-looking identifier rather than readable words.', 'Where practical, use readable words in URLs; Google notes identifier-only URLs are less helpful to users.', { observed, location: 'URL path', confidence: 0.7 });
    return pass('The URL path is readable.', { observed, location: 'URL path', confidence: 0.7 });
  },

  'ONP-011': (c) => {
    const og = c.scan.page.structuredData.openGraph;
    const observed = { 'og:title': og.title ?? null, 'og:image': og.image ?? null };
    if (og.title && og.image) return pass('og:title and og:image are provided.', { observed, location: '<meta property="og:*">', confidence: 0.95 });
    return warn('og:title and/or og:image is missing. This is optional and not scored.', 'Optionally add og:title and og:image; og:image can serve as the preferred image for the page.', { observed, location: '<meta property="og:*">', confidence: 0.95 });
  },
};

// ---------------------------------------------------------------- search intent
function keywordLocation(ctx: EvalContext, text: string, label: string, ruleName: string): Outcome {
  const terms = ctx.keywordTerms!;
  const kw = ctx.input.targetKeyword!;
  const m = matchTerms(terms, text, kw);
  const observed = { targetKeyword: kw, [label]: clip(text, 160), matchedTerms: m.present, missingTerms: m.missing, exactPhrase: m.phrase };
  if (m.level === 'full') return pass(`The target keyword's words all appear in the ${ruleName}${m.phrase ? ' (as the exact phrase)' : ''}.`, { observed, confidence: 0.8 });
  const rec = `Consider working the target topic ("${kw}") naturally into the ${ruleName}. Google also matches synonyms and related wording, so an exact phrase is not required.`;
  if (m.level === 'partial') return warn(`Only part of the target keyword appears in the ${ruleName} (missing: ${m.missing.join(', ')}).`, rec, { observed, confidence: 0.75 });
  return warn(`The target keyword does not appear in the ${ruleName}.`, rec, { observed, confidence: 0.75 });
}

export const intent: Record<string, Ev> = {
  'SI-001': (c) => {
    if (!c.title) return notVerifiable('The page has no title to compare with the target keyword.', 'data_unavailable', { observed: { targetKeyword: c.input.targetKeyword } });
    const o = keywordLocation(c, c.title, 'title', 'title');
    return { ...o, location: '<title>' };
  },
  'SI-002': (c) => {
    const h1 = c.h1s[0];
    if (!h1) return notVerifiable('The page has no H1 to compare with the target keyword.', 'data_unavailable', { observed: { targetKeyword: c.input.targetKeyword } });
    const o = keywordLocation(c, h1, 'h1', 'main heading');
    return { ...o, location: '<h1>' };
  },
  'SI-003': (c) => {
    if (c.mainWords < 20) return notVerifiable('There is too little main content to assess topic coverage.', 'data_unavailable', { observed: { mainWords: c.mainWords } });
    const terms = c.keywordTerms!;
    const m = matchTerms(terms, c.mainText, c.input.targetKeyword);
    const observed = { targetKeyword: c.input.targetKeyword, matchedTerms: m.present, missingTerms: m.missing, exactPhrase: m.phrase, mainWords: c.mainWords };
    if (m.level === 'full') return pass('The main content discusses the target keyword.', { observed, location: 'Main content', confidence: 0.75 });
    if (m.level === 'partial') return warn(`The main content covers only part of the target keyword (missing: ${m.missing.join(', ')}).`, 'Make sure the page genuinely covers the topic people are searching for, in natural language.', { observed, location: 'Main content', confidence: 0.7 });
    if (c.mainWords >= 150) return fail('None of the target keyword\'s words appear in the main content.', 'This page may not address the topic. Either cover it, or target a keyword the page actually serves.', { observed, location: 'Main content', confidence: 0.75 });
    return warn('The target keyword does not appear in the (short) main content.', 'Make sure the page covers the target topic.', { observed, location: 'Main content', confidence: 0.65 });
  },
};
