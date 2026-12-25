import type { HandoffChange, HandoffPage } from '../../handoff/types';
import { editPage, type ChangeInput, type PageEdit } from '../editor/editEngine';
import { locatePages, routeSegments } from '../editor/locate';
import { META_TYPES, isOverrideType, pathKey, syntaxProblem, titleTemplateSuffix, type OverrideEntry } from '../editor/overrides';
import { addPageChange, helperImportFor, isEmptyEntry, pageFilePath, readPageFile, serializePage, sharedFiles, siteLayout, usesCacheComponents, wrapRoute, type SiteLayout } from '../editor/pageChanges';
import type { FileEdit } from './repoService';

/** A repository at one commit. */
export interface RepoView {
  paths: string[];
  read: (path: string) => Promise<string>;
}

export interface PagePlan {
  pageUrl: string;
  matchedFile: string | null;
  results: (PageEdit['results'][number] & { type?: string })[];
  hunks: PageEdit['hunks'];
  needsAPerson: { changeId: string; text: string }[];
}

export interface PlannedEntry {
  file: string;
  before: OverrideEntry | null;
  after: OverrideEntry;
}

export interface ChangePlan {
  pages: PagePlan[];
  /** every file that ends up different from the repository */
  files: FileEdit[];
  layout: SiteLayout;
  titleSuffix: string | null;
  /** per page key, its entry in the page files before and after */
  entries: Map<string, PlannedEntry>;
  /** changes kept in a page file although no route file shows that page yet */
  unwired: Set<string>;
  /** at least one of the pages has a route file in this repository */
  anyMatch: boolean;
  ai: { provider: string | null; model: string | null; inputTokens: number; outputTokens: number } | null;
}

export const asInput = (c: HandoffChange): ChangeInput => ({ changeId: c.changeId, type: c.type, before: c.before, after: c.after, target: c.target, placement: c.placement, instructions: c.instructions });

/** Section ids carry the pack they came from, so a later pack's "CHG-001" never replaces an earlier one's text. */
export const scopeOf = (handoffId: string): string => handoffId.slice(-6);

/** The site's title template ("%s | Brand"), from its root layout. */
export async function siteTitleSuffix(view: RepoView, prefix: string): Promise<string | null> {
  const file = ['tsx', 'jsx', 'ts', 'js'].map((x) => `${prefix}app/layout.${x}`).find((p) => view.paths.includes(p));
  return file ? titleTemplateSuffix(await view.read(file).catch(() => '')) : null;
}

/**
 * Works out the edits for a set of changes against a repository at one commit; nothing is written. Titles, descriptions,
 * added text, tables and links go into the page's own file (deterministic code). Anything else goes to the AI editor, which
 * only makes exact literal edits. A change that can be applied neither way keeps the reason.
 */
