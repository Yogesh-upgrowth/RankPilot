/**
 * The automatic schedule. Every few hours (4 by default) it takes the strongest keywords from the Keyword Planner
 * export you uploaded, runs the same loop as the manual "Run automatically" (research, campaign or new guide, checks,
 * pull request) and stops there. Pull requests are never merged by RankPilot.
 *
 *  - keywords come ONLY from uploaded exports (source "import:*"), highest monthly searches first, real estate in
 *    Gurgaon only, no price / RERA phrases, not looked at in the cooldown, and no two nearly identical ones;
 *  - it will not start while too many of its own pull requests are still open (default 5), while 100 changed pages wait
 *    for a person, or while a change has waited 14 days for an answer, so a person can keep up;
 *  - it is off until someone switches it on, and the settings live in the database (one record).
 *
 * The settings and the last result are in SystemState under "trends.auto".
 */
import { logger } from '../../shared/logger';
import { defineJob } from '../../shared/jobs/queue';
import { AppError } from '../../shared/errors';
import { getPullRequest } from '../github/services/prService';
import { MAX_PAGES_PER_PR } from '../github/services/rollingService';
import { waitingFor } from '../results/services/ledger';
import { Campaign } from '../campaigns/models';
import { KeywordVolume } from '../seo-research/models/keywordVolume';
import { SystemState } from '../system/models';
import { COOLDOWN_DAYS, MAX_PER_RUN, autoDeps, runAuto, type AutoResult } from './autorun';
import { TrendRun, type LeanDoc } from './models';
import { isTopicPhrase, similar, takeDistinct } from './phrases';
import { keyOf } from './service';

const KEY = 'trends.auto';
const HOUR = 3_600_000;

export interface AutoSchedule {
  enabled: boolean;
  siteUrl: string;
  /** topics per run, 1-4 */
  count: number;
  everyHours: number;
  /** a run is skipped while this many of its pull requests are still open */
  maxOpenPrs: number;
  installationId: number;
  repo: string;
  base?: string;
  /** the signed-in GitHub user whose installation opens the pull requests */
  userId: string;
}

export interface AutoState {
  schedule: AutoSchedule | null;
  /** pull requests opened by new-guide runs, to count the open ones */
  guidePrs: { number: number; at: string }[];
  last: { at: string; status: 'ran' | 'skipped' | 'failed'; note: string; keywords: string[]; result?: Pick<AutoResult, 'note' | 'pullRequestNote'> & { items: { keyword: string; mode: string; note: string }[] } } | null;
}

export const DEFAULT_SCHEDULE = { count: 3, everyHours: 4, maxOpenPrs: 5 };
/** Nothing new is proposed while the oldest change has waited this long for an answer. */
export const MAX_WAIT_DAYS = 14;

/**
 * Why nothing new should be proposed for a site right now, or null. More proposals do not help a person who has not read
 * the last ones: they make the pile harder to start on.
 */
export async function pileUp(siteUrl: string, now = Date.now()): Promise<string | null> {
  const w = await waitingFor(siteUrl);
  if (!w.pages) return null;
  const where = `pull request${w.pullRequests.length === 1 ? '' : 's'} ${w.pullRequests.map((n) => `#${n}`).join(', ')}`;
  if (w.pages >= MAX_PAGES_PER_PR) return `${w.pages} changed pages already wait in ${where}. Merge or close ${w.pullRequests.length === 1 ? 'it' : 'some'}, then it continues.`;
  const days = Math.floor((now - new Date(w.since!).getTime()) / 86_400_000);
  return days >= MAX_WAIT_DAYS ? `A change in ${where} has waited ${days} days for an answer. Merge or close it, then it continues.` : null;
}

export async function getState(): Promise<AutoState> {
  const d = (await SystemState.findOne({ key: KEY }).lean()) as { value?: Partial<AutoState> } | null;
  return { schedule: d?.value?.schedule ?? null, guidePrs: d?.value?.guidePrs ?? [], last: d?.value?.last ?? null };
}

