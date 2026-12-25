import { recommendationSchema, type Recommendation } from '../../seo-improvement-strategist/types';
import { normUrl } from '../../seo-improvement-strategist/engine/searchConsole';
import { belongs, descriptionFine, spread, titleFine, type Spread } from '../../verification/better';
import type { PageFocus, TrendFocus } from '../types';

const MAX_PAGES = 12;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

/** A page, with what Google shows of it today when that is known. */
export type PageNow = string | { url: string; title: string | null; description: string | null };
const urlOf = (p: PageNow): string => (typeof p === 'string' ? p : p.url);
const byUrl = (pages: PageNow[]) => [...new Map(pages.map((p) => [urlOf(p), typeof p === 'string' ? { url: p, title: null, description: null } : p])).values()];

/**
 * What a trend adds to a page's plan. The audit only reports faults, so a page that is "fine" gets no recommendation and
 * therefore no change, however much people are searching for something it does not say. These recommendations say it
 * directly: word the title and description with what people search, and answer the questions they ask. A page only gets the
 * searches that are about it, and a title or description that already holds them is left as it is. The AI stage still has to
 * support every change from the page, and prices, RERA details, distances and dates are still left alone.
 */
export function trendRecommendations(existing: Recommendation[], pages: PageNow[], focus: TrendFocus, common: Spread = spread(pages.map(urlOf))): Recommendation[] {
  const startAt = existing.reduce((m, r) => Math.max(m, Number(/^REC-(\d+)$/.exec(r.id)?.[1] ?? 0)), 0);
  const out: Recommendation[] = [];
  let n = startAt;
  const mk = (r: Omit<Recommendation, 'id' | 'scope' | 'affectedUrls' | 'priority' | 'priorityReason' | 'impact' | 'effort' | 'confidence' | 'origin' | 'developerAction' | 'requiresResearch' | 'researchNeeded' | 'research' | 'status'>): Recommendation =>
    recommendationSchema.parse({ ...r, id: `REC-${String(++n).padStart(3, '0')}`, scope: 'page', affectedUrls: [], priority: 'medium', priorityReason: 'People are searching for this right now (the trends feature).', impact: 'medium', effort: 'low', confidence: 0.6, origin: 'deterministic', developerAction: false, requiresResearch: false, researchNeeded: null, research: [], status: 'pending' });

  for (const page of byUrl(pages).slice(0, MAX_PAGES)) {
    const { url } = page;
    const about = (l: string[]) => l.filter((x) => belongs(x, url, common, page.title)).slice(0, 6);
    const phrases = about(focus.phrases.length ? focus.phrases : [focus.topic]);
    // a page the topic is about answers its questions; another one only those that name it
    const questions = belongs(focus.topic, url, common, page.title) ? focus.questions.slice(0, 6) : about(focus.questions);
    const words = phrases.join('; ') || focus.topic;
    const mine = existing.filter((r) => normUrl(r.pageUrl) === normUrl(url));
    const has = (c: string) => mine.some((r) => r.affectedComponent === c);
    const hasContent = mine.some((r) => ['content_addition', 'content_update', 'content_rewrite'].includes(r.category));
    const evidence = { sourceRuleIds: [] as string[], observed: clip(`Trending on "${focus.topic}": ${words}`, 900), affectedSection: null as string | null, quotes: [] as string[] };
    const verification = { howToVerify: 'Read the page: the wording now uses what people search.', reauditRules: [] as string[], expectedTextPresent: [] as string[] };
    const guidance = { suggestedHeading: null, suggestedPosition: null, requiredPoints: [] as string[], existingContext: null, currentValue: null, proposedValue: null, proposalBasis: null, visual: null, links: [] as never[], outdated: null };
    if (phrases.length && !has('<title>') && !titleFine(page.title, url, phrases)) {
      out.push(mk({ pageUrl: url, title: 'Word the search title with what people search', category: 'metadata_improvement', issue: clip(`People searching "${focus.topic}" type: ${words}. The title may not use these words.`, 700), evidence, whyItMatters: 'A title that matches what people type is shown more often and clicked more.', recommendedAction: 'Rewrite the title using the closest of these phrases, keeping the place or project name and no figures.', guidance, affectedComponent: '<title>', searches: phrases, verification }));
    }
    if (phrases.length && !has('<meta name="description">') && !descriptionFine(page.description, url, phrases, page.title)) {
      out.push(mk({ pageUrl: url, title: 'Word the description with what people search', category: 'metadata_improvement', issue: clip(`People searching "${focus.topic}" type: ${words}.`, 700), evidence, whyItMatters: 'The description is the text under the title in Google.', recommendedAction: 'Rewrite the description to answer what these searches want, without prices, RERA details or distances.', guidance, affectedComponent: '<meta name="description">', searches: phrases, verification }));
    }
    if (!hasContent && questions.length) {
      out.push(mk({ pageUrl: url, title: 'Answer the questions people ask', category: 'content_addition', issue: clip(`People ask: ${questions.join(' | ')}. The page may not answer them.`, 700), evidence, whyItMatters: 'Pages that answer the questions people type are the ones Google shows for them.', recommendedAction: 'Add a short section that answers these questions using only what the page already says.', guidance: { ...guidance, suggestedHeading: clip(questions[0]!, 190), requiredPoints: questions.map((q) => clip(q, 290)) }, affectedComponent: null, verification }));
    }
  }
  return out;
}

