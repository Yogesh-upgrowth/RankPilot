/**
 * The automatic schedule. Every few hours (4 by default) it takes up what the study of the site puts first
 * (src/modules/expert): the pages with the most to gain, and the topics people look for that the site has no page about.
 * It drafts, checks and adds everything to one open pull request, and stops there: pull requests are never merged by
 * RankPilot.
 *
 *  - until the first study is done, keywords come from the uploaded Keyword Planner exports (source "import:*"), highest
 *    monthly searches first, without price / RERA phrases, not looked at in the cooldown, no two nearly identical ones;
 *  - it pauses only while 100 changed pages wait for a person: one pull request nobody can read helps nobody. Pages in
 *    any open pull request are left alone, whoever opened it and however long it waits;
 *  - it is off until someone switches it on, and the settings live in the database (one record).
 *
 * The settings and the last result are in SystemState under "trends.auto".
 */
import { logger } from '../../shared/logger';
import { defineJob, enqueue } from '../../shared/jobs/queue';
import { hasTime } from '../../shared/runtime/background';
import { AppError } from '../../shared/errors';
import { MAX_PAGES_PER_PR } from '../github/services/rollingService';
import { adoptOpen } from '../results/services/adopt';
import { waitingFor } from '../results/services/ledger';
import { ExpertStudy } from '../expert/models';
import { act } from '../expert/services/act';
import { KeywordVolume } from '../seo-research/models/keywordVolume';
import { SystemState } from '../system/models';
import { COOLDOWN_DAYS, MAX_PER_RUN, PUBLISH_MS, TOPIC_MS, autoDeps, runAuto, type AutoResult, topicsToWrite } from './autorun';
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
  installationId: number;
  repo: string;
  base?: string;
  /** the signed-in GitHub user whose installation opens the pull requests */
  userId: string;
}

export interface AutoState {
  schedule: AutoSchedule | null;
  last: { at: string; status: 'ran' | 'skipped' | 'failed'; note: string; keywords: string[]; result?: Pick<AutoResult, 'note' | 'pullRequestNote'> & { items: { keyword: string; mode: string; note: string }[] } } | null;
}

export const DEFAULT_SCHEDULE = { count: 3, everyHours: 4 };

/** Why nothing new is proposed for a site right now, or null: one pull request holds as many pages as a person can read at once. */
export async function pileUp(siteUrl: string): Promise<string | null> {
  const w = await waitingFor(siteUrl);
  if (w.pages < MAX_PAGES_PER_PR) return null;
  return `${w.pages} changed pages already wait in pull request${w.pullRequests.length === 1 ? '' : 's'} ${w.pullRequests.map((n) => `#${n}`).join(', ')}. Merge or close ${w.pullRequests.length === 1 ? 'it' : 'some'}, then it continues.`;
}

