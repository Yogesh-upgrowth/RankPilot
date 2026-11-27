import { MIN_IMPRESSIONS, type ImpactVerdict, type Metrics } from '../types';

export function computeDelta(b: Metrics, a: Metrics) {
  const r = (n: number, d: number) => Math.round(n * 10 ** d) / 10 ** d;
  return {
    clicks: a.clicks - b.clicks,
    impressions: a.impressions - b.impressions,
    ctrPercentagePoints: r((a.ctr - b.ctr) * 100, 2),
    position: r(a.position - b.position, 2), // negative = moved up (better)
  };
}

export function decideVerdict(b: Metrics, a: Metrics): { verdict: ImpactVerdict; explanation: string } {
  if (b.impressions < MIN_IMPRESSIONS || a.impressions < MIN_IMPRESSIONS) {
    return { verdict: 'too little data', explanation: `Fewer than ${MIN_IMPRESSIONS} impressions in one of the two windows, so a difference would be mostly noise.` };
  }
  const d = computeDelta(b, a);
  if (d.ctrPercentagePoints >= 0.5 && d.clicks >= 0) return { verdict: 'improved', explanation: `CTR rose by ${d.ctrPercentagePoints} percentage points and clicks did not fall.` };
  const clicksShare = b.clicks > 0 ? -d.clicks / b.clicks : 0;
  const impShare = b.impressions > 0 ? Math.max(0, -d.impressions / b.impressions) : 0;
  if (b.clicks > 0 && clicksShare > 0.2 && impShare < clicksShare) return { verdict: 'worse', explanation: `Clicks fell by ${Math.round(clicksShare * 100)}% while impressions fell by less (${Math.round(impShare * 100)}%).` };
  return { verdict: 'no clear change', explanation: 'The change in clicks and CTR is within normal movement.' };
}
