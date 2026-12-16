import { AppError } from '../../../shared/errors';
import { GUIDES_DATA, GUIDES_HELPER, GUIDES_HELPER_SOURCE, GUIDES_ROUTE, GUIDES_ROUTE_SOURCE, GUIDES_VERSION_MARK, GUIDE_PATCHES, emptyGuideData, guideLinkBlock, serializeGuides, type GuideData, type GuideEntry } from '../editor/guides';
import { locatePages, routeSegments } from '../editor/locate';
import { RUNTIME_SOURCE, RUNTIME_VERSION_MARK, hookContent, importSpecFor, pathKey, syntaxProblem, type OverrideData } from '../editor/overrides';
import { findPullRequestByBranch } from './prService';
import { listFiles, listRepos, openPullRequest, readFile, type PullRequestResult } from './repoService';

/**
 * Opens one pull request that adds new guide pages to the website, and links them both ways: each guide lists the
 * pages it relates to (in its own data), and each of those pages gets a "Related guide" link through the overrides
 * data file (the same reviewed mechanism as other text changes). The first pull request also installs the guide
 * route and helper (see editor/guides.ts); after that, a new guide changes only lib/rankpilot/guides.json (and the
 * overrides file for the links back). New pages are never merged by RankPilot.
 */

export interface GuideToPublish {
  entry: GuideEntry;
  /** why it exists, in words, for the reviewer */
  evidence: string[];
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
  pullRequest: PullRequestResult | null;
  note: string;
}

const MAX_PR_FILES = 20;

