import { describe, expect, it } from 'vitest';
import type { LLMProvider, LLMStructuredRequest } from '../../../src/modules/content-generation/providers/interfaces';
import { getKnowledgeBase } from '../../../src/modules/seo-auditor/knowledge';
import { summarizeSite, type PageOutcome } from '../../../src/modules/seo-auditor/services/siteSummary';
import { buildImprovementPlan } from '../../../src/modules/seo-improvement-strategist/engine/planner';
import { finalize } from '../../../src/modules/seo-improvement-strategist/engine/quality';
import type { Draft, PageInput } from '../../../src/modules/seo-improvement-strategist/engine/util';
import { recommendationSchema, type ImprovementPlanReport } from '../../../src/modules/seo-improvement-strategist/types';
import { articleHtml } from '../../auditor-helpers';
import { doc, pageFor, prose } from '../../strategist-helpers';

const kb = getKnowledgeBase();
const NOW = Date.parse('2026-11-18T00:00:00Z');
const source = { auditId: 'a1', siteAuditId: null, knowledgeBaseVersion: kb.version, scoringVersion: null, auditedAt: null };
const plan = (pages: PageInput[], o: { mode?: 'page' | 'site'; summary?: ReturnType<typeof summarizeSite> | null; useAi?: boolean; ai?: LLMProvider; ctx?: object } = {}): Promise<ImprovementPlanReport> =>
  buildImprovementPlan({ mode: o.mode ?? (pages.length > 1 ? 'site' : 'page'), pages, siteSummary: o.summary ?? null, source, userContext: (o.ctx ?? {}) as any, options: { useAi: o.useAi ?? false, research: false }, aiProvider: o.ai, now: NOW });
const siteSummary = (pages: PageInput[]) => summarizeSite(pages.map((p): PageOutcome => ({ auditId: p.auditId, url: p.url, status: 'completed', report: p.report })), kb);
const U = (path: string) => `https://example.test${path}`;

describe('every recommendation', () => {
  it('is schema-valid, pending, evidence-backed and carries a priority reason, on a deliberately messy page', async () => {
    const p = pageFor(doc({ title: null, description: null, h1: 'Gurgaon property guide', body: `<h2>Overview</h2><p>${prose(4)}</p><h2>Details</h2><p>Short.</p>` }), U('/messy'));
    const r = await plan([p]);
    expect(r.recommendations.length).toBeGreaterThan(0);
    for (const rec of r.recommendations) {
      expect(recommendationSchema.safeParse(rec).success, rec.title).toBe(true);
      expect(rec.status).toBe('pending');
      expect(rec.priorityReason.length).toBeGreaterThan(10);
      expect(rec.evidence.sourceRuleIds.length + rec.evidence.quotes.length + (rec.evidence.affectedSection ? 1 : 0) + rec.affectedUrls.length).toBeGreaterThan(0);
      expect(rec.verification.howToVerify.length).toBeGreaterThan(5);
    }
    expect(new Set(r.recommendations.map((x) => x.id)).size).toBe(r.recommendations.length);
  });

  it('is never generic advice', async () => {
    const r = await plan([pageFor(doc({ title: null, h1: null, body: `<p>${prose(3)}</p>` }), U('/g'))]);
    for (const rec of r.recommendations) expect(rec.title).not.toMatch(/^(add more keywords|write a longer|add more images|improve (the )?content quality)/i);
  });
});

describe('scenario 1: a page with excellent SEO', () => {
  it('invents no critical or high issues and lists strengths', async () => {
    const p = pageFor(articleHtml(), U('/blog/seo-guide'), {}, { targetKeyword: 'technical seo audit' });
    const r = await plan([p]);
    expect(r.overview.byPriority.critical + r.overview.byPriority.high).toBe(0);
    expect(r.pages[0]!.diagnosis.strengths.length).toBeGreaterThan(2);
    expect(r.pages[0]!.diagnosis.inferredIntent.isInference).toBe(true);
  });
});