/**
 * The same for the expert's study, page by page: each page is worded for its own searches and its own name, so no two
 * pages end up with one title, and gets what the pages that rank above it have and it does not. A title or description that
 * already does its work is left as it is, unless the study found that people see the page and do not choose it.
 */
export function focusRecommendations(existing: Recommendation[], pages: PageNow[], focus: PageFocus[]): Recommendation[] {
  let n = existing.reduce((m, r) => Math.max(m, Number(/^REC-(\d+)$/.exec(r.id)?.[1] ?? 0)), 0);
  const by = new Map(focus.map((f) => [normUrl(f.url), f]));
  const out: Recommendation[] = [];
  for (const page of byUrl(pages)) {
    const { url } = page;
    const f = by.get(normUrl(url));
    if (!f) continue;
    const mine = existing.filter((r) => normUrl(r.pageUrl) === normUrl(url));
    const has = (c: string) => mine.some((r) => r.affectedComponent === c);
    const name = f.name || 'the subject of this page';
    const searches = [f.query, ...f.searches].filter((x): x is string => Boolean(x)).filter((x, i, l) => l.indexOf(x) === i).slice(0, 6);
    const seen = searches.length ? `People who should find this page search: ${searches.join('; ')}.` : 'Another page of this site is the one for the searches this page is shown for, so this one has to stand for its own subject.';
    const rec = (r: { title: string; category: 'metadata_improvement' | 'content_addition'; recommendedAction: string; affectedComponent: string | null; heading?: string; points?: string[]; priority?: 'high' | 'medium' }): Recommendation =>
      recommendationSchema.parse({
        id: `REC-${String(++n).padStart(3, '0')}`,
        scope: 'page',
        pageUrl: url,
        affectedUrls: [],
        title: r.title,
        category: r.category,
        issue: clip(`${f.why} ${seen}`.trim(), 700),
        evidence: { sourceRuleIds: [], observed: clip(`${f.why} ${seen}`.trim(), 900), affectedSection: null, quotes: [] },
        whyItMatters: 'It decides whether the people who search for this find the page, and choose it.',
        recommendedAction: r.recommendedAction,
        guidance: { suggestedHeading: r.heading ? clip(r.heading, 190) : null, suggestedPosition: null, requiredPoints: (r.points ?? []).map((p) => clip(p, 290)), existingContext: null, currentValue: null, proposedValue: null, proposalBasis: null, visual: null, links: [], outdated: null },
        affectedComponent: r.affectedComponent,
        ...(searches.length ? { searches } : {}),
        verification: { howToVerify: 'Read the page as it is live.', reauditRules: [], expectedTextPresent: [] },
        priority: r.priority ?? 'high',
        priorityReason: 'Chosen by the study of the whole site: this page has the most to gain.',
        impact: 'high',
        effort: 'low',
        confidence: 0.7,
        origin: 'deterministic',
        developerAction: false,
        requiresResearch: false,
        researchNeeded: null,
        research: [],
        status: 'pending',
      });
    if (!has('<title>') && (f.reword || !titleFine(page.title, url, searches))) out.push(rec({ title: 'Word the search title for this page', category: 'metadata_improvement', affectedComponent: '<title>', recommendedAction: clip(`Write a title that starts with this page's own name (${name})${searches[0] ? ` and then uses the words of "${searches[0]}"` : ''}. It must fit this page only: no other page could carry it. No prices, RERA details or distances.`, 600) }));
    if (!has('<meta name="description">') && (f.reword || !descriptionFine(page.description, url, searches, page.title))) out.push(rec({ title: 'Word the description for this page', category: 'metadata_improvement', affectedComponent: '<meta name="description">', recommendedAction: clip(`Say in one or two sentences what a visitor finds on this page about ${name}${searches[0] ? `, for someone who searched "${searches[0]}"` : ''}. Name something only this page has. No prices, RERA details or distances.`, 600) }));
    const points = [...f.add, ...f.questions.map((x) => `Answer: ${x}`)].slice(0, 8);
    if (points.length && !mine.some((r) => ['content_addition', 'content_update', 'content_rewrite'].includes(r.category)))
      out.push(rec({ title: 'Add what this page is missing', category: 'content_addition', affectedComponent: null, heading: f.questions[0] ?? undefined, points, recommendedAction: 'Add one short section. Begin with a direct answer in a sentence or two that can be quoted by itself, then cover the points for which this page has facts. Leave out every point it has no facts for. Do not repeat text the page already has.' }));
  }
  return out;
}
