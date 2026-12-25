import { AppError } from '../../../shared/errors';
import { propertyFor, recordOpened, refreshRows, rowsOfPr, type OpenedRow } from '../../results/services/ledger';
import { GUIDES_DATA, GUIDES_HELPER, GUIDES_HELPER_SOURCE, GUIDES_ROUTE, GUIDES_SITEMAP, GUIDES_VERSION_MARK, GUIDE_PATCHES, emptyGuideData, guidesRouteSource, guidesSitemapSource, serializeGuides, type GuideData, type GuideEntry } from '../editor/guides';
import { locatePages, routeSegments } from '../editor/locate';
import { pathKey, syntaxProblem } from '../editor/overrides';
import { MAX_LINKS_PER_PAGE, helperImportFor, linksFilePath, readPageFile, serializePage, sharedFiles, siteLayout, usesCacheComponents, wrapRoute } from '../editor/pageChanges';
import { code, words } from '../editor/prText';
import { siteTitleSuffix, type RepoView } from './changePlan';
import type { PrState } from './prService';
import { grantedRepo, repoView } from './publishService';
import type { PullRequestResult } from './repoService';
import { inLane, peekLane, pushToLane, type LaneRef } from './rollingService';

/**
 * Adds new guide pages to the website, in the one pull request RankPilot keeps open for new pages. Guides and pages are
 * linked both ways: each guide lists the pages it relates to (in its own data), and each of those pages gets a link back
 * through a small file of its own (see editor/pageChanges.ts), so this pull request never conflicts with the one that
 * changes existing pages. The first one also adds the guide route and helper (see editor/guides.ts); after that a new
 * guide is data only. New pages are never merged by RankPilot.
 */

export interface GuideToPublish {
  entry: GuideEntry;
  /** why it exists, in words, for the reviewer */
  evidence: string[];
}

export interface GuidesInput {
  installationId: number;
  repo: string;
  base?: string;
  guides: GuideToPublish[];
  dryRun: boolean;
  siteHost: string;
  /** the site's address as visitors see it (https://www.example.com); without it, https://<siteHost> */
  origin?: string;
  siteUrl?: string;
  /** the person who read the guides in RankPilot, or null when nobody has */
  readBy?: string | null;
  /** why the guides that already wait in the pull request exist */
  evidenceOf?: (slugs: string[]) => Promise<Map<string, string[]>>;
}

export interface GuidePublishOutcome {
  dryRun: boolean;
  repo: string;
  base: string;
  install: boolean;
  files: string[];
  added: string[];
  skipped: { slug: string; reason: string }[];
  linksBack: { page: string; guide: string; status: 'wired' | 'saved-not-wired'; reason: string | null }[];
  manualSteps: string[];
  /** the open pull request these guides join; null when a new one is needed */
  joins: { number: number; url: string } | null;
  pullRequest: PullRequestResult | null;
  note: string;
}

/** A guide takes minutes to read properly, so few wait at once. */
export const MAX_GUIDES_PER_PR = 5;

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

interface GuidePlan {
  out: GuidePublishOutcome;
  files: Map<string, string>;
  /** every guide the pull request holds after this */
  inPr: GuideEntry[];
  rows: OpenedRow[];
}

async function readGuides(view: RepoView, dataPath: string): Promise<GuideData> {
  if (!view.paths.includes(dataPath)) return emptyGuideData();
  try {
    const data = JSON.parse(await view.read(dataPath)) as GuideData;
    if (!Array.isArray(data.guides)) throw new Error('no guides');
    return data;
  } catch {
    throw new AppError(409, 'GUIDES_UNREADABLE', `${dataPath} exists but is not valid, so RankPilot did not touch it.`);
  }
}

