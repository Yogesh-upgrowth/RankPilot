import { AppError, NotFoundError } from '../../../shared/errors';
import { getHandoff } from '../../handoff/services/handoffService';
import type { HandoffChange, HandoffPack } from '../../handoff/types';
import { editPage, type ChangeInput, type PageEdit } from '../editor/editEngine';
import { locatePages, routeSegments } from '../editor/locate';
import { CONTENT_TYPES, META_TYPES, RUNTIME_SOURCE, RUNTIME_VERSION_MARK, addChange, hookContent, hookMetadata, importSpecFor, isOverrideType, pathKey, syntaxProblem, titleTemplateSuffix, type OverrideData, type OverrideEntry } from '../editor/overrides';
import { GithubPublishDoc } from '../models';
import { listFiles, listRepos, openPullRequest, readFile, type PullRequestResult } from './repoService';

export interface PublishInput { userId: string; handoffId: string; pageUrl: string; installationId: number; repo: string; base?: string; dryRun: boolean }
export interface PublishOutcome {
  dryRun: boolean;
  repo: string;
  base: string;
  pageUrl: string;
  filesRead: string[];
  candidates: PageEdit['candidates'];
  results: (PageEdit['results'][number] & { type?: string })[];
  hunks: PageEdit['hunks'];
  needsAPerson: { changeId: string; text: string }[];
  ai: PageEdit['ai'];
  pullRequest: PullRequestResult | null;
  note: string;
}

export interface HandoffPublishInput {
  userId: string;
  handoffId: string;
  installationId: number;
  repo: string;
  base?: string;
  dryRun: boolean;
  /** publish only these change types (the closed loop sends titles and descriptions only) */
  types?: string[];
  /** exact branch name (the closed loop uses one per cycle, so a retried publish can find its own pull request) */
  branch?: string;
  /** publish only these changes (a cycle that publishes changes a person approved) */
  onlyChangeIds?: string[];
  /** never publish these (changes waiting for a person's approval, or rejected) */
  excludeChangeIds?: string[];
}
export interface HandoffOutcome {
  dryRun: boolean;
  repo: string;
  base: string;
  canOpen: boolean;
  /** why the pull request cannot be opened (null when it can) */
  reason: string | null;
  pages: { pageUrl: string; matchedFile: string | null; results: (PageEdit['results'][number] & { type?: string })[]; hunks: PageEdit['hunks']; needsAPerson: { changeId: string; text: string }[] }[];
  counts: { pages: number; changes: number; applied: number; notApplied: number };
  files: string[];
  ai: { provider: string | null; model: string | null; inputTokens: number; outputTokens: number } | null;
  pullRequest: PullRequestResult | null;
  /** the overrides data file and, per page key touched, its entry before and after (what a revert restores) */
  overrides: { path: string; before: Record<string, OverrideEntry | null>; after: Record<string, OverrideEntry> } | null;
  /** the site's title template suffix that was taken into account (" | Brand"), or null */
  titleSuffix: string | null;
  note: string;
}

const MAX_PR_FILES = 20;

/**
 * One pull request for a whole hand-off pack: every page, every accepted change. Changes are applied to the code in two ways:
 * title, description and inserted text through overrides mode (a data file plus one-time hooks, deterministic), and anything else
 * through literal edits made by the AI editor. A change that can be applied neither way is listed in the pull request text and
 * the page, with the reason. When nothing at all can be applied, no pull request is opened. The base branch is never written.
 */