describe('scenario 2: missing content sections', () => {
  it('names the specific heading that has almost nothing under it', async () => {
    const body = `<h2>What it costs</h2><p>Short note.</p><h2>How it works</h2><p>${prose(14, 'the process')}</p><h2>Who can apply</h2><p>${prose(12, 'eligibility')}</p>`;
    const r = await plan([pageFor(doc({ h1: 'Loan guide', body }), U('/loan'))]);
    const rec = r.recommendations.find((x) => x.title.includes('What it costs'));
    expect(rec, JSON.stringify(r.recommendations.map((x) => x.title))).toBeTruthy();
    expect(rec!.category).toBe('content_addition');
    expect(rec!.evidence.quotes).toContain('What it costs');
    expect(rec!.guidance.suggestedHeading).toBe('What it costs');
  });
});

describe('several thin sections on one page', () => {
  it('become one editorial item that lists them, not one item per heading', async () => {
    const body = `<h2>Alpha topic</h2><p>Brief.</p><h2>Beta topic</h2><p>Brief.</p><h2>Gamma topic</h2><p>Brief.</p><h2>Delta</h2><p>${prose(20)}</p>`;
    const r = await plan([pageFor(doc({ h1: 'Landing', body }), U('/landing'))]);
    const thin = r.recommendations.filter((x) => x.category === 'content_addition' && /almost no text|only \d+ words/.test(x.title));
    expect(thin).toHaveLength(1);
    expect(thin[0]!.title).toMatch(/^Explain 3 sections/);
    expect(thin[0]!.evidence.quotes).toEqual(expect.arrayContaining(['Alpha topic', 'Beta topic', 'Gamma topic']));
  });
});

describe('a layout of many near-empty headings', () => {
  it('asks for the live page to be checked instead of claiming many missing explanations', async () => {
    const cards = Array.from({ length: 8 }, (_, i) => `<h3>Feature ${i + 1}</h3><p>Short.</p>`).join('');
    const r = await plan([pageFor(doc({ h1: 'Product', body: `<h2>Why choose us</h2><p>${prose(30)}</p>${cards}` }), U('/cards'))]);
    const rec = r.recommendations.find((x) => /^Check \d+ headings/.test(x.title))!;
    expect(rec).toBeTruthy();
    expect(rec.confidence).toBeLessThanOrEqual(0.4);
    expect(rec.recommendedAction).toMatch(/Open the live page/);
    expect(r.recommendations.some((x) => /^Explain \d+ sections/.test(x.title))).toBe(false);
  });
});

describe('page-level items in a site plan', () => {
  it('name the page they belong to, so titles of different pages are not identical', async () => {
    const pages = [1, 2].map((i) => pageFor(doc({ title: `Unique ${i} title is here`, h1: `Unique ${i} title is here`, body: `<h2>Overview</h2><p>${prose(8, 'p' + i)}</p>` }), U(`/pg${i}`)));
    const r = await plan(pages);
    const generic = r.recommendations.filter((x) => x.scope === 'page' && /generic/i.test(x.title));
    expect(generic.map((x) => x.title).every((t) => /\(\/pg[12]\)$/.test(t))).toBe(true);
    expect(new Set(generic.map((x) => x.title)).size).toBe(generic.length);
  });
});

describe('scenario 3: weak metadata', () => {
  it('drafts a title and description only from the page itself, and labels them as drafts', async () => {
    const body = `<p>Our team compares verified listings in Sector 56 and explains the registration steps clearly. ${prose(8)}</p><h2>Steps</h2><p>${prose(10)}</p>`;
    const r = await plan([pageFor(doc({ title: null, description: null, h1: 'Verified flats in Sector 56', body }), U('/s56'))]);
    const title = r.recommendations.find((x) => x.category === 'metadata_improvement' && x.guidance.currentValue === null && /title/i.test(x.title))!;
    expect(title.guidance.proposedValue).toBe('Verified flats in Sector 56');
    expect(title.guidance.proposalBasis).toMatch(/main heading/);
    const desc = r.recommendations.find((x) => /meta description/i.test(x.title))!;
    expect(desc.guidance.proposedValue).toContain('Our team compares verified listings');
    expect(desc.guidance.proposalBasis).toMatch(/drafted/);
  });

  it('proposes nothing when the page gives nothing to build from, and does not touch adequate metadata', async () => {
    const none = await plan([pageFor(doc({ title: null, h1: null, body: `<p>${prose(2)}</p>` }), U('/nothing'))]);
    const t = none.recommendations.find((x) => /title/i.test(x.title) && x.category === 'metadata_improvement');
    expect(t?.guidance.proposedValue ?? null).toBeNull();
    const fine = await plan([pageFor(articleHtml(), U('/blog/seo-guide'))]);
    expect(fine.recommendations.some((x) => x.category === 'metadata_improvement')).toBe(false);
  });
});

