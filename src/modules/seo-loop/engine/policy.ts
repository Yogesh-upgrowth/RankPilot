import { isPagesFolder } from '../../github/editor/pageChanges';
import type { PreviewResult } from '../../github/services/previewService';
import type { CommitChecks, PrState } from '../../github/services/prService';

/**
 * The closed loop's decisions, as pure functions (no I/O), so every rule can be tested on its own.
 *
 * Auto-merge is deliberately narrow. A pull request is merged without a person only when ALL of these hold:
 *   - it changes nothing but RankPilot's page files (no code: a pull request that connects a route for the first time
 *     always waits for a person),
 *   - every change in it is a title or a meta description,
 *   - nobody pushed to it after RankPilot (its head is still RankPilot's own commit),
 *   - no change states a sensitive claim (a price, a listing count, a RERA number or status, a distance, a return, a
 *     possession date) unless a person approved those exact words,
 *   - a check whose name contains `requiredCheck` (Vercel's preview build by default) passed, no check failed and none
 *     is still running, and GitHub says it can be merged,
 *   - the preview deployment of that commit shows every changed page with the expected title and description.
 * Anything else is left for a person, with the reason.
 */

export const AUTO_MERGE_TYPES = new Set(['replace_title', 'replace_meta_description']);
/** How long to wait for the required check to appear before deciding the build cannot be verified. */
export const NO_CHECK_GRACE_MS = 15 * 60_000;

export interface MergeInput {
  pr: PrState;
  /** the commit RankPilot created for this pull request */
  expectedHeadSha: string;
  /** the folder of RankPilot's page files, or the single data file of an older cycle: all a mergeable pull request may change */
  dataPath: string | null;
  changeTypes: string[];
  checks: CommitChecks;
  requiredCheck: string;
  openedAt: number;
  now: number;
  /** applied changes that state a sensitive claim without a person's approval of those exact words */
  unapproved?: string[];
  /** open the preview and check the pages before merging (on by default) */
  requirePreview?: boolean;
  /** the preview check: undefined until it has run */
  preview?: PreviewResult;
}

export type MergeDecision =
  | { action: 'merged' }
  | { action: 'closed' }
  | { action: 'merge' }
  /** every other rule passed: open the preview deployment and check the changed pages, then decide again */
  | { action: 'verify_preview' }
  | { action: 'wait'; reason: string }
  | { action: 'blocked'; reason: string };

type CheckState = 'success' | 'pending' | 'failure';

/** Commit statuses and check runs as one list of (name, state). Neutral and skipped checks count as passing. */
export function normalizeChecks(c: CommitChecks): { name: string; state: CheckState }[] {
  const statuses = c.statuses.map((s) => ({ name: s.context, state: (s.state === 'success' ? 'success' : s.state === 'pending' ? 'pending' : 'failure') as CheckState }));
  const runs = c.checkRuns.map((r) => ({
    name: r.name,
    state: (r.status !== 'completed' ? 'pending' : ['success', 'neutral', 'skipped'].includes(r.conclusion ?? '') ? 'success' : 'failure') as CheckState,
  }));
  return [...statuses, ...runs];
}

/** Whether a pull request changes nothing but RankPilot's own data. */
export const onlyData = (files: string[], dataPath: string | null): boolean => Boolean(files.length && dataPath) && files.every((f) => (isPagesFolder(dataPath) ? f.startsWith(dataPath) && f.endsWith('.json') : f === dataPath));

export function decideMerge(i: MergeInput): MergeDecision {
  if (i.pr.merged) return { action: 'merged' };
  if (i.pr.state === 'closed') return { action: 'closed' };
  if (i.pr.headSha !== i.expectedHeadSha) return { action: 'blocked', reason: 'Someone added commits to this pull request after RankPilot, so a person must review and merge it.' };
  if (!onlyData(i.pr.files, i.dataPath)) {
    return { action: 'blocked', reason: 'It changes page code, not only the files that hold page changes, so a person must review and merge it. This is normal the first time a kind of page is changed: its route is connected to RankPilot then. Later ones only change page files and can merge by themselves.' };
  }
  const other = i.changeTypes.filter((t) => !AUTO_MERGE_TYPES.has(t));
  if (other.length) return { action: 'blocked', reason: `It contains changes other than titles and descriptions (${[...new Set(other)].join(', ').replace(/_/g, ' ')}), so a person must merge it.` };
  if (i.unapproved?.length) return { action: 'blocked', reason: `${i.unapproved.length} change${i.unapproved.length === 1 ? ' states' : 's state'} a price, a listing count, a RERA number, a distance, a return or a possession date without a person's approval (${i.unapproved.join(', ')}), so a person must merge it.` };
  if (i.checks.statusesForbidden && i.checks.checksForbidden) return { action: 'blocked', reason: 'RankPilot cannot read the build checks. Give the GitHub App read access to "Commit statuses" and "Checks" (GitHub, app settings, Permissions), then accept the new permissions on the installation.' };
  const all = normalizeChecks(i.checks);
  const failing = all.filter((x) => x.state === 'failure');
  if (failing.length) return { action: 'blocked', reason: `A check failed (${failing.map((f) => f.name).join(', ')}), so it was not merged. Fix the build or close the pull request.` };
  const want = i.requiredCheck.toLowerCase();
  const required = all.filter((x) => x.name.toLowerCase().includes(want));
  if (!required.length) {
    return i.now - i.openedAt > NO_CHECK_GRACE_MS
      ? { action: 'blocked', reason: `No "${i.requiredCheck}" check appeared on the pull request, so the build could not be verified and it was not merged.` }
      : { action: 'wait', reason: `Waiting for the "${i.requiredCheck}" check (the preview build) to start.` };
  }
  if (all.some((x) => x.state === 'pending')) return { action: 'wait', reason: 'Waiting for the preview build and the other checks to finish.' };
  if (i.pr.mergeable === false) return { action: 'blocked', reason: 'GitHub says the pull request cannot be merged (a conflict or a branch rule).' };
  if (i.pr.mergeable === null) return { action: 'wait', reason: 'GitHub is still working out whether the pull request can be merged.' };
  if (i.requirePreview !== false) {
    if (!i.preview) return { action: 'verify_preview' };
    if (i.preview.status === 'failed') return { action: 'blocked', reason: `The preview does not show the change as expected, so it was not merged. ${i.preview.note}` };
    if (i.preview.status === 'unavailable') return { action: 'blocked', reason: `The preview could not be checked, so it was not merged. ${i.preview.note}` };
  }
  return { action: 'merge' };
}

export const DAY_MS = 86_400_000;

/** The next scheduled cycle: `cadenceDays` after `from`. */
export const nextRunAfter = (from: Date | number, cadenceDays: number) => new Date(new Date(from).getTime() + cadenceDays * DAY_MS);

export interface PageVerdict {
  pageUrl: string;
  verdict: string | null;
  explanation: string | null;
}

export function summarizeVerdicts(v: PageVerdict[]): string {
  const count = (k: string) => v.filter((x) => x.verdict === k).length;
  const parts = [['improved', count('improved')], ['no clear change', count('no clear change')], ['worse', count('worse')], ['too little data', count('too little data')]].filter(([, n]) => n) as [string, number][];
  return parts.length ? `Measured ${v.length} page${v.length === 1 ? '' : 's'}: ${parts.map(([k, n]) => `${n} ${k}`).join(', ')}.` : 'No page could be measured.';
}