export async function publishHandoff(i: HandoffPublishInput): Promise<HandoffOutcome> {
  const doc = await getHandoff(i.handoffId);
  const pack = doc.report as HandoffPack;
  const wanted = i.types ? new Set(i.types) : null;
  const only = i.onlyChangeIds ? new Set(i.onlyChangeIds) : null;
  const excluded = new Set(i.excludeChangeIds ?? []);
  const usable = pack.pages
    .map((p) => ({ page: p, changes: p.changes.filter((c) => !c.verdict.doNotPublish && c.decision !== 'skipped' && c.decision !== 'published' && (!wanted || wanted.has(c.type)) && (!only || only.has(c.changeId)) && !excluded.has(c.changeId)) }))
    .filter((x) => x.changes.length);
  if (!usable.length) throw new AppError(409, 'NOTHING_TO_PUBLISH', wanted ? `This hand-off has no ${[...wanted].join(' or ').replace(/_/g, ' ')} changes that can be published.` : 'This hand-off has no changes that can be published (they were marked worse, skipped, or none were applied).');

  const repoInfo = (await listRepos(i.installationId)).find((r) => r.fullName.toLowerCase() === i.repo.toLowerCase());
  if (!repoInfo) throw new AppError(403, 'REPO_NOT_GRANTED', 'RankPilot has not been given access to that repository. Add it on GitHub, then try again.');
  const base = i.base ?? repoInfo.defaultBranch;
  const { paths } = await listFiles(i.installationId, repoInfo.fullName, base);

  // pages are handled one after another; a file changed for one page is what the next page reads, so changes to a shared file stack
  const overlay = new Map<string, string>();
  const readFileOverlay = async (p: string) => overlay.get(p) ?? readFile(i.installationId, repoInfo.fullName, p, base);

  const prefix = paths.some((p) => p.startsWith('src/app/') || p.startsWith('src/pages/')) ? 'src/' : '';
  const DIR = `${prefix}lib/rankpilot`;
  const DATA_PATH = `${DIR}/overrides.json`;
  const HELPER_PATH = `${DIR}/overrides.tsx`;
  let data: OverrideData = {};
  let dataProblem: string | null = null;
  if (paths.includes(DATA_PATH)) {
    try { data = JSON.parse(await readFile(i.installationId, repoInfo.fullName, DATA_PATH, base)) as OverrideData; } catch { dataProblem = `${DATA_PATH} exists but is not valid JSON, so RankPilot did not touch it.`; }
  }
  const dataBefore = JSON.parse(JSON.stringify(data)) as OverrideData;
  // the site's title template ("%s | Brand"): titles are seen rendered, so the suffix is taken off before they are stored
  const layout = [`${prefix}app/layout.tsx`, `${prefix}app/layout.jsx`, `${prefix}app/layout.ts`, `${prefix}app/layout.js`].find((p) => paths.includes(p));
  const titleSuffix = layout ? titleTemplateSuffix(await readFile(i.installationId, repoInfo.fullName, layout, base).catch(() => '')) : null;
  const touchedKeys = new Set<string>();
  let overridesUsed = false;
  /** the repository looks right for this site when at least one of the pages has a route file in it */
  const repoLooksRight = usable.some(({ page }) => locatePages(paths, page.pageUrl).length > 0);
  const UNWIRED = `Saved in ${DATA_PATH}, but no route file for this page was found, so a developer has to connect it (see "Needs connecting" below).`;
  const unwiredIds = new Set<string>();

  const pages: HandoffOutcome['pages'] = [];
  const usage = { ran: false, provider: null as string | null, model: null as string | null, inputTokens: 0, outputTokens: 0 };
  let anyMatch = false;
  const asInput = (c: HandoffChange): ChangeInput => ({ changeId: c.changeId, type: c.type, before: c.before, after: c.after, target: c.target, placement: c.placement, instructions: c.instructions });

  for (const { page, changes } of usable) {
    const byId = new Map(changes.map((c) => [c.changeId, c]));
    const done = new Map<string, PageEdit['results'][number]>();
    const whyNot = new Map<string, string>();
    const cand = locatePages(paths, page.pageUrl)[0];
    if (cand) anyMatch = true;

    const overridable = changes.filter((c) => isOverrideType(c.type));
    if (overridable.length && cand && !dataProblem) {
      const src = await readFileOverlay(cand.file);
      const spec = importSpecFor(cand.file, src, `${DIR}/overrides`);
      let next = src;
      let metaErr: string | null = null;
      let contentErr: string | null = null;
      if (overridable.some((c) => META_TYPES.has(c.type))) { const r = hookMetadata(next, spec); if ('error' in r) metaErr = r.error; else next = r.content; }
      if (overridable.some((c) => CONTENT_TYPES.has(c.type))) { const r = hookContent(next, routeSegments(cand.file) ?? [], spec, cand.file); if ('error' in r) contentErr = r.error; else next = r.content; }
      const broken = next !== src ? await syntaxProblem(cand.file, next) : null;
      if (broken) { next = src; metaErr ??= broken; contentErr ??= broken; }
      const key = pathKey(page.pageUrl);
      let applied = 0;
      for (const c of overridable) {
        const err = (META_TYPES.has(c.type) ? metaErr : contentErr) ?? addChange(data, key, asInput(c), { titleSuffix });
        if (err) whyNot.set(c.changeId, err);
        else { done.set(c.changeId, { changeId: c.changeId, status: 'applied', file: cand.file }); applied++; touchedKeys.add(key); }
      }
      if (applied) { overridesUsed = true; if (next !== src) overlay.set(cand.file, next); }
    } else if (overridable.length && dataProblem) {
      for (const c of overridable) whyNot.set(c.changeId, dataProblem);
    } else if (overridable.length && !cand && repoLooksRight) {
      // no route file for this page, but the repository is the right one: keep the changes in the data file so the pull request
      // carries them, and say plainly that nothing shows on the page until a developer connects the route
      const key = pathKey(page.pageUrl);
      for (const c of overridable) {
        const err = addChange(data, key, asInput(c), { titleSuffix });
        if (err) whyNot.set(c.changeId, err);
        else {
          done.set(c.changeId, { changeId: c.changeId, status: 'applied', file: DATA_PATH, reason: UNWIRED });
          unwiredIds.add(c.changeId);
          overridesUsed = true;
          touchedKeys.add(key);
        }
      }
    }

    // everything overrides mode did not handle goes to the AI editor, which only makes exact literal edits
    const remaining = changes.filter((c) => !done.has(c.changeId));
    let hunks: PageEdit['hunks'] = [];
    if (remaining.length) {
      const edit = await editPage({ pageUrl: page.pageUrl, changes: remaining.map(asInput), paths, readFile: readFileOverlay });
      for (const f of edit.files) overlay.set(f.path, f.content);
      if (edit.candidates.length) anyMatch = true;
      hunks = edit.hunks;
      if (edit.ai) { usage.ran = true; usage.provider = edit.ai.provider; usage.model = edit.ai.model; usage.inputTokens += edit.ai.inputTokens; usage.outputTokens += edit.ai.outputTokens; }
      for (const r of edit.results) done.set(r.changeId, r);
    }
    const results = changes.map((c) => {
      const r = done.get(c.changeId) ?? { changeId: c.changeId, status: 'skipped' as const, reason: 'No result.' };
      const hint = whyNot.get(c.changeId);
      return { ...r, ...(r.status === 'skipped' && hint ? { reason: hint } : {}), type: byId.get(c.changeId)?.type };
    });
    pages.push({ pageUrl: page.pageUrl, matchedFile: cand?.file ?? null, results, hunks, needsAPerson: (page.needsAPerson ?? []).map((n) => ({ changeId: n.changeId, text: n.text })) });
  }

  const files = [...overlay].map(([path, content]) => ({ path, content }));
  if (overridesUsed) {
    for (const k of Object.keys(data)) if (!Object.keys(data[k]!).length) delete data[k];
    files.push({ path: DATA_PATH, content: `${JSON.stringify(Object.fromEntries(Object.entries(data).sort(([a], [b]) => a.localeCompare(b))), null, 2)}\n` });
    // the helper is added once, and replaced (in a pull request a person reviews) when an older version is in the site
    const helperNow = paths.includes(HELPER_PATH) ? await readFile(i.installationId, repoInfo.fullName, HELPER_PATH, base).catch(() => '') : null;
    if (helperNow === null || !helperNow.includes(RUNTIME_VERSION_MARK)) files.push({ path: HELPER_PATH, content: RUNTIME_SOURCE });
  }
  const totalChanges = pages.reduce((n, p) => n + p.results.length, 0);
  const applied = pages.reduce((n, p) => n + p.results.filter((r) => r.status === 'applied').length, 0);
  const host = new URL(usable[0]!.page.pageUrl).hostname;
  const counts = { pages: pages.length, changes: totalChanges, applied, notApplied: totalChanges - applied };

  let reason: string | null = null;
  if (!anyMatch) reason = `No page in ${repoInfo.fullName} matches these URLs, so this does not look like the repository for ${host}. Choose that site's repository above (and add it on GitHub if it is not listed).`;
  else if (!applied) reason = `None of the ${totalChanges} change${totalChanges === 1 ? '' : 's'} could be applied to the code, so there is nothing to put in a pull request. The reason for each one is listed below.`;
  else if (files.length > MAX_PR_FILES) reason = `These changes touch ${files.length} files and one pull request carries at most ${MAX_PR_FILES}. Accept fewer pages at once.`;

  const note = applied ? `${applied} of ${totalChanges} changes are applied in ${files.length} file${files.length === 1 ? '' : 's'}.${totalChanges - applied ? ` ${totalChanges - applied} could not be applied and are listed with their reasons.` : ''}` : '';
  const overrides = overridesUsed ? { path: DATA_PATH, before: Object.fromEntries([...touchedKeys].map((k) => [k, dataBefore[k] ?? null])), after: Object.fromEntries([...touchedKeys].filter((k) => data[k]).map((k) => [k, data[k]!])) } : null;
  const out: HandoffOutcome = { dryRun: i.dryRun, repo: repoInfo.fullName, base, canOpen: !reason, reason, pages, counts, files: reason ? [] : files.map((f) => f.path), ai: usage.ran ? { provider: usage.provider, model: usage.model, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens } : null, pullRequest: null, overrides, titleSuffix, note };
  if (reason || i.dryRun) return out;

  const changeLine = (r: PageEdit['results'][number] & { type?: string }) => `  - ${r.status === 'applied' ? 'applied' : 'NOT applied'}: **${r.changeId}** ${(r.type ?? 'change').replace(/_/g, ' ')}${r.file ? ` (${r.file})` : ''}${r.reason ? `: ${r.reason}` : ''}`;
  const body = [
    `Changes prepared by RankPilot for ${host} (hand-off ${i.handoffId}). Every change was accepted by a person and re-audited.`,
    '',
    '### What is in this pull request',
    ...pages.flatMap((p) => [`- ${p.pageUrl}`, ...p.results.map(changeLine)]),
    '',
    ...(overridesUsed ? [
      '### How the changes are applied',
      `- \`${DATA_PATH}\` lists each page's new title, description or extra text, keyed by URL path. Delete an entry to undo it.`,
      `- \`${HELPER_PATH}\` (added once) reads that file. Routes that needed it are wrapped so their generated metadata and page output pass through it; pages with no entry are unchanged.`,
      '- Titles and descriptions are matched through the page\'s canonical URL. Extra text is shown **after the page\'s own content**, not at the exact spot named in the plan.',
      '- A new description that only adds to the current one keeps the generated part live and appends the extra words; a full replacement is static.',
      '',
    ] : []),
    ...(unwiredIds.size
      ? [
          '### Needs connecting',
          `- ${unwiredIds.size} change${unwiredIds.size === 1 ? ' is' : 's are'} saved in \`${DATA_PATH}\` for pages whose route file RankPilot could not find (marked above). They do nothing on the site until a developer wraps those routes the same way as the others.`,
          '',
        ]
      : []),
    '### Before you merge',
    '- Run the build and open the preview of each page listed above; check the title, description and any inserted text.',
    '- Check any figure (pin codes, prices, distances) against a source. Text with a price, a listing count, a RERA number or status, a distance, a return or a possession date is only in an automatic pull request after a person approved it in the RankPilot approval inbox.',
    '- "Verified" means the text was present in a copy of the page when the audit ran. It does not show an effect on search results.',
    '',
    'RankPilot never merges. Only this new branch was written.',
  ].join('\n');
  const pr = await openPullRequest({ installationId: i.installationId, repo: repoInfo.fullName, base, branch: i.branch ?? `rankpilot/${host.replace(/[^a-z0-9]+/gi, '-').toLowerCase().slice(0, 30)}-${i.handoffId.slice(-6)}`, files, title: `SEO: ${applied} accepted change${applied === 1 ? '' : 's'} for ${host}`, body });
  await GithubPublishDoc.create({ userId: i.userId, handoffId: i.handoffId, pageUrl: `${pages.length} pages on ${host}`, repo: repoInfo.fullName, pullRequestUrl: pr.url, pullRequestNumber: pr.number, branch: pr.branch, results: pages.flatMap((p) => p.results) });
  out.pullRequest = pr;
  out.note += ' The pull request is open. Review and merge it on GitHub.';
  return out;
}