async function setState(patch: Partial<AutoState>): Promise<void> {
  const cur = await getState();
  await SystemState.updateOne({ key: KEY }, { $set: { value: { ...cur, ...patch } } }, { upsert: true });
}

export async function saveSchedule(input: Partial<AutoSchedule> & Pick<AutoSchedule, 'siteUrl' | 'installationId' | 'repo' | 'userId'>): Promise<AutoSchedule> {
  const cur = (await getState()).schedule;
  const s: AutoSchedule = {
    enabled: input.enabled ?? cur?.enabled ?? false,
    siteUrl: input.siteUrl,
    count: Math.max(1, Math.min(4, Math.round(input.count ?? cur?.count ?? DEFAULT_SCHEDULE.count))),
    everyHours: Math.max(1, Math.min(24, Math.round(input.everyHours ?? cur?.everyHours ?? DEFAULT_SCHEDULE.everyHours))),
    maxOpenPrs: Math.max(1, Math.min(50, Math.round(input.maxOpenPrs ?? cur?.maxOpenPrs ?? DEFAULT_SCHEDULE.maxOpenPrs))),
    installationId: input.installationId,
    repo: input.repo,
    base: input.base ?? cur?.base,
    userId: input.userId,
  };
  await setState({ schedule: s });
  return s;
}

export async function setEnabled(enabled: boolean): Promise<AutoSchedule> {
  const cur = (await getState()).schedule;
  if (!cur) throw new AppError(409, 'NO_SCHEDULE', 'Save the site and the GitHub repository first.');
  const s = { ...cur, enabled };
  await setState({ schedule: s });
  return s;
}

/** Strongest uploaded Keyword Planner keywords that are topics to write about and were not looked at lately. */
export async function pickFromUploads(siteUrl: string, count: number): Promise<{ keyword: string; volume: number }[]> {
  const n = Math.max(1, Math.min(MAX_PER_RUN, count));
  const rows = (await KeywordVolume.find({ source: /^import:/, value: { $ne: null } }, { keyword: 1, value: 1 }).sort({ value: -1 }).limit(5000).lean()) as LeanDoc[];
  const best = new Map<string, number>();
  for (const r of rows) {
    const k = keyOf(String(r.keyword));
    if (!isTopicPhrase(k)) continue;
    best.set(k, Math.max(best.get(k) ?? 0, Number(r.value) || 0));
  }
  const since = new Date(autoDeps.now() - COOLDOWN_DAYS * 86_400_000);
  const recent = (await TrendRun.find({ siteUrl, createdAt: { $gte: since } }, { topicKey: 1 }).lean()) as LeanDoc[];
  const seen = new Set(recent.map((r) => r.topicKey as string));
  const pool = [...best.entries()].filter(([k]) => !seen.has(k) && ![...seen].some((s) => similar(s, k))).map(([keyword, volume]) => ({ keyword, volume })).sort((a, b) => b.volume - a.volume);
  return takeDistinct(pool, n);
}

/**
 * How many pull requests this schedule opened (or is about to open) are still waiting for a person. A pull request
 * whose state cannot be read counts as open, so an outage never lets the number run away.
 */
export async function openPrCount(s: AutoSchedule, state: AutoState, getPr: typeof getPullRequest): Promise<number> {
  const since = new Date(Date.now() - 45 * 86_400_000);
  const camps = (await Campaign.find({ 'autoPublish.repo': s.repo, createdAt: { $gte: since } }, { stage: 1, published: 1 }).lean()) as LeanDoc[];
  const numbers = new Set<number>(state.guidePrs.map((p) => p.number));
  let pending = 0;
  for (const c of camps) {
    const prs = (c.published?.pullRequests ?? []) as { number: number | null }[];
    for (const p of prs) if (p.number) numbers.add(p.number);
    // drafting or waiting for the review: its pull request is still to come
    if (c.stage === 'drafting' || c.stage === 'review') pending++;
  }
  let open = pending;
  for (const number of [...numbers].slice(-60)) {
    const st = await getPr(s.installationId, s.repo, number).catch(() => null);
    if (!st || st.state === 'open') open++;
  }
  return open;
}