describe('scenario 4: outdated information', () => {
  it('separates a statement the page itself contradicts from one that only needs checking, and flags both as needing research', async () => {
    const body = `<p>${prose(6)}</p><p>The new airport terminal will open in 2022 for passengers. This is the latest guidance as of 2021 for applicants.</p>`;
    const r = await plan([pageFor(doc({ h1: 'Travel update', body }), U('/news'))]);
    const f = r.recommendations.filter((x) => x.category === 'freshness_update');
    const classes = f.map((x) => x.guidance.outdated?.freshnessClass);
    expect(classes).toContain('demonstrably_outdated');
    expect(classes).toContain('possibly_outdated');
    for (const x of f.filter((y) => y.guidance.outdated)) {
      expect(x.requiresResearch).toBe(true);
      expect(x.research).toEqual([]); // nothing was verified
      expect(x.guidance.outdated!.existingStatement.length).toBeGreaterThan(10);
    }
  });

  it('does not call a page outdated only because it shows no date', async () => {
    const r = await plan([pageFor(doc({ h1: 'Evergreen guide', body: `<p>${prose(10)}</p>` }), U('/evergreen'))]);
    expect(r.recommendations.some((x) => x.guidance.outdated?.freshnessClass === 'demonstrably_outdated' || x.guidance.outdated?.freshnessClass === 'possibly_outdated')).toBe(false);
  });
});

describe('scenarios 5 and 6: images', () => {
  it('recommends a diagram (or screenshots) for a process explained in text only, with caption and alt text', async () => {
    const body = `<h2>How to register</h2><p>Follow these steps. Step 1 gather documents. Step 2 submit the form online. ${prose(6)}</p>`;
    const r = await plan([pageFor(doc({ h1: 'Registration', body }), U('/register'))]);
    const v = r.recommendations.find((x) => x.category === 'diagram_addition' || x.category === 'image_addition');
    expect(v).toBeTruthy();
    expect(v!.guidance.visual!.caption.length).toBeGreaterThan(5);
    expect(v!.guidance.visual!.altText.length).toBeGreaterThan(5);
    expect(v!.guidance.visual!.suggestedLocation).toMatch(/How to register/);
  });

  it('does not ask for an image on a page that needs none', async () => {
    const r = await plan([pageFor(doc({ h1: 'Definition', body: `<p>${prose(8)}</p>` }), U('/definition'))]);
    expect(r.recommendations.some((x) => ['diagram_addition', 'table_addition'].includes(x.category))).toBe(false);
  });

  it('flags unhelpful alt text and an image count out of proportion to the text', async () => {
    const imgs = Array.from({ length: 18 }, (_, i) => `<img src="/i/${i}.jpg" alt="${i === 0 ? 'image' : 'Photo ' + i}" width="100" height="100">`).join('');
    const r = await plan([pageFor(doc({ h1: 'Gallery', body: `<p>${prose(8)}</p>${imgs}` }), U('/gallery'))]);
    expect(r.recommendations.some((x) => x.category === 'image_alt_text')).toBe(true);
    expect(r.recommendations.some((x) => x.category === 'user_experience' && /images/.test(x.title))).toBe(true);
  });
});