export async function planChanges(i: { view: RepoView; usable: { page: HandoffPage; changes: HandoffChange[] }[]; handoffId: string }): Promise<ChangePlan> {
  const { view } = i;
  const layout = siteLayout(view.paths);
  const titleSuffix = await siteTitleSuffix(view, layout.prefix);
  const cacheComponents = await usesCacheComponents(view.paths, view.read);
  // pages are handled one after another; a file changed for one page is what the next page reads, so edits to a shared route stack
  const overlay = new Map<string, string>();
  const read = async (p: string) => overlay.get(p) ?? view.read(p);
  /** the repository looks right for this site when at least one of the pages has a route file in it */
  const repoLooksRight = i.usable.some(({ page }) => locatePages(view.paths, page.pageUrl).length > 0);
  const entries: ChangePlan['entries'] = new Map();
  const unwired = new Set<string>();
  const pages: PagePlan[] = [];
  const usage = { ran: false, provider: null as string | null, model: null as string | null, inputTokens: 0, outputTokens: 0 };
  let anyMatch = false;

  for (const { page, changes } of i.usable) {
    const done = new Map<string, PageEdit['results'][number]>();
    const whyNot = new Map<string, string>();
    const cand = locatePages(view.paths, page.pageUrl)[0];
    if (cand) anyMatch = true;

    const stored = changes.filter((c) => isOverrideType(c.type));
    if (stored.length && (cand || repoLooksRight)) {
      const key = pathKey(page.pageUrl);
      const file = pageFilePath(layout, page.pageUrl);
      let problem: string | null = null;
      let entry = entries.get(key);
      if (!entry) {
        const now = view.paths.includes(file) ? readPageFile(await view.read(file)) : null;
        if (view.paths.includes(file) && now?.path !== key) problem = `${file} exists but is not a page file RankPilot can read, so it was left alone.`;
        entry = { file, before: now ? now.entry : null, after: structuredClone(now?.entry ?? {}) };
      }
      let metaProblem = problem;
      let pageProblem = problem;
      if (cand && !problem) {
        const src = await read(cand.file);
        const w = wrapRoute(src, cand.file, routeSegments(cand.file) ?? [], helperImportFor(cand.file, src, layout, view.paths), { cacheComponents });
        const broken = w.content !== src ? await syntaxProblem(cand.file, w.content) : null;
        metaProblem = broken ?? w.metadataProblem;
        pageProblem = broken ?? w.pageProblem;
        if (!broken && w.content !== src && stored.some((c) => !(META_TYPES.has(c.type) ? metaProblem : pageProblem))) overlay.set(cand.file, w.content);
      }
      let applied = 0;
      for (const c of stored) {
        const err = (META_TYPES.has(c.type) ? metaProblem : pageProblem) ?? addPageChange(entry.after, asInput(c), { titleSuffix, scope: scopeOf(i.handoffId), siteHost: new URL(page.pageUrl).hostname, pagePath: key });
        if (err) {
          whyNot.set(c.changeId, err);
          continue;
        }
        applied++;
        done.set(c.changeId, { changeId: c.changeId, status: 'applied', file, ...(cand ? {} : { reason: `Saved in ${file}, but no route file for this page was found, so a developer has to connect it before it shows.` }) });
        if (!cand) unwired.add(c.changeId);
      }
      if (applied) entries.set(key, entry);
    }

    // everything a page file cannot hold goes to the AI editor, which only makes exact literal edits
    const remaining = changes.filter((c) => !done.has(c.changeId));
    let hunks: PageEdit['hunks'] = [];
    if (remaining.length) {
      const edit = await editPage({ pageUrl: page.pageUrl, changes: remaining.map(asInput), paths: view.paths, readFile: read });
      for (const f of edit.files) overlay.set(f.path, f.content);
      if (edit.candidates.length) anyMatch = true;
      hunks = edit.hunks;
      if (edit.ai) {
        usage.ran = true;
        usage.provider = edit.ai.provider;
        usage.model = edit.ai.model;
        usage.inputTokens += edit.ai.inputTokens;
        usage.outputTokens += edit.ai.outputTokens;
      }
      for (const r of edit.results) done.set(r.changeId, r);
    }
    const results = changes.map((c) => {
      const r = done.get(c.changeId) ?? { changeId: c.changeId, status: 'skipped' as const, reason: 'No result.' };
      const hint = whyNot.get(c.changeId);
      return { ...r, ...(r.status === 'skipped' && hint ? { reason: hint } : {}), type: c.type };
    });
    pages.push({ pageUrl: page.pageUrl, matchedFile: cand?.file ?? null, results, hunks, needsAPerson: (page.needsAPerson ?? []).map((n) => ({ changeId: n.changeId, text: n.text })) });
  }

  for (const [key, e] of entries) if (!isEmptyEntry(e.after)) overlay.set(e.file, serializePage(key, e.after));
  if (entries.size) for (const f of await sharedFiles(layout, view.paths, view.read)) overlay.set(f.path, f.content);
  const known = new Set(view.paths);
  const files: FileEdit[] = [];
  for (const [path, content] of overlay) if (!known.has(path) || (await view.read(path)) !== content) files.push({ path, content });
  files.sort((a, b) => a.path.localeCompare(b.path));
  return { pages, files, layout, titleSuffix, entries, unwired, anyMatch, ai: usage.ran ? { provider: usage.provider, model: usage.model, inputTokens: usage.inputTokens, outputTokens: usage.outputTokens } : null };
}
