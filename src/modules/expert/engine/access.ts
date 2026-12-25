/** Pages the website does not show to RankPilot: a firewall, a host that asks for proof that the visitor is no robot, a login. */
export interface Refused {
  at: Date;
  status: number;
  /** the host asks for proof that the visitor is no robot (Vercel, Cloudflare), whatever the speed */
  check: boolean;
  example: string;
  /** the parts of the site that are shut, by the first step of the address; RankPilot goes on with the others */
  parts: string[];
  /** as good as nothing can be read */
  all: boolean;
}

/** "/homes" for /homes/sector-45/flat: firewall rules are nearly always made for such a part. */
export const partOf = (url: string): string => `/${new URL(url).pathname.split('/')[1] ?? ''}`;

/** The addresses that are shut, as a pattern to search by; null when the website shows everything. */
export function shutPages(r: Refused | null | undefined): RegExp | null {
  if (!r || (!r.all && !r.parts?.length)) return null;
  return r.all ? /^/ : new RegExp(`^https?://[^/]+(${r.parts.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|')})([/?]|$)`);
}

export interface CrawlPulse {
  /** pages whose last visit by Google is known */
  checked: number;
  /** length of the two periods that are compared */
  weeks: 2 | 4;
  /** pages last visited in the latest period, and in the one before */
  recent: number;
  before: number;
  state: 'fine' | 'fading' | 'unknown';
}
/**
 * Does Google still come by? It tells the last visit of each page. As long as it keeps coming, more pages were last visited
 * in the latest weeks than in the weeks before. The opposite means that the visits are drying up, and that can show before
 * the views fall.
 */
export function crawlPulse(rows: { last: string | null; askedAt: Date | string }[]): CrawlPulse {
  const ages = rows.filter((r) => r.last).map((r) => new Date(r.askedAt).getTime() - Date.parse(r.last!));
  const count = (weeks: 2 | 4) => {
    const period = weeks * 7 * 86_400_000;
    const recent = ages.filter((a) => a < period).length;
    const before = ages.filter((a) => a >= period && a < 2 * period).length;
    return { weeks, recent, before, fading: before >= 20 && recent < before / 2 };
  };
  const long = count(4);
  const { fading, ...pulse } = long.fading ? long : [count(2)].find((c) => c.fading) ?? long;
  return { checked: ages.length, ...pulse, state: ages.length < 30 ? 'unknown' : fading ? 'fading' : 'fine' };
}