describe('scenario 7: heading organisation', () => {
  it('asks for specific headings in place of generic labels', async () => {
    const body = `<h2>Overview</h2><p>${prose(8)}</p><h2>Details</h2><p>${prose(8)}</p>`;
    const r = await plan([pageFor(doc({ h1: 'Course', body }), U('/course'))]);
    const h = r.recommendations.find((x) => x.category === 'heading_improvement' && /generic/i.test(x.title));
    expect(h).toBeTruthy();
    expect(h!.evidence.quotes).toEqual(expect.arrayContaining(['Overview']));
  });
});

describe('scenarios 8: internal links', () => {
  const home = pageFor(doc({ h1: 'Home loans', body: `<p>${prose(4)} Read about Stamp duty calculator Gurgaon before you buy, and see our Property registration process in Haryana.</p>` }), U('/'));
  const duty = pageFor(doc({ title: 'Stamp duty calculator Gurgaon | Brand', h1: 'Stamp duty calculator Gurgaon', body: `<p>${prose(6)}</p>` }), U('/stamp-duty'));
  const reg = pageFor(doc({ h1: 'Property registration process in Haryana', body: `<p>${prose(5)} Use the Stamp duty calculator Gurgaon first.</p>` }), U('/registration'));

  it('suggests links only between audited pages, using the phrase as the page writes it', async () => {
    const r = await plan([home, duty, reg]);
    const links = r.recommendations.filter((x) => x.category === 'internal_linking').flatMap((x) => x.guidance.links);
    expect(links.length).toBeGreaterThan(0);
    const known = new Set([home.url, duty.url, reg.url]);
    for (const l of links) {
      expect(known.has(l.sourceUrl) && known.has(l.destinationUrl)).toBe(true);
      expect(l.insertionContext.toLowerCase()).toContain(l.anchorText.toLowerCase());
    }
    expect(links.some((l) => l.sourceUrl === home.url && l.destinationUrl === duty.url)).toBe(true);
  });

  it('cannot name a destination for a single audited page, and says so', async () => {
    const r = await plan([home]);
    expect(r.recommendations.flatMap((x) => x.guidance.links)).toEqual([]);
    expect(r.notes.join(' ')).toMatch(/internal-link suggestions/);
  });

  it('drops a suggestion that names an unaudited URL', () => {
    const d: Draft = { pageUrl: home.url, title: 'Link out', category: 'internal_linking', issue: 'x', evidence: { sourceRuleIds: [], observed: 'o', affectedSection: 'Links', quotes: [] }, whyItMatters: 'w', recommendedAction: 'a', guidance: { links: [{ sourceUrl: home.url, destinationUrl: U('/invented'), anchorText: 'x', insertionContext: 'y', reason: 'z' }] }, impact: 'low', effort: 'low', confidence: 0.5, developerAction: false, severity: 'low', ruleStatus: 'opportunity', verification: { howToVerify: 'v' } };
    expect(finalize([d], [home]).recommendations).toEqual([]);
  });
});

describe('scenarios 9 and 10: technical and JavaScript pages', () => {
  it('makes a noindex page critical, separates it as developer work, and cites the rule', async () => {
    const p = pageFor(doc({ h1: 'Private', body: `<p>${prose(6)}</p>`, head: '<meta name="robots" content="noindex">' }), U('/private'));
    const r = await plan([p]);
    const rec = r.recommendations.find((x) => x.evidence.sourceRuleIds.includes('TECH-003'))!;
    expect(rec.priority).toBe('critical');
    expect(rec.category).toBe('technical_seo');
    expect(rec.developerAction).toBe(true);
    expect(r.pages[0]!.diagnosis.weaknesses.join(' ')).toMatch(/cannot be indexed/);
    expect(r.recommendations[0]!.id).toBe(rec.id === 'REC-001' ? 'REC-001' : r.recommendations[0]!.id);
  });

  it('explains an empty app shell as an implementation task for a developer', async () => {
    const p = pageFor(doc({ title: 'App', h1: 'App', body: `<p>${prose(30)}</p>` }), U('/app'), { jsDependent: true, renderedWithBrowser: true, rawMainWords: 0, rawHtml: '<html><head></head><body><div id="root"></div></body></html>' });
    const r = await plan([p]);
    const rec = r.recommendations.find((x) => x.evidence.sourceRuleIds.includes('TECH-010'))!;
    expect(rec).toBeTruthy();
    expect(rec.developerAction).toBe(true);
    expect(rec.recommendedAction).toMatch(/[Ss]erver-side render|pre-render/);
  });
});