async function plan(i: GuidesInput, lane: LaneRef, open: PrState | null): Promise<GuidePlan> {
  const baseView = await repoView(i.installationId, lane.repo, lane.base);
  const view = open ? await repoView(i.installationId, lane.repo, open.headSha) : baseView;
  const { paths, read } = view;
  const layout = siteLayout(paths);
  const { prefix } = layout;
  if (!paths.some((p) => new RegExp(`^${prefix}app/(?:layout|page)\\.(?:tsx|jsx|js)$`).test(p))) throw new AppError(409, 'NOT_A_NEXT_SITE', `${lane.repo} has no app/layout or app/page file, so it does not look like a Next.js website RankPilot can add pages to. Choose the website's repository.`);
  if (!layout.helperPath.endsWith('.tsx')) throw new AppError(409, 'NOT_A_TYPESCRIPT_SITE', `${lane.repo} is not written in TypeScript. RankPilot can change its pages, but cannot add new ones to it yet.`);
  const at = (p: string) => `${prefix}${p}`;
  const origin = (i.origin ?? `https://${i.siteHost}`).replace(/\/+$/, '');
  const suffix = await siteTitleSuffix(view, prefix);
  const site = { origin, name: suffix?.replace(/^[\s|·:–—-]+/, '').trim() || i.siteHost };
  const files = new Map<string, string>();
  const manualSteps: string[] = [];

  const data = await readGuides(view, at(GUIDES_DATA));
  const onBase = new Set((open ? await readGuides(baseView, at(GUIDES_DATA)) : data).guides.map((g) => g.slug));
  const skipped: GuidePublishOutcome['skipped'] = [];
  const added: GuideToPublish[] = [];
  for (const g of i.guides) {
    if (data.guides.some((x) => x.slug === g.entry.slug)) skipped.push({ slug: g.entry.slug, reason: 'Already in guides.json.' });
    else {
      data.guides.push(g.entry);
      added.push(g);
    }
  }
  const inPr = data.guides.filter((g) => !onBase.has(g.slug));

  // the route and its helper, once
  const helperNow = paths.includes(at(GUIDES_HELPER)) ? await read(at(GUIDES_HELPER)).catch(() => '') : null;
  const install = helperNow === null || !helperNow.includes(GUIDES_VERSION_MARK);
  if (install && added.length) {
    files.set(at(GUIDES_HELPER), GUIDES_HELPER_SOURCE);
    if (!paths.includes(at(GUIDES_ROUTE))) files.set(at(GUIDES_ROUTE), guidesRouteSource(site));
    let listed = false;
    for (const p of GUIDE_PATCHES) {
      const path = at(p.path);
      const src = paths.includes(path) ? await read(path) : null;
      const next = src === null ? null : p.apply(src);
      const broken = next !== null && next !== src ? await syntaxProblem(path, next) : null;
      if (next === null || broken) continue;
      if (next !== src) files.set(path, next);
      listed = true;
    }
    if (!listed) {
      files.set(at(GUIDES_SITEMAP), guidesSitemapSource(site));
      manualSteps.push(`The guides have a sitemap of their own at ${origin}/guides/sitemap.xml, because RankPilot could not add them to the site's sitemap safely. Add that address in Search Console > Sitemaps.`);
    }
  }
  if (added.length) files.set(at(GUIDES_DATA), serializeGuides(data));

  // links back: one small file per related page, and the route connected when it is not yet
  const linksBack: GuidePublishOutcome['linksBack'] = [];
  const links = new Map<string, { href: string; text: string }[]>();
  const cacheComponents = await usesCacheComponents(paths, read);
  for (const g of added) {
    for (const r of g.entry.related) {
      const url = new URL(r.url, origin).toString();
      const file = linksFilePath(layout, url);
      const not = (reason: string) => void linksBack.push({ page: r.url, guide: g.entry.slug, status: 'saved-not-wired', reason });
      if (!links.has(file)) links.set(file, paths.includes(file) ? (readPageFile(await read(file))?.entry.links ?? []) : []);
      const own = links.get(file)!;
      const href = `/guides/${g.entry.slug}`;
      if (!own.some((l) => l.href === href)) {
        if (own.length >= MAX_LINKS_PER_PAGE) {
          not(`That page already has ${MAX_LINKS_PER_PAGE} links added by RankPilot.`);
          continue;
        }
        own.push({ href, text: g.entry.title });
      }
      files.set(file, serializePage(url, { links: own }));
      const cand = locatePages(paths, url)[0];
      if (!cand) {
        not('No route file for this page was found, so a developer has to connect it.');
        continue;
      }
      const src = files.get(cand.file) ?? (await read(cand.file));
      const w = wrapRoute(src, cand.file, routeSegments(cand.file) ?? [], helperImportFor(cand.file, src, layout, paths), { cacheComponents });
      const broken = w.content !== src ? await syntaxProblem(cand.file, w.content) : null;
      if (broken || !w.page) {
        not(broken ?? w.pageProblem ?? 'This page cannot show it.');
        continue;
      }
      if (w.content !== src) files.set(cand.file, w.content);
      linksBack.push({ page: r.url, guide: g.entry.slug, status: 'wired', reason: null });
    }
  }
  if (links.size) for (const f of await sharedFiles(layout, paths, read)) files.set(f.path, f.content);

  const siteUrl = i.siteUrl ?? (await propertyFor(origin));
  const rows: OpenedRow[] = added.map((g) => ({
    siteUrl,
    installationId: i.installationId,
    repo: lane.repo,
    base: lane.base,
    pageUrl: `${origin}/guides/${g.entry.slug}`,
    path: pathKey(`/guides/${g.entry.slug}`),
    source: { kind: 'guide', id: g.entry.slug },
    handoffId: null,
    changes: [{ changeId: 'NEW', type: 'new_page', before: null, after: g.entry.title }],
    readBy: i.readBy ?? null,
    why: g.evidence[0] ?? null,
    file: at(GUIDES_DATA),
    unwired: false,
    titleSuffix: suffix,
  }));
  const out: GuidePublishOutcome = { dryRun: i.dryRun, repo: lane.repo, base: lane.base, install, files: added.length ? [...files.keys()].sort() : [], added: added.map((g) => g.entry.slug), skipped, linksBack, manualSteps, joins: open ? { number: open.number, url: open.url } : null, pullRequest: null, note: '' };
  if (!added.length) out.note = 'Every guide is already on the site or in the open pull request, so there is nothing to publish.';
  return { out, files, inPr, rows };
}

