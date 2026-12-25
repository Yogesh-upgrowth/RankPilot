import { GithubRepoSettings, type LeanDoc } from '../models';

/**
 * Preview builds. Many sites skip preview builds unless the commit message asks for one (HomzRealtor wants "[preview]"),
 * so RankPilot's pull requests never got a preview. A preview is a full build that costs money, and on a capped budget it
 * can even take the live site offline, so RankPilot only asks when a person switched it on, at most N times a day.
 */

export interface RepoSettings {
  repo: string;
  previewTag: string | null;
  previewsPerDay: number;
  previewsToday: number;
}

const today = () => new Date().toISOString().slice(0, 10);
const TAG = /\[(?:[a-z]+[ -])?previews?\]/i;

export async function repoSettings(repo: string): Promise<RepoSettings> {
  const d = (await GithubRepoSettings.findOne({ repo: repo.toLowerCase() }).lean()) as LeanDoc | null;
  return { repo, previewTag: d?.previewTag ?? null, previewsPerDay: d?.previewsPerDay ?? 0, previewsToday: ((d?.previews ?? []) as string[]).filter((x) => x === today()).length };
}

export async function saveRepoSettings(repo: string, s: { previewTag?: string | null; previewsPerDay?: number }): Promise<RepoSettings> {
  const set: Record<string, unknown> = {};
  if (s.previewTag !== undefined) set.previewTag = s.previewTag?.trim() || null;
  if (s.previewsPerDay !== undefined) set.previewsPerDay = Math.max(0, Math.min(5, Math.round(s.previewsPerDay)));
  await GithubRepoSettings.updateOne({ repo: repo.toLowerCase() }, { $set: set }, { upsert: true });
  return repoSettings(repo);
}

/**
 * The words the website's own build rule looks for before it builds a preview: read from vercel.json's "ignoreCommand"
 * and the script it runs. Null when the site builds every preview (or the rule says nothing recognisable).
 */
export async function findPreviewTag(paths: string[], read: (p: string) => Promise<string>): Promise<string | null> {
  if (!paths.includes('vercel.json')) return null;
  try {
    const rule = String((JSON.parse(await read('vercel.json')) as { ignoreCommand?: unknown }).ignoreCommand ?? '');
    if (!rule) return null;
    const direct = rule.match(TAG);
    if (direct) return direct[0].toLowerCase();
    const script = rule.split(/\s+/).map((w) => w.replace(/^\.\//, '')).find((w) => paths.includes(w));
    return script ? ((await read(script)).match(TAG)?.[0].toLowerCase() ?? null) : null;
  } catch {
    return null;
  }
}

/** The text to add to a commit so the site builds a preview, when one is wanted and today's allowance is not used up. */
export async function takePreview(repo: string, foundTag: string | null): Promise<string | null> {
  const s = await repoSettings(repo);
  const tag = s.previewTag ?? foundTag;
  if (!tag || s.previewsPerDay <= 0) return null;
  // counted before the commit is made, so two batches at once cannot both take the last one
  const r = await GithubRepoSettings.updateOne(
    { repo: repo.toLowerCase(), $expr: { $lt: [{ $size: { $filter: { input: { $ifNull: ['$previews', []] }, cond: { $eq: ['$$this', today()] } } } }, '$previewsPerDay'] } },
    { $push: { previews: { $each: [today()], $slice: -30 } } },
  );
  return r.modifiedCount ? tag : null;
}

/** What the pull request says about previews, in one sentence (null when the site builds them all by itself). */
export function previewSentence(s: RepoSettings, foundTag: string | null): string | null {
  const tag = s.previewTag ?? foundTag;
  if (!tag) return 'Open the preview of each page above and look at the title, the description and any new text.';
  return s.previewsPerDay > 0
    ? `This repository builds a preview only when a commit asks for one. RankPilot asks at most ${s.previewsPerDay === 1 ? 'once' : `${s.previewsPerDay} times`} a day, because each preview is a paid build.`
    : 'This repository builds a preview only when a commit message asks for one, so there is none here. Each preview is a paid build; switch them on for this repository in RankPilot if you want them.';
}