export const scheduledDeps = { getPr: ((...a: Parameters<typeof getPullRequest>) => getPullRequest(...a)) as typeof getPullRequest };

export interface ScheduledOutcome {
  status: 'ran' | 'skipped' | 'failed';
  note: string;
  keywords: string[];
}

/** One scheduled run (also what "Run now" calls). Never throws; the outcome is saved as the last result. */
export async function runScheduled(opts: { force?: boolean; deadline?: number } = {}): Promise<ScheduledOutcome> {
  const state = await getState();
  const s = state.schedule;
  const save = async (o: ScheduledOutcome, result?: AutoResult, guidePrs?: AutoState['guidePrs']) => {
    await setState({
      guidePrs: guidePrs ?? state.guidePrs,
      last: { at: new Date().toISOString(), ...o, ...(result ? { result: { note: result.note, pullRequestNote: result.pullRequestNote, items: result.items.map((i) => ({ keyword: i.keyword, mode: i.mode, note: i.note })) } } : {}) },
    });
    return o;
  };
  if (!s || (!s.enabled && !opts.force)) return { status: 'skipped', note: 'The schedule is off.', keywords: [] };
  try {
    const open = await openPrCount(s, state, scheduledDeps.getPr);
    if (open >= s.maxOpenPrs) return save({ status: 'skipped', note: `${open} pull requests are still open or being made (limit ${s.maxOpenPrs}). Review or close some, then it continues.`, keywords: [] });
    const pile = await pileUp(s.siteUrl);
    if (pile) return save({ status: 'skipped', note: pile, keywords: [] });
    const picked = await pickFromUploads(s.siteUrl, s.count);
    if (!picked.length) return save({ status: 'skipped', note: `No uploaded Keyword Planner keyword is left to use (real estate in Gurgaon, not looked at in ${COOLDOWN_DAYS} days). Upload another export under Keywords.`, keywords: [] });
    const result = await runAuto({
      siteUrl: s.siteUrl,
      count: picked.length,
      keywords: picked.map((p) => p.keyword),
      publish: { installationId: s.installationId, repo: s.repo, base: s.base, userId: s.userId },
      deadline: opts.deadline,
    });
    const guidePrs = result.pullRequest?.pullRequest?.number ? [...state.guidePrs, { number: result.pullRequest.pullRequest.number, at: new Date().toISOString() }].slice(-60) : state.guidePrs;
    return save({ status: 'ran', note: result.note, keywords: picked.filter((p) => !result.left.includes(p.keyword)).map((p) => `${p.keyword} (${p.volume.toLocaleString('en-IN')}/month)`) }, result, guidePrs);
  } catch (e) {
    logger.warn({ err: (e as Error).message }, 'scheduled trend run failed');
    return save({ status: 'failed', note: (e as Error).message.slice(0, 300), keywords: [] });
  }
}

defineJob({ kind: 'trends.auto', reserveMs: 150_000, maxAttempts: 1, run: async (_p, ctx) => runScheduled({ deadline: ctx.deadline }) });

/** Called on every tick: adds this period's run when the schedule is on. Returns 1 when a job was added. */
export async function enqueueScheduledRun(enqueuePeriodic: typeof import('../../shared/jobs/queue').enqueuePeriodic, now = Date.now()): Promise<number> {
  const s = (await getState()).schedule;
  if (!s?.enabled) return 0;
  const r = await enqueuePeriodic('trends.auto', {}, { scope: s.siteUrl, everyMs: s.everyHours * HOUR, now });
  return r?.created ? 1 : 0;
}