function text(i: GuidesInput, p: GuidePlan, evidence: Map<string, string[]>, dataPath: string): string {
  const { out } = p;
  const loose = out.linksBack.filter((l) => l.status === 'saved-not-wired');
  return [
    `New pages for ${i.siteHost}, written by RankPilot. The site has no page for these topics yet.`,
    '',
    `> **The words were written by an AI. ${i.readBy ? `${code(i.readBy)} read the newest in RankPilot.` : 'Nobody has read them yet.'}** Merging is the approval: read each page first.`,
    '',
    ...p.inPr.flatMap((g) => [
      `- [ ] **${words(g.h1)}**`,
      `  - address: ${code(`/guides/${g.slug}`)}`,
      `  - title in Google: ${code(g.title)}`,
      `  - ${plural(g.sections.length, 'section')}, ${plural(g.faqs.length, 'question')}, links to ${plural(g.related.length, 'page')} of the site`,
      ...(evidence.get(g.slug) ?? []).map((e) => `  - ${words(e)}`),
    ]),
    '',
    '### Before you merge',
    `- Read the text in ${code(dataPath)}. To drop a page, delete its entry there.`,
    '- Is each page worth reading for someone who already read the first Google result? If not, drop it: many thin pages harm the whole site.',
    '- Sentences with prices, RERA details, distances, returns or dates were dropped by a filter. A filter can miss one.',
    ...(loose.length ? ['', `**Not shown yet:** ${plural(loose.length, 'link')} from existing pages. ${loose[0]!.reason}`] : []),
    ...(out.manualSteps.length ? ['', '### To do by hand', ...out.manualSteps.map((s) => `- ${s}`)] : []),
    '',
    'RankPilot never merges new pages by itself. More guides are added to this pull request until it is merged or closed.',
  ].join('\n');
}

export async function publishGuides(i: GuidesInput): Promise<GuidePublishOutcome> {
  const repo = await grantedRepo(i.installationId, i.repo);
  const lane: LaneRef = { installationId: i.installationId, repo: repo.fullName, base: i.base ?? repo.defaultBranch, lane: 'new-pages' };
  const check = (p: GuidePlan) => {
    if (p.inPr.length > MAX_GUIDES_PER_PR && p.out.added.length) throw new AppError(409, 'PR_FULL', p.out.joins ? `Pull request #${p.out.joins.number} already holds ${plural(p.inPr.length - p.out.added.length, 'new page')}, and one person can read about ${MAX_GUIDES_PER_PR} properly at once. These stay drafts until it is merged or closed.` : `One pull request holds at most ${MAX_GUIDES_PER_PR} new pages, so each one is really read. Choose fewer.`);
  };
  if (i.dryRun) {
    const p = await plan(i, lane, await peekLane(lane));
    check(p);
    if (p.out.added.length) p.out.note = `Dry run: ${plural(p.out.added.length, 'guide')} would be added in ${plural(p.files.size, 'file')}${p.out.install ? ' (including the route that shows guides)' : ''}. Nothing was written to GitHub.`;
    return p.out;
  }
  return inLane(lane, async (open) => {
    const p = await plan(i, lane, open);
    if (!p.out.added.length) return p.out;
    check(p);
    const existing = open ? await refreshRows(await rowsOfPr(lane.repo, open.number, ['in_pr']), await repoView(i.installationId, lane.repo, open.headSha)) : { rows: [], gone: [] };
    const waiting = p.inPr.map((g) => g.slug).filter((s) => !p.out.added.includes(s));
    const evidence = new Map([...((await i.evidenceOf?.(waiting)) ?? []), ...i.guides.map((g) => [g.entry.slug, g.evidence] as const)]);
    const pr = await pushToLane(lane, open, {
      files: [...p.files].map(([path, content]) => ({ path, content })),
      message: `SEO: add ${plural(p.out.added.length, 'new page')}\n\n${p.out.added.map((s) => `- /guides/${s}`).join('\n')}`,
      title: `SEO: add ${plural(p.inPr.length, 'new page')}`,
      body: () => text(i, p, evidence, p.rows[0]!.file!),
    });
    await recordOpened(p.rows, { number: pr.number, url: pr.url, branch: pr.branch }, existing);
    return { ...p.out, pullRequest: pr, note: `${open ? `Added to pull request #${pr.number}, which was already open.` : `Pull request #${pr.number} is open.`} A person reads and merges it.` };
  });
}