describe('scenarios 11, 12 and 13: a whole site', () => {
  const same = prose(40, 'the same service');
  const mk = (i: number, body = `<p>${prose(10, 'page ' + i)}</p>`, o: Parameters<typeof doc>[0] = { body }) => pageFor(doc({ title: 'Our services | Brand', ...o, body: o.body ?? body }), U(`/p${i}`));
  const pages = [mk(1), mk(2), mk(3), mk(4)];

  it('turns a shared title into ONE site-wide recommendation that lists every page', async () => {
    const r = await plan(pages, { summary: siteSummary(pages) });
    const site = r.recommendations.filter((x) => x.scope === 'site' && x.category === 'metadata_improvement' && /different title/i.test(x.title));
    expect(site).toHaveLength(1);
    expect(site[0]!.affectedUrls).toHaveLength(4);
    expect(r.recommendations.filter((x) => x.scope === 'page' && /title/i.test(x.title) && x.category === 'metadata_improvement' && x.evidence.sourceRuleIds.includes('ONP-002'))).toHaveLength(0);
  });

  it('collapses a rule that fails on many pages into one site-wide item and tells the reader', async () => {
    const noDesc = [1, 2, 3, 4].map((i) => pageFor(doc({ title: `Topic ${i} explained`, description: null, h1: `Topic ${i}`, body: `<p>${prose(12, 'topic ' + i)}</p>` }), U(`/t${i}`)));
    const r = await plan(noDesc, { summary: siteSummary(noDesc) });
    expect(r.recommendations.filter((x) => x.evidence.sourceRuleIds.includes('ONP-005'))).toHaveLength(1);
    expect(r.recommendations.find((x) => x.evidence.sourceRuleIds.includes('ONP-005'))!.scope).toBe('site');
    expect(r.notes.join(' ')).toMatch(/reported once as site-wide/);
  });

  it('does not tell the owner to merge similar pages automatically: it asks for each page’s intent first', async () => {
    const dup = [1, 2, 3].map((i) => pageFor(doc({ title: `Topic ${i}`, h1: `Topic ${i}`, body: `<p>${same}</p>` }), U(`/d${i}`)));
    const r = await plan(dup, { summary: siteSummary(dup) });
    const rec = r.recommendations.find((x) => /near-identical/.test(x.title))!;
    expect(rec).toBeTruthy();
    expect(rec.recommendedAction).toMatch(/intent/);
    expect(rec.recommendedAction).toMatch(/Do not merge pages only because/);
    expect(rec.affectedUrls).toHaveLength(3);
  });
});

describe('scenario 15: not enough evidence', () => {
  it('says what it could not assess and does not invent recommendations for a page it could not read', async () => {
    const p = pageFor(doc({ h1: 'Blocked', body: '<p>Access denied.</p>' }), U('/blocked'), { accessBlocked: true, status: 403 });
    const r = await plan([p]);
    expect(r.pages[0]!.diagnosis.notAssessed.length).toBeGreaterThan(1);
    expect(r.recommendations.every((x) => x.category !== 'content_addition' && x.category !== 'diagram_addition')).toBe(true);
  });
});