export async function getState(): Promise<AutoState> {
  const d = (await SystemState.findOne({ key: KEY }).lean()) as { value?: Partial<AutoState> } | null;
  return { schedule: d?.value?.schedule ?? null, last: d?.value?.last ?? null };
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

/** The topics the next run writes about: what the study found, or the uploaded keywords until there is a study. */
export async function plannedTopics(siteUrl: string, count: number) {
  const studied = await ExpertStudy.exists({ siteUrl, 'data.judgedAt': { $ne: null } });
  return studied ? topicsToWrite(siteUrl, count) : pickFromUploads(siteUrl, count);
}

export interface ScheduledOutcome {
  status: 'ran' | 'skipped' | 'failed';
  note: string;
  keywords: string[];
}

/**
 * One scheduled run (also what "Run now" calls). Never throws; the outcome is saved as the last result. `topicsOnly` is its
 * second half: new pages, when working on the existing ones took the time there was.
 */
export async function runScheduled(opts: { force?: boolean; deadline?: number; topicsOnly?: boolean } = {}): Promise<ScheduledOutcome> {
  const state = await getState();
  const s = state.schedule;
  const save = async (o: ScheduledOutcome, result?: AutoResult) => {
    await setState({
      last: { at: new Date().toISOString(), ...o, ...(result ? { result: { note: result.note, pullRequestNote: result.pullRequestNote, items: result.items.map((i) => ({ keyword: i.keyword, mode: i.mode, note: i.note })) } } : {}) },
    });
    return o;
  };
  if (!s || (!s.enabled && !opts.force)) return { status: 'skipped', note: 'The schedule is off.', keywords: [] };
  try {
    // pull requests made before the ledger existed: their pages are left alone from now on, and followed once merged
    await adoptOpen({ installationId: s.installationId, repo: s.repo, base: s.base, siteUrl: s.siteUrl }).catch((e) => logger.warn({ err: (e as Error).message }, 'open pull requests could not be read'));
    const pile = await pileUp(s.siteUrl);
    if (pile) return save({ status: 'skipped', note: pile, keywords: [] });
    const publish = { installationId: s.installationId, repo: s.repo, base: s.base, userId: s.userId };
    // once the site has been studied, the study decides: its pages in the order of what they can gain, then the topics it has no page for
    const expert = opts.topicsOnly ? null : await act(s.siteUrl, publish);
    const picked = expert || opts.topicsOnly ? await topicsToWrite(s.siteUrl, s.count) : await pickFromUploads(s.siteUrl, s.count);
    if (!picked.length && opts.topicsOnly) return { status: 'skipped', note: 'No topic is left without a page.', keywords: [] };
    if (!picked.length && expert) return save({ status: expert.pages ? 'ran' : 'skipped', note: expert.note, keywords: [] });
    if (!picked.length) return save({ status: 'skipped', note: `No uploaded Keyword Planner keyword is left to use (none that was not looked at in ${COOLDOWN_DAYS} days), and the site has not been studied yet.`, keywords: [] });
    if (expert && opts.deadline !== undefined && !hasTime(opts.deadline, TOPIC_MS + PUBLISH_MS)) {
      await enqueue('trends.topics', { force: Boolean(opts.force) }, { key: `trends.topics:${s.siteUrl}:${new Date(autoDeps.now()).toISOString().slice(0, 13)}` });
      return save({ status: 'ran', note: `${expert.note} ${picked.length === 1 ? 'One new page is' : `${picked.length} new pages are`} written next.`, keywords: [] });
    }
    const result = await runAuto({
      siteUrl: s.siteUrl,
      count: picked.length,
      keywords: picked.map((p) => p.keyword),
      publish,
      deadline: opts.deadline,
    });
    return save({ status: 'ran', note: [expert?.note, result.note].filter(Boolean).join(' '), keywords: picked.filter((p) => !result.left.includes(p.keyword)).map((p) => `${p.keyword} (${p.volume.toLocaleString('en-IN')}/month)`) }, result);
  } catch (e) {
    logger.warn({ err: (e as Error).message }, 'scheduled trend run failed');
    return save({ status: 'failed', note: (e as Error).message.slice(0, 300), keywords: [] });
  }
}

defineJob<{ force?: boolean }>({ kind: 'trends.topics', reserveMs: TOPIC_MS + PUBLISH_MS + 10_000, maxAttempts: 2, run: async (p, ctx) => runScheduled({ topicsOnly: true, force: p.force, deadline: ctx.deadline }) });
defineJob({ kind: 'trends.auto', reserveMs: 150_000, maxAttempts: 1, run: async (_p, ctx) => runScheduled({ deadline: ctx.deadline }) });

/** Called on every tick: adds this period's run when the schedule is on. Returns 1 when a job was added. */
export async function enqueueScheduledRun(enqueuePeriodic: typeof import('../../shared/jobs/queue').enqueuePeriodic, now = Date.now()): Promise<number> {
  const s = (await getState()).schedule;
  if (!s?.enabled) return 0;
  const r = await enqueuePeriodic('trends.auto', {}, { scope: s.siteUrl, everyMs: s.everyHours * HOUR, now });
  return r?.created ? 1 : 0;
}
