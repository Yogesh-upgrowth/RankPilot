import { pathKey, type OverrideEntry } from '../../github/editor/overrides';
import { readPageFile, siteLayout } from '../../github/editor/pageChanges';
import { grantedRepo, repoView } from '../../github/services/publishService';
import { repoApi } from '../../github/services/prService';
import { siteOrigin } from '../../site-model/identity';
import { SeoChange } from '../models';
import { recordOpened, type OpenedRow } from './ledger';

type Change = OpenedRow['changes'][number];
/** What a page file says that the live site does not say yet. */
function changesIn(now: OverrideEntry, before: OverrideEntry): Change[] {
  const out: Change[] = [];
  const title = (e: OverrideEntry) => e.titleAbsolute ?? e.title ?? e.titleAppend ?? null;
  const description = (e: OverrideEntry) => e.description ?? e.descriptionAppend ?? null;
  if (title(now) && title(now) !== title(before)) out.push({ changeId: 'title', type: 'replace_title', before: title(before), after: title(now)! });
  if (description(now) && description(now) !== description(before)) out.push({ changeId: 'description', type: 'replace_meta_description', before: description(before), after: description(now)! });
  for (const c of now.content ?? []) if (!before.content?.some((x) => x.text === c.text)) out.push({ changeId: c.id, type: 'insert_section', before: null, after: c.text });
  for (const l of now.links ?? []) if (!before.links?.some((x) => x.href === l.href)) out.push({ changeId: `link:${l.href}`, type: 'insert_link', before: null, after: `[${l.text}](${l.href})` });
  return out;
}

/**
 * Takes open pull requests RankPilot made before it kept a ledger into the ledger: their pages are left alone while they
 * wait, followed from the merge on, and measured like any other. Reads GitHub; writes nothing there. Returns the pages.
 */
export async function adoptOpen(i: { installationId: number; repo: string; base?: string; siteUrl: string }): Promise<number> {
  const g = await grantedRepo(i.installationId, i.repo);
  const repo = g.fullName;
  const base = i.base ?? g.defaultBranch;
  const api = await repoApi(i.installationId, repo);
  type Pr = { number: number; html_url: string; created_at: string; user?: { type?: string }; head?: { ref?: string; sha?: string; repo?: { full_name?: string } | null } };
  const open: Pr[] = [];
  for (let page = 1; page <= 3; page++) {
    const list = await api<Pr[]>('GET', `/pulls?state=open&base=${encodeURIComponent(base)}&per_page=100&page=${page}`);
    open.push(...list);
    if (list.length < 100) break;
  }
  const mine = open.filter((p) => p.user?.type === 'Bot' && p.head?.ref?.startsWith('rankpilot/') && p.head.sha && p.head.repo?.full_name === repo);
  const known = new Set((await SeoChange.distinct('pr.number', { repo, 'pr.number': { $in: mine.map((p) => p.number) } })) as number[]);
  const fresh = mine.filter((p) => !known.has(p.number));
  if (!fresh.length) return 0;
  const origin = await siteOrigin(i.siteUrl);
  const live = await repoView(i.installationId, repo, base);
  let pages = 0;
  for (const p of fresh) {
    const files = (await api<{ filename: string; status: string }[]>('GET', `/pulls/${p.number}/files?per_page=100`)).filter((f) => f.status !== 'removed' && /\/rankpilot\/pages\/.+\.json$/.test(f.filename));
    if (!files.length) continue;
    const view = await repoView(i.installationId, repo, p.head!.sha!);
    const dir = siteLayout(view.paths).pagesDir;
    const rows: OpenedRow[] = [];
    for (const f of files.filter((x) => x.filename.startsWith(dir))) {
      const now = readPageFile(await view.read(f.filename));
      if (!now) continue;
      const before = live.paths.includes(f.filename) ? readPageFile(await live.read(f.filename)) : null;
      const changes = changesIn(now.entry, before?.entry ?? {});
      if (!changes.length) continue;
      const links = changes.every((c) => c.type === 'insert_link');
      rows.push({ siteUrl: i.siteUrl, installationId: i.installationId, repo, base, pageUrl: `${origin}${now.path}`, path: pathKey(now.path), source: { kind: links ? 'links' : 'handoff', id: null }, handoffId: null, changes, readBy: null, why: null, file: f.filename, unwired: false, titleSuffix: null });
    }
    await recordOpened(rows, { number: p.number, url: p.html_url, branch: p.head!.ref! }, undefined, new Date(p.created_at));
    pages += rows.length;
  }
  return pages;
}
