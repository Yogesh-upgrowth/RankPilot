import { RULES } from '../../verification/better';
import { readPageFile, isPagesFolder } from '../../github/editor/pageChanges';
import { GscSnapshot } from '../../search-console/models';
import { changesInDocument, isDocument } from '../../github/editor/documents';
import { changesNow, type ChangeRow } from '../engine/entry';
import { SeoChange, type ChangeStatus, type LeanDoc } from '../models';

/**
 * Reading and writing the change ledger (see ../models). Everything that publishes records here, so "which pages have a
 * change waiting" and "what is being measured" have one answer whichever feature made the change.
 */

export const DAY = 86_400_000;
/** A page is left alone this long after a change went live, so its effect can be read and changes never pile up. */
export const REST_DAYS = 28;

export const hostKey = (url: string): string => {
  if (url.startsWith('sc-domain:')) return url.slice('sc-domain:'.length).toLowerCase();
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase();
  } catch {
    return url.toLowerCase();
  }
};

/** The Search Console property a page belongs to: the one RankPilot has data for, else the domain property. */
export async function propertyFor(pageUrl: string): Promise<string> {
  const host = hostKey(pageUrl);
  const known = ((await GscSnapshot.distinct('siteUrl')) as string[]).filter((s) => {
    const h = hostKey(s);
    return h === host || (s.startsWith('sc-domain:') && host.endsWith(`.${h}`));
  });
  return known.sort((a, b) => Number(b.startsWith('sc-domain:')) - Number(a.startsWith('sc-domain:')))[0] ?? `sc-domain:${host}`;
}

export interface OpenedRow {
  siteUrl: string;
  installationId: number;
  repo: string;
  base: string;
  pageUrl: string;
  path: string;
  /** `skip`: steps after the merge that the person switched off (sitemap, indexnow, inspect, track) */
  source: { kind: 'campaign' | 'loop' | 'handoff' | 'guide' | 'hub' | 'links'; id: string | null; skip?: string[] };
  handoffId: string | null;
  changes: { changeId: string; type: string; before: string | null; after: string }[];
  readBy: string | null;
  why: string | null;
  file: string | null;
  unwired: boolean;
  titleSuffix: string | null;
}

interface RowLike {
  _id?: unknown;
  path: string;
  handoffId: string | null;
  changes: unknown[];
}

const REPLACES = new Set(['replace_title', 'replace_meta_description', 'replace_h1']);

/**
 * The rows a pull request will hold once `rows` are in it: a newer title or description replaces the one that was
 * waiting for the same page, and new text is added next to it. Pure, so the pull request text and the ledger agree.
 */
export function mergeRows<T extends RowLike>(existing: T[], rows: T[]): T[] {
  const kept: T[] = [];
  for (const e of existing) {
    const over = rows.filter((r) => r.path === e.path);
    if (over.some((r) => r.handoffId === e.handoffId)) continue; // the same change pack again
    const replaced = new Set(over.flatMap((r) => (r.changes as { type: string }[]).map((c) => c.type)).filter((t) => REPLACES.has(t)));
    const changes = (e.changes as { type: string }[]).filter((c) => !replaced.has(c.type));
    if (changes.length) kept.push({ ...e, changes });
  }
  return [...kept, ...rows];
}

export interface Refreshed {
  /** what the pull request still holds, with the words its files have now */
  rows: LeanDoc[];
  /** pages a person took out of the pull request on GitHub */
  gone: LeanDoc[];
}

const folderOf = (file: string): string => file.slice(0, file.lastIndexOf('/') + 1);
export const isPageFile = (file: string | null | undefined): file is string => Boolean(file && file.endsWith('.json') && isPagesFolder(folderOf(file)) && /(^|\/)rankpilot\/pages\/$/.test(folderOf(file)));

/**
 * The rows of an open pull request as its files really are: on GitHub a person may have edited a page's words or left the
 * page out. Changes made in a route's own code have no file to compare, so they are kept as they were.
 */
export async function refreshRows(rows: LeanDoc[], view: { paths: string[]; read: (p: string) => Promise<string> }): Promise<Refreshed> {
  const paths = new Set(view.paths);
  const out: Refreshed = { rows: [], gone: [] };
  for (const r of rows) {
    if (r.file && ['guide', 'hub'].includes(r.source?.kind)) {
      // new pages are entries of one data file: the page is still in when its entry is
      const slug = String(r.path).split('/').pop()!;
      const data = paths.has(r.file) ? await view.read(r.file) : '';
      out[new RegExp(`"slug"\\s*:\\s*"${slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}"`).test(data) ? 'rows' : 'gone'].push(r);
      continue;
    }
    if (isDocument(r.file)) {
      const left = paths.has(r.file) ? changesInDocument(r.file, await view.read(r.file), r.changes as ChangeRow[], String(r.handoffId ?? '').slice(-6)) : [];
      if (left.length) out.rows.push({ ...r, changes: left });
      else out.gone.push(r);
      continue;
    }
    if (!isPageFile(r.file)) {
      out.rows.push(r);
      continue;
    }
    const entry = paths.has(r.file) ? readPageFile(await view.read(r.file))?.entry : null;
    const changes = entry ? changesNow(r as unknown as { handoffId: string | null; changes: ChangeRow[] }, entry, r.titleSuffix ?? null) : [];
    if (changes.length) out.rows.push({ ...r, changes });
    else out.gone.push(r);
  }
  return out;
}

