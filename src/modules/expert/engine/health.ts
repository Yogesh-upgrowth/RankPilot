/** Is the site itself in trouble? A page plan is worth little while something hits every page at once. */
export interface Day {
  date: string;
  clicks: number;
  impressions: number;
}
export interface RankingUpdate {
  name: string;
  /** when it reached the results; null while it is only announced */
  from: string | null;
  to: string | null;
  text: string;
}
export interface Health {
  state: 'ok' | 'falling' | 'collapsed' | 'unknown';
  /** first day of the fall */
  since: string | null;
  /** views on a usual day before, and now */
  before: number;
  now: number;
  /** Google's own ranking updates around that day */
  updates: RankingUpdate[];
  /** updates Google has announced and not released yet */
  announced: RankingUpdate[];
}

const median = (xs: number[]): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s[Math.floor((s.length - 1) / 2)]! + s[Math.ceil((s.length - 1) / 2)]!) / 2 : 0;
};
const DAY = 86_400_000;

/** Compares the last days with the four weeks before the fall. Expects complete days, oldest first. */
export function readHealth(days: Day[], updates: RankingUpdate[] = []): Health {
  const announced = updates.filter((u) => !u.from);
  const v = days.map((d) => d.impressions);
  const none: Health = { state: 'unknown', since: null, before: 0, now: 0, updates: [], announced };
  if (days.length < 21) return none;
  const now = median(v.slice(-5));
  const peak = median(v.slice(0, -5).slice(-28));
  // the longest run of low days that reaches today
  let start = days.length;
  while (start > 0 && v[start - 1]! < peak * 0.6) start--;
  const before = median(v.slice(Math.max(0, start - 28), start));
  if (before < 20) return { ...none, before, now };
  const left = now / before;
  if (left >= 0.65 || start > days.length - 3) return { ...none, state: 'ok', before, now };
  const since = days[start]!.date;
  const at = Date.parse(since);
  const near = updates.filter((u) => u.from && at >= Date.parse(u.from) - 2 * DAY && at <= (u.to ? Date.parse(u.to) : Date.now()) + 3 * DAY);
  return { state: left < 0.3 ? 'collapsed' : 'falling', since, before, now, updates: near, announced };
}

/** Reads Google's public list of ranking incidents (status.search.google.com/incidents.json). */
export function rankingUpdates(feed: unknown): RankingUpdate[] {
  if (!Array.isArray(feed)) return [];
  return feed
    .filter((x) => x?.service_name === 'Ranking' && typeof x.external_desc === 'string')
    .map((x) => {
      const texts = ((x.updates ?? []) as { when?: string; text?: string }[]).map((u) => String(u.text ?? ''));
      const released = texts.map((t) => /^Released the .*? on ([A-Z][a-z]+ \d{1,2}, \d{4})/.exec(t)?.[1]).find(Boolean);
      const only = texts.length > 0 && texts.every((t) => /^Preannounced/i.test(t));
      const from = only ? null : released ? new Date(`${released} UTC`).toISOString() : String(x.begin ?? '');
      return { name: String(x.external_desc), from: from || null, to: typeof x.end === 'string' ? x.end : null, text: (texts.find((t) => /^Preannounced/i.test(t)) ?? texts[texts.length - 1] ?? '').replace(/\s*<[^>]*>/g, '').slice(0, 600) };
    })
    .slice(0, 20);
}
