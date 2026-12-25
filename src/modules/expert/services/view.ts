import { SeoChange } from '../../results/models';
import { waitingFor } from '../../results/services/ledger';
import { getState } from '../../trends/scheduled';
import type { Health } from '../engine/health';
import type { Verdict, Who } from '../engine/judge';
import { ExpertPage, ExpertStudy, type LeanDoc } from '../models';
import type { BotAccess } from './market';
import { outageReport, type Outage } from './uptime';
import { shutPages, type CrawlPulse, type Refused } from '../engine/access';

/** Something only a person can do, in the order of what it unlocks. */
export interface Need {
  id: string;
  text: string;
  /** where it is done */
  where: string | null;
}
const n = (x: number): string => Math.round(x).toLocaleString('en-US');
const day = (d: string | Date): string => new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', timeZone: 'UTC' });

async function needs(siteUrl: string, s: LeanDoc): Promise<Need[]> {
  const d = s.data ?? {};
  const out: Need[] = [];
  const away = outageReport(s.outages ?? []);
  if (away) out.push({ id: 'away', where: 'Your host', text: away.text });
  const health = d.health as Health | null;
  if (health && ['collapsed', 'falling'].includes(health.state)) {
    const near = health.updates.map((u) => u.name).join(' and ');
    out.push({ id: 'health', where: 'Search Console', text: `Open Search Console and read three pages RankPilot has no access to: Manual actions, Security issues and Removals. One of them can hide a whole site, and only the owner can clear it.${near ? ` If all three are empty, the likely reason is Google's ${near}, which reached the results around ${day(health.since!)}: then better pages are the way back, not wording.` : ''}` });
  }
  const c = d.crawl as CrawlPulse | null;
  if (c?.state === 'fading') {
    const hours = Math.round(((s.outages ?? []) as Outage[]).reduce((t, o) => t + (new Date(o.to ?? Date.now()).getTime() - new Date(o.from).getTime()) / 3_600_000, 0));
    out.push({ id: 'crawl', where: 'Search Console', text: `Google comes by less and less. Of ${n(c.checked)} pages, it last visited ${n(c.recent)} in the past ${c.weeks === 2 ? 'two' : 'four'} weeks and ${n(c.before)} in the ${c.weeks === 2 ? 'two' : 'four'} weeks before; where all is well it is the other way round. ${hours ? `The site did not answer for ${n(hours)} hours lately, and Google visits a site less after that. ` : 'The usual reasons are a site that was away or slow, and pages that say little new. '}Keep the site up, and look at “Crawl stats” in the settings of Search Console: it shows which visits failed. RankPilot reports each page it changes through the sitemap.` });
  }
  const w = await waitingFor(siteUrl);
  if (w.pages) out.push({ id: 'merge', where: 'GitHub', text: `Answer pull request${w.pullRequests.length === 1 ? '' : 's'} ${w.pullRequests.slice(0, 12).map((x) => `#${x}`).join(', ')}${w.pullRequests.length > 12 ? ` and ${w.pullRequests.length - 12} more` : ''}: ${n(w.pages)} improved ${w.pages === 1 ? 'page waits' : 'pages wait'} since ${day(w.since!)}. Nothing is live before you merge.` });
  if (d.totals && !d.totals.connected) out.push({ id: 'gsc', where: 'Settings', text: 'Connect Search Console. Without it, RankPilot sees the pages but not what people search or how the pages do.' });
  const r = s.refused as Refused | null;
  if (r) {
    const shut = shutPages(r);
    const wait = shut ? await ExpertPage.countDocuments({ siteUrl, url: shut, who: 'rankpilot', focus: { $ne: null }, verdict: { $ne: 'unseen' } }) : 0;
    out.push({
      id: 'firewall',
      where: 'Your website’s firewall',
      text: `Let RankPilot in: ${r.check ? 'your host asks it to prove that it is no robot' : 'the website turns it away'} (error ${r.status})${!r.all ? ` on pages like ${new URL(r.example).pathname}` : ''}. Allow visitors whose user agent contains “RankPilotBot” (on Vercel: Firewall, a custom rule with the action Bypass, above the others). Until then it cannot read, check or improve ${wait ? `these pages, ${n(wait)} of them worth improving now` : 'the pages'}.${r.check ? ' Look in the same place whether AI search bots (OAI-SearchBot, PerplexityBot, Claude-SearchBot) are let through: the same rule can keep you out of their answers. Google’s own bot is usually let through by itself.' : ''}`,
    });
  }
  const blocked = ((d.ai?.bots ?? []) as BotAccess[]).filter((b) => !b.allowed);
  if (blocked.length) out.push({ id: 'bots', where: 'robots.txt', text: `robots.txt shuts out ${blocked.map((b) => `${b.bot} (${b.what})`).join(', ')}. Allow ${blocked.length === 1 ? 'it' : 'them'} if you want to appear there.` });
  const auto = (await getState()).schedule;
  if (!auto?.enabled || auto.siteUrl !== siteUrl) out.push({ id: 'auto', where: 'Trends', text: 'Choose the website’s repository and switch on the automatic schedule. RankPilot then works through the pages below by itself.' });
  if (d.competitors?.unavailable) out.push({ id: 'serp', where: 'Settings', text: 'Connect a source of Google results. Without it, RankPilot cannot see who ranks above you and what their pages have.' });
  if ((d.standing?.further ?? 0) >= 0.5) out.push({ id: 'links', where: 'Outside the website', text: `Win links from other websites. For ${Math.round(d.standing.further * 100)}% of the searches that can bring customers the site is on page 3 or further, and a good name elsewhere is the one thing RankPilot cannot make for you. Partners, suppliers, associations and the local press are the usual start; Research lists the sites that link to your competitors and not to you.` });
  const fixes = (d.fixes ?? []) as { pages: number }[];
  if (fixes.length) out.push({ id: 'fixes', where: 'Your developer', text: `${n(fixes.reduce((t, f) => t + f.pages, 0))} pages have a fault that has to be repaired in the website itself. They are listed under “Needs a developer”.` });
  return out;
}

/** What became of each change, newest first: from the pull request to the live page, Google's visit and the measured result. */
async function results(siteUrl: string) {
  const [rows, by] = await Promise.all([
    SeoChange.find({ siteUrl }, { pageUrl: 1, pr: 1, status: 1, openedAt: 1, mergedAt: 1, liveAt: 1, crawledAt: 1, 'changes.type': 1, checkpoints: 1, nextCheckAt: 1, note: 1 }).sort({ liveAt: -1, openedAt: -1 }).limit(60).lean() as Promise<LeanDoc[]>,
    SeoChange.aggregate<{ _id: string; n: number }>([{ $match: { siteUrl } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
  ]);
  return {
    counts: Object.fromEntries(by.map((x) => [x._id, x.n])),
    recent: rows.map((r) => ({
      url: r.pageUrl,
      pr: { number: r.pr.number, url: r.pr.url },
      status: r.status,
      changes: [...new Set((r.changes as { type: string }[]).map((c) => c.type))],
      openedAt: r.openedAt,
      mergedAt: r.mergedAt,
      liveAt: r.liveAt,
      readByGoogleAt: r.crawledAt,
      nextCheckAt: r.nextCheckAt,
      note: r.note,
      results: ((r.checkpoints ?? []) as { days: number; verdict: string; text: string }[]).map((c) => ({ days: c.days, verdict: c.verdict, text: c.text })),
    })),
  };
}

export async function expertView(siteUrl: string) {
  const s = (await ExpertStudy.findOne({ siteUrl }).lean()) as LeanDoc | null;
  if (!s) return { siteUrl, study: null };
  const { days: _days, spelling: _spelling, ...data } = s.data ?? {};
  const away = outageReport(s.outages ?? [])?.now;
  if (away) data.headline = `${away} ${data.headline ?? ''}`.trim();
  return { siteUrl, study: { stage: s.stage, note: s.note, error: s.error, startedAt: s.startedAt, finishedAt: s.finishedAt, reads: s.reads, ...data }, days: _days ?? [], needs: await needs(siteUrl, s), results: await results(siteUrl) };
}

export async function expertPages(q: { siteUrl: string; verdict?: Verdict; who?: Who; type?: string; search?: string; page: number; limit: number }) {
  const filter: Record<string, unknown> = { siteUrl: q.siteUrl, judgedAt: { $ne: null } };
  if (q.verdict) filter.verdict = q.verdict;
  if (q.who) filter.who = q.who;
  if (q.type) filter.type = q.type;
  if (q.search) filter.url = { $regex: q.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
  const [rows, total] = await Promise.all([
    ExpertPage.find(filter, { _id: 0, url: 1, name: 1, type: 1, verdict: 1, who: 1, why: 1, next: 1, gain: 1, order: 1, clicks: 1, impressions: 1, position: 1, 'focus.query': 1, since: 1, before: 1 }).sort({ order: 1 }).skip((q.page - 1) * q.limit).limit(q.limit).lean(),
    ExpertPage.countDocuments(filter),
  ]);
  return { rows, total, page: q.page, limit: q.limit };
}