const slugOf = (url: string) => new URL(url).pathname.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 40) || 'home';

export function pullRequestText(pageUrl: string, handoffId: string, results: PublishOutcome['results'], changes: Map<string, { type: string; verdict: { status: string; explanation: string } }>, needs: { changeId: string; text: string }[]) {
  const line = (r: PublishOutcome['results'][number]) => {
    const c = changes.get(r.changeId);
    return `- **${r.changeId}** (${c?.type.replace(/_/g, ' ') ?? 'change'}, ${c?.verdict.status ?? 'unverified'})${r.file ? ` in \`${r.file}\`` : ''}${r.reason ? `: ${r.reason}` : ''}`;
  };
  const applied = results.filter((r) => r.status === 'applied');
  const skipped = results.filter((r) => r.status === 'skipped');
  return [
    `Content changes for ${pageUrl}, prepared by RankPilot (hand-off ${handoffId}).`,
    '',
    '### Applied in this pull request',
    ...(applied.length ? applied.map(line) : ['- Nothing.']),
    ...(skipped.length ? ['', '### Not applied (a person needs to do these)', ...skipped.map(line)] : []),
    ...(needs.length ? ['', '### Other items for a person', ...needs.map((n) => `- **${n.changeId}**: ${n.text}`)] : []),
    '',
    '### Before you merge',
    '- Read the diff. The edits were made by an AI model and checked only for exact placement, balanced code and presence of the new text.',
    '- "Verified" means the text is present in a copy of the page when the audit ran. It does not show an effect on search results.',
    '- Preview the page and check any figures (pin codes, prices, distances) are correct.',
  ].join('\n');
}

/**
 * Turns one page of a hand-off pack into code edits in the user's repository. A dry run only reads the repository and reports the
 * edits; otherwise the edits go to a new branch and a pull request is opened. The base branch is never written to.
 */
export async function publishPage(i: PublishInput): Promise<PublishOutcome> {
  const doc = await getHandoff(i.handoffId);
  const pack = doc.report as HandoffPack;
  const page = pack.pages.find((p) => p.pageUrl === i.pageUrl);
  if (!page) throw new NotFoundError('That page in the hand-off');
  const changes = page.changes.filter((c) => !c.verdict.doNotPublish && c.decision !== 'skipped');
  if (!changes.length) throw new AppError(409, 'NOTHING_TO_PUBLISH', 'This page has no changes that can be published (they were marked worse, skipped, or none were applied).');

  const repoInfo = (await listRepos(i.installationId)).find((r) => r.fullName.toLowerCase() === i.repo.toLowerCase());
  if (!repoInfo) throw new AppError(403, 'REPO_NOT_GRANTED', 'RankPilot has not been given access to that repository. Add it on GitHub, then try again.');
  const base = i.base ?? repoInfo.defaultBranch;

  const { paths, truncated } = await listFiles(i.installationId, repoInfo.fullName, base);
  const inputs: ChangeInput[] = changes.map((c) => ({ changeId: c.changeId, type: c.type, before: c.before, after: c.after, target: c.target, placement: c.placement, instructions: c.instructions }));
  const edit = await editPage({ pageUrl: i.pageUrl, changes: inputs, paths, readFile: (p) => readFile(i.installationId, repoInfo.fullName, p, base) });

  const byId = new Map(changes.map((c) => [c.changeId, c]));
  const results = edit.results.map((r) => ({ ...r, type: byId.get(r.changeId)?.type }));
  const needs = (page.needsAPerson ?? []).map((n) => ({ changeId: n.changeId, text: n.text }));
  const out: PublishOutcome = { dryRun: i.dryRun, repo: repoInfo.fullName, base, pageUrl: i.pageUrl, filesRead: edit.filesRead, candidates: edit.candidates, results, hunks: edit.hunks, needsAPerson: needs, ai: edit.ai, pullRequest: null, note: '' };
  if (truncated) out.note = 'The repository is very large, so the file search was partial. ';

  if (!edit.files.length) {
    out.note += 'No file could be edited safely, so no pull request was made.';
    if (!edit.candidates.length) out.note += ` No page file in ${repoInfo.fullName} matches this URL. Check that the repository chosen is the one for ${new URL(i.pageUrl).hostname}.`;
    return out;
  }
  if (i.dryRun) { out.note += 'Dry run: nothing was written to GitHub. Review the edits, then open the pull request.'; return out; }

  const title = `SEO: update ${new URL(i.pageUrl).pathname}`;
  const body = pullRequestText(i.pageUrl, i.handoffId, results, byId as any, needs);
  const pr = await openPullRequest({ installationId: i.installationId, repo: repoInfo.fullName, base, branch: `rankpilot/${slugOf(i.pageUrl)}-${i.handoffId.slice(-6)}`, files: edit.files, title, body });
  await GithubPublishDoc.create({ userId: i.userId, handoffId: i.handoffId, pageUrl: i.pageUrl, repo: repoInfo.fullName, pullRequestUrl: pr.url, pullRequestNumber: pr.number, branch: pr.branch, results });
  out.pullRequest = pr;
  out.note += 'The pull request is open. Review and merge it on GitHub.';
  return out;
}