/** Records what a pull request now holds. `rows` are the new ones; what they replace is dropped. */
export async function recordOpened(rows: OpenedRow[], pr: { number: number; url: string; branch: string }, existing: Refreshed = { rows: [], gone: [] }, now = new Date()): Promise<void> {
  if (!rows.length) return;
  for (const g of existing.gone) await SeoChange.updateOne({ _id: g._id, status: 'in_pr' }, { $set: { status: 'left_out', closedAt: now, note: 'A person took this page out of the pull request.' } });
  const after = new Map(mergeRows<RowLike>(existing.rows as unknown as RowLike[], rows).filter((r) => r._id).map((r) => [String(r._id), r]));
  // the new rows first: if the process stops here, a page has two rows for a moment rather than none
  await SeoChange.insertMany(rows.map((r) => ({ ...r, host: hostKey(r.pageUrl), pr, status: 'in_pr', rules: RULES, openedAt: now, nextCheckAt: null })));
  for (const e of existing.rows) {
    const k = after.get(String(e._id));
    if (k) await SeoChange.updateOne({ _id: e._id }, { $set: { changes: k.changes } });
    else await SeoChange.deleteOne({ _id: e._id, status: 'in_pr' });
  }
}

export async function rowsOfPr(repo: string, number: number, statuses?: ChangeStatus[]): Promise<LeanDoc[]> {
  return (await SeoChange.find({ repo, 'pr.number': number, ...(statuses ? { status: { $in: statuses } } : {}) }).sort({ openedAt: 1, _id: 1 }).lean()) as LeanDoc[];
}

export interface Resting {
  status: ChangeStatus;
  reason: string;
  pageUrl: string;
  /** the pull request it was in */
  number: number;
  handoffIds: Set<string>;
  /** since when, and until when the page is left alone (null: until the pull request is answered) */
  since: Date;
  until: Date | null;
}

const day = (d: unknown) => new Date(d as string).toISOString().slice(0, 10);

function restReason(r: LeanDoc): string {
  switch (r.status as ChangeStatus) {
    case 'in_pr':
      return `A change is already waiting in pull request #${r.pr.number}.`;
    case 'merged':
      return `Its last change was merged in pull request #${r.pr.number} and is being checked.`;
    case 'undone':
      return `Its last change was taken back on ${day(r.closedAt)}.`;
    case 'left_out':
    case 'closed':
      return `A person declined its last change (pull request #${r.pr.number}, ${day(r.closedAt)}).`;
    default:
      return `Its last change went live on ${day(r.liveAt ?? r.mergedAt)}, and its effect needs ${REST_DAYS} days to show.`;
  }
}

/**
 * Pages automatic runs leave alone, and why: a change is waiting in a pull request, went live less than 28 days ago, or a
 * person declined one less than 28 days ago. Keyed by path. A waiting change wins over an older one. A page that only got
 * links to other pages is not left alone: nothing of its own changed.
 */
export async function restingPages(siteOrPageUrl: string, now = Date.now()): Promise<Map<string, Resting>> {
  const since = new Date(now - REST_DAYS * DAY);
  const rows = (await SeoChange.find(
    { host: hostKey(siteOrPageUrl), 'source.kind': { $ne: 'links' }, $or: [{ status: { $in: ['in_pr', 'merged'] } }, { status: { $in: ['live', 'measured', 'not_live'] }, mergedAt: { $gte: since } }, { status: { $in: ['left_out', 'closed', 'undone'] }, closedAt: { $gte: since } }] },
    { path: 1, pageUrl: 1, pr: 1, status: 1, openedAt: 1, liveAt: 1, mergedAt: 1, closedAt: 1, handoffId: 1 },
  )
    .sort({ openedAt: 1 })
    .lean()) as LeanDoc[];
  const out = new Map<string, Resting>();
  for (const r of rows) {
    const had = out.get(r.path);
    const ids = had?.handoffIds ?? new Set<string>();
    if (r.handoffId) ids.add(String(r.handoffId));
    if (had && had.status === 'in_pr' && r.status !== 'in_pr') continue;
    const from = new Date(r.status === 'in_pr' ? r.openedAt : (r.closedAt ?? r.liveAt ?? r.mergedAt));
    out.set(r.path, { status: r.status, reason: restReason(r), pageUrl: r.pageUrl, number: r.pr.number, handoffIds: ids, since: from, until: r.status === 'in_pr' ? null : new Date(from.getTime() + REST_DAYS * DAY) });
  }
  return out;
}

/** The changes of a merged pull request were taken back on these pages (by another pull request, `by`). */
export async function markUndone(repo: string, number: number | null | undefined, paths: string[], by: number, at = new Date()): Promise<void> {
  if (!number || !paths.length) return;
  await SeoChange.updateMany({ repo, 'pr.number': number, path: { $in: paths } }, { $set: { status: 'undone', closedAt: at, nextCheckAt: null, note: `Taken back in pull request #${by}.` } });
}

export interface Waiting {
  pages: number;
  /** open pull requests that hold them */
  pullRequests: number[];
  /** when the oldest of them was proposed */
  since: Date | null;
}

/** What waits for a person on a site right now. */
export async function waitingFor(siteOrPageUrl: string): Promise<Waiting> {
  const rows = (await SeoChange.find({ host: hostKey(siteOrPageUrl), status: 'in_pr', 'source.kind': { $ne: 'links' } }, { path: 1, pr: 1, openedAt: 1 }).sort({ openedAt: 1 }).lean()) as LeanDoc[];
  return { pages: new Set(rows.map((r) => r.path)).size, pullRequests: [...new Set(rows.map((r) => r.pr.number as number))], since: rows[0]?.openedAt ?? null };
}