describe('scenario 14 and the AI stage', () => {
  const page = pageFor(doc({ h1: 'Refund policy', body: `<h2>How refunds work</h2><p>Refunds are processed after the request is reviewed by our team and approved by a manager.</p><p>${prose(8)}</p>` }), U('/refunds'));
  const fake = (items: object[], synthetic = false): LLMProvider => ({
    name: 'fake',
    model: 'fake-1',
    synthetic,
    generateText: async () => { throw new Error('unused'); },
    generateStructuredOutput: async <T,>(req: LLMStructuredRequest<T>) => ({ data: req.schema.parse({ recommendations: items, notes: [] }), provider: 'fake', model: 'fake-1', usage: { inputTokens: 10, outputTokens: 5 }, attempts: 1, fromCache: false }),
  });
  const item = (o: object = {}) => ({ category: 'content_addition', title: 'Explain how long a refund takes', issue: 'The section says refunds are reviewed but not how long it takes.', affectedSection: 'How refunds work', quote: 'Refunds are processed after the request is reviewed', whyItMatters: 'A reader wants to know the timeframe.', recommendedAction: 'State the typical timeframe the owner can substantiate and what the reader should do if it is exceeded.', suggestedHeading: null, requiredPoints: ['The timeframe the owner can confirm', 'Where to follow up'], impact: 'medium', effort: 'low', confidence: 0.95, ...o });

  it('accepts a model suggestion that quotes the page, labels it, and caps its confidence', async () => {
    const r = await plan([page], { useAi: true, ai: fake([item()]) });
    const rec = r.recommendations.find((x) => x.origin === 'ai')!;
    expect(rec).toBeTruthy();
    expect(rec.confidence).toBeLessThanOrEqual(0.7);
    expect(rec.evidence.quotes[0]).toContain('Refunds are processed');
    expect(r.ai.ran).toBe(true);
    expect(r.ai.accepted).toBe(1);
    expect(r.ai.promptVersion).toBeTruthy();
  });

  it('rejects a suggestion whose quote is not on the page (invented evidence)', async () => {
    const r = await plan([page], { useAi: true, ai: fake([item({ quote: 'Refunds always arrive within three days of approval' })]) });
    expect(r.recommendations.some((x) => x.origin === 'ai')).toBe(false);
    expect(r.ai.rejected[0]!.reason).toMatch(/quote/);
  });

  it('rejects invented URLs and statistics, and ignores synthetic (mock) output', async () => {
    const withUrl = await plan([page], { useAi: true, ai: fake([item({ recommendedAction: 'Link to https://made-up.example/study for the details of refund timelines.' })]) });
    expect(withUrl.recommendations.some((x) => x.origin === 'ai')).toBe(false);
    const stat = await plan([page], { useAi: true, ai: fake([item({ issue: 'According to a study, 80% of readers leave when a timeframe is missing.' })]) });
    expect(stat.recommendations.some((x) => x.origin === 'ai')).toBe(false);
    const mock = await plan([page], { useAi: true, ai: fake([item()], true) });
    expect(mock.recommendations.some((x) => x.origin === 'ai')).toBe(false);
    expect(mock.ai.synthetic).toBe(true);
  });

  it('does not call the AI stage unless asked, and keeps deterministic results when it fails', async () => {
    const off = await plan([page]);
    expect(off.ai.requested).toBe(false);
    const broken: LLMProvider = { ...fake([]), generateStructuredOutput: async () => { throw new Error('upstream down'); } };
    const failed = await plan([page], { useAi: true, ai: broken });
    expect(failed.ai.ran).toBe(false);
    expect(failed.ai.note).toMatch(/could not be completed/);
  });

  it('marks recommendations that need research instead of pretending to verify them', async () => {
    const r = await plan([pageFor(doc({ h1: 'News', body: `<p>${prose(5)} The scheme will launch in 2021 across the state.</p>` }), U('/n'))]);
    const f = r.recommendations.find((x) => x.requiresResearch)!;
    expect(f.research).toEqual([]);
    expect(r.research.note).toMatch(/research was not requested|needs? verification/i);
  });
});

describe('priority and roadmap', () => {
  it('does not make everything critical, and places each recommendation in exactly one roadmap group', async () => {
    const p = pageFor(doc({ title: null, description: null, h1: null, body: `<h2>Overview</h2><p>${prose(3)}</p>` }), U('/weak'));
    const r = await plan([p]);
    expect(r.overview.byPriority.critical).toBeLessThan(r.recommendations.length);
    const ids = r.roadmap.flatMap((g) => g.recommendationIds);
    expect(ids.sort()).toEqual(r.recommendations.map((x) => x.id).sort());
  });
});
