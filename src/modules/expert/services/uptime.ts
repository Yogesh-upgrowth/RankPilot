import { defineJob } from '../../../shared/jobs/queue';
import { logger } from '../../../shared/logger';
import { siteOrigin } from '../../site-model/identity';
import { ExpertStudy, type LeanDoc } from '../models';
import { marketDeps } from './market';

/**
 * Is the website there at all? Looked at every 15 minutes, because nothing else counts while it is not: Google takes
 * pages out when a site stays away for a day or two, and nobody else may tell the owner (a host that switches a site off
 * when its budget is used up, a failed deployment, an expired certificate).
 */
export interface Outage {
  from: Date;
  /** null while it lasts */
  to: Date | null;
  /** what the site answered; 0 for no answer */
  status: number;
}
export const uptimeDeps = { now: () => Date.now(), again: (ms: number) => new Promise<void>((ok) => setTimeout(ok, ms)) };

/** 402 is a host that wants to be paid first. Being turned away as a robot (401, 403, 429) is an answer: the site is there. */
const isDown = (status: number): boolean => status === 0 || status === 402 || status >= 500;
const look = async (url: string): Promise<number> => marketDeps.fetch(url).then((r) => r.status, () => 0);

export async function watchSite(siteUrl: string): Promise<{ down: boolean; status: number }> {
  const url = `${await siteOrigin(siteUrl)}/`;
  let status = await look(url);
  for (let i = 0; i < 2 && isDown(status); i++) {
    // one bad answer can be ours
    await uptimeDeps.again(4_000);
    status = await look(url);
  }
  const s = (await ExpertStudy.findOne({ siteUrl }, { outages: 1 }).lean()) as LeanDoc | null;
  const outages = [...((s?.outages ?? []) as Outage[])];
  const open = outages.length && !outages[outages.length - 1]!.to ? outages[outages.length - 1]! : null;
  const now = new Date(uptimeDeps.now());
  if (isDown(status) && !open) {
    outages.push({ from: now, to: null, status });
    logger.error({ siteUrl, status }, 'the website does not answer');
  } else if (!isDown(status) && open) outages[outages.length - 1] = { ...open, to: now };
  await ExpertStudy.updateOne({ siteUrl }, { $set: { outages: outages.slice(-60), watchedAt: now } });
  return { down: isDown(status), status };
}

const HOUR = 3_600_000;
const hours = (ms: number): string => (ms < HOUR ? `${Math.max(1, Math.round(ms / 60_000))} minutes` : `${(ms / HOUR).toFixed(ms < 10 * HOUR ? 1 : 0).replace(/\.0$/, '')} hours`);
const when = (d: Date): string => new Date(d).toLocaleString('en-GB', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
const answer = (status: number): string => (status ? `it answers with error ${status}` : 'it does not answer');
const CAUSE = 'Usual reasons: the host paused it because its budget is used up (on Vercel: Settings, Billing, Spend Management), a failed deployment, or an expired domain or certificate.';

/** What the last 30 days say, in words: the site is away now, or was. Null when it was always there. */
export function outageReport(list: Outage[], now = Date.now()): { now: string | null; text: string } | null {
  const recent = list.filter((o) => (o.to ? new Date(o.to).getTime() : now) > now - 30 * 24 * HOUR);
  if (!recent.length) return null;
  const open = recent.find((o) => !o.to);
  if (open) return { now: `Your website is away since ${when(open.from)} UTC: ${answer(open.status)}.`, text: `Bring the website back first: ${answer(open.status)} since ${when(open.from)} UTC. Google takes pages out of its results when a site stays away for a day or two, and no improvement helps until it is back. ${CAUSE}` };
  const lasted = (o: Outage) => new Date(o.to!).getTime() - new Date(o.from).getTime();
  const longest = [...recent].sort((a, b) => lasted(b) - lasted(a))[0]!;
  const all = recent.reduce((t, o) => t + lasted(o), 0);
  if (all < HOUR) return null;
  return { now: null, text: `Keep the website up: in the last 30 days it was away ${recent.length === 1 ? 'once' : `${recent.length} times`}, ${hours(all)} in all, the longest from ${when(longest.from)} to ${when(longest.to!)} UTC. Google shows less of a site it cannot rely on. ${CAUSE}` };
}

defineJob({ kind: 'expert.watch', reserveMs: 80_000, run: async (p) => watchSite((p as { siteUrl: string }).siteUrl) });