export async function publishGuides(i: { installationId: number; repo: string; base?: string; guides: GuideToPublish[]; dryRun: boolean; branch: string; siteHost: string }): Promise<GuidePublishOutcome> {
  const repoInfo = (await listRepos(i.installationId)).find((r) => r.fullName.toLowerCase() === i.repo.toLowerCase());
  if (!repoInfo) throw new AppError(403, 'REPO_NOT_GRANTED', 'RankPilot has not been given access to that repository. Add it on GitHub, then try again.');
  const base = i.base ?? repoInfo.defaultBranch;
  const { paths } = await listFiles(i.installationId, repoInfo.fullName, base);
  const prefix = paths.some((p) => p.startsWith('src/app/')) ? 'src/' : '';
  if (!paths.some((p) => p === `${prefix}app/layout.tsx` || p === `${prefix}app/page.tsx`)) throw new AppError(409, 'NOT_A_NEXT_SITE', `${repoInfo.fullName} has no app/layout.tsx or app/page.tsx, so it does not look like a Next.js website RankPilot can add pages to. Choose the website's repository.`);
  const at = (p: string) => `${prefix}${p}`;
  const dataPath = at(GUIDES_DATA);
  const helperPath = at(GUIDES_HELPER);
  const routePath = at(GUIDES_ROUTE);
  const overridesData = at('lib/rankpilot/overrides.json');
  const overridesHelper = at('lib/rankpilot/overrides.tsx');
  const read = (p: string) => readFile(i.installationId, repoInfo.fullName, p, base);

  let data: GuideData = emptyGuideData();
  if (paths.includes(dataPath)) {
    try {
      data = JSON.parse(await read(dataPath)) as GuideData;
      if (!Array.isArray(data.guides)) throw new Error('no guides');
    } catch {
      throw new AppError(409, 'GUIDES_UNREADABLE', `${dataPath} exists but is not valid, so RankPilot did not touch it.`);
    }
  }
  const files = new Map<string, string>();
  const manualSteps: string[] = [];

  // the one-time hook
  const helperNow = paths.includes(helperPath) ? await read(helperPath).catch(() => '') : null;
  const install = helperNow === null || !helperNow.includes(GUIDES_VERSION_MARK);
  if (install) {
    files.set(helperPath, GUIDES_HELPER_SOURCE);
    if (!paths.includes(routePath)) files.set(routePath, GUIDES_ROUTE_SOURCE);
    for (const p of GUIDE_PATCHES) {
      const path = at(p.path);
      if (!paths.includes(path)) {
        manualSteps.push(`${path} was not found: ${p.what}`);
        continue;
      }
      const src = await read(path);
      const next = p.apply(src);
      if (next === null) {
        manualSteps.push(`${path}: the line RankPilot anchors on has changed, so this was not edited. ${p.what}`);
        continue;
      }
      const broken = next !== src ? await syntaxProblem(path, next) : null;
      if (broken) {
        manualSteps.push(`${path}: not edited, because ${broken}. ${p.what}`);
        continue;
      }
      if (next !== src) files.set(path, next);
    }
  }

  const added: GuideToPublish[] = [];
  const skipped: { slug: string; reason: string }[] = [];
  for (const g of i.guides) {
    if (data.guides.some((x) => x.slug === g.entry.slug)) {
      skipped.push({ slug: g.entry.slug, reason: 'Already in guides.json.' });
      continue;
    }
    data.guides.push(g.entry);
    added.push(g);
  }
  if (!added.length) return { dryRun: i.dryRun, repo: repoInfo.fullName, base, install, files: [], added: [], skipped, linksBack: [], manualSteps, pullRequest: null, note: 'Every guide is already on the site, so there is nothing to publish.' };
  files.set(dataPath, serializeGuides(data));

  // links back: a "Related guide" block on each related page, through the overrides data file and its route hook
  let overrides: OverrideData = {};
  let overridesBroken = false;
  if (paths.includes(overridesData)) {
    try {
      overrides = JSON.parse(await read(overridesData)) as OverrideData;
    } catch {
      overridesBroken = true;
    }
  }
  const linksBack: GuidePublishOutcome['linksBack'] = [];
  const repoLooksRight = true;
  const hooked = new Map<string, string>();
  let overridesUsed = false;
  for (const g of added) {
    for (const r of g.entry.related) {
      const url = new URL(r.url, `https://${i.siteHost}`).toString();
      const key = pathKey(url);
      if (overridesBroken) {
        linksBack.push({ page: r.url, guide: g.entry.slug, status: 'saved-not-wired', reason: `${overridesData} is not valid JSON, so it was not touched.` });
        continue;
      }
      const block = guideLinkBlock(g.entry.title, g.entry.slug);
      const entry = (overrides[key] ??= {});
      const content = (entry.content ??= []);
      if (!content.some((c) => c.id === block.id)) content.push(block);
      overridesUsed = true;
      const cand = repoLooksRight ? locatePages(paths, url)[0] : undefined;
      if (!cand) {
        linksBack.push({ page: r.url, guide: g.entry.slug, status: 'saved-not-wired', reason: 'No route file for this page was found, so a developer has to connect it.' });
        continue;
      }
      const src = hooked.get(cand.file) ?? (await read(cand.file));
      const hook = hookContent(src, routeSegments(cand.file) ?? [], importSpecFor(cand.file, src, at('lib/rankpilot/overrides')), cand.file);
      if ('error' in hook) {
        linksBack.push({ page: r.url, guide: g.entry.slug, status: 'saved-not-wired', reason: hook.error });
        continue;
      }
      const broken = hook.content !== src ? await syntaxProblem(cand.file, hook.content) : null;
      if (broken) {
        linksBack.push({ page: r.url, guide: g.entry.slug, status: 'saved-not-wired', reason: broken });
        continue;
      }
      if (hook.content !== src) hooked.set(cand.file, hook.content);
      linksBack.push({ page: r.url, guide: g.entry.slug, status: 'wired', reason: null });
    }
  }
  if (overridesUsed) {
    files.set(overridesData, `${JSON.stringify(Object.fromEntries(Object.entries(overrides).sort(([a], [b]) => a.localeCompare(b))), null, 2)}\n`);
    const ov = paths.includes(overridesHelper) ? await read(overridesHelper).catch(() => '') : null;
    if (ov === null || !ov.includes(RUNTIME_VERSION_MARK)) files.set(overridesHelper, RUNTIME_SOURCE);
    for (const [f, c] of hooked) files.set(f, c);
  }

  if (files.size > MAX_PR_FILES) throw new AppError(409, 'TOO_MANY_FILES', `These guides touch ${files.size} files and one pull request carries at most ${MAX_PR_FILES}. Publish fewer guides at once.`);
  const out: GuidePublishOutcome = { dryRun: i.dryRun, repo: repoInfo.fullName, base, install, files: [...files.keys()], added: added.map((g) => g.entry.slug), skipped, linksBack, manualSteps, pullRequest: null, note: '' };
  if (i.dryRun) {
    out.note = `Dry run: ${added.length} guide${added.length === 1 ? '' : 's'} would be added in ${files.size} file${files.size === 1 ? '' : 's'}${install ? ' (including the one-time hook)' : ''}. Nothing was written to GitHub.`;
    return out;
  }
  const existing = await findPullRequestByBranch(i.installationId, repoInfo.fullName, i.branch);
  if (existing) throw new AppError(409, 'PR_EXISTS', `A pull request from ${i.branch} already exists (#${existing.number}). Merge or close it first.`);

  const guideLines = added.flatMap((g) => [
    `#### \`/guides/${g.entry.slug}\`: ${g.entry.h1}`,
    `- Topic: "${g.entry.topic}". ${g.entry.sections.length} sections, ${g.entry.faqs.length} questions.`,
    ...g.evidence.map((e) => `- ${e}`),
    `- Links to: ${g.entry.related.length ? g.entry.related.map((r) => `\`${r.url}\``).join(', ') : 'no page (none matched)'}.`,
    '',
  ]);
  const unwired = linksBack.filter((l) => l.status === 'saved-not-wired');
  const body = [
    `New guide pages for ${i.siteHost}, written by RankPilot from what people ask on Google, Reddit and Quora, for topics the site has no page for.`,
    '',
    '### What these pages are, and are not',
    '- Each is an explainer that answers questions people ask. It holds **no prices, RERA details, distances, returns or dates**: every sentence with one was dropped, and the text tells readers where to check them.',
    '- The text is original wording, written by an AI and checked sentence by sentence. A person must read it before merging.',
    '- Each page links to the site\'s own related pages, and each of those pages gets a "Related guide" link back.',
    '',
    '### Guides in this pull request',
    ...guideLines,
    '### Links back from existing pages',
    ...(linksBack.length ? linksBack.map((l) => `- \`${l.page}\` → \`/guides/${l.guide}\`: ${l.status === 'wired' ? 'shown after the page\'s content' : `saved in \`${overridesData}\` but not shown yet. ${l.reason}`}`) : ['- None (no related page matched).']),
    ...(unwired.length ? ['', `${unwired.length} link${unwired.length === 1 ? '' : 's'} back are saved but do nothing until a developer wraps those routes the way \`${overridesHelper}\` expects.`] : []),
    ...(install
      ? [
          '',
          '### One-time hook (this pull request only)',
          `- \`${helperPath}\` reads and validates \`${dataPath}\` (plain text only, links only to paths on the site).`,
          ...(files.has(routePath) ? [`- \`${routePath}\` renders a guide at \`/guides/<slug>\`, with its title, description, canonical URL, Article, FAQ and breadcrumb data.`] : []),
          ...GUIDE_PATCHES.filter((p) => files.has(at(p.path))).map((p) => `- \`${at(p.path)}\`: ${p.what}`),
          ...(manualSteps.length ? ['', '**Steps for a developer** (RankPilot did not guess at changed code):', ...manualSteps.map((s) => `- ${s}`)] : []),
          '',
          'Later guide pull requests change only the data files.',
        ]
      : []),
    '',
    '### Before you merge',
    '- Open each guide on the preview and read it. Delete an entry from `guides.json` to drop the page.',
    '- Check that every claim is something you would say. The text names no price or project fact, but read it anyway.',
    '- RankPilot never merges new pages by itself.',
  ].join('\n');
  const pr = await openPullRequest({
    installationId: i.installationId,
    repo: repoInfo.fullName,
    base,
    branch: i.branch,
    files: [...files].map(([path, content]) => ({ path, content })),
    title: `SEO: ${added.length} new guide page${added.length === 1 ? '' : 's'} from what people search${install ? ' (installs the guides route)' : ''}`,
    body,
  });
  out.pullRequest = pr;
  out.note = `Pull request #${pr.number} is open. A person reviews and merges it.`;
  return out;
}
