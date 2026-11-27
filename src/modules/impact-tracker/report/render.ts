export function impactToMarkdown(doc: any): string {
  const L: string[] = ['# Impact tracking', '', `Property: ${doc.siteUrl}`, `Published: ${doc.publishedAt} | Window: ${doc.windowDays} days | Status: ${doc.status}`, `Baseline: ${doc.baselineStart} to ${doc.baselineEnd} | After: ${doc.afterStart} to ${doc.afterEnd}`, `Measure after: ${doc.measureAfter}`, ''];
  for (const p of doc.pages) {
    L.push(`## ${p.pageUrl}`, `Changes published: ${p.changes.map((c: any) => `${c.changeId} (${c.type})`).join(', ')}`, '');
    L.push(`- Baseline: ${p.baseline.clicks} clicks, ${p.baseline.impressions} impressions, CTR ${(p.baseline.ctr * 100).toFixed(2)}%, position ${p.baseline.position.toFixed(1)}`);
    if (p.after) {
      L.push(`- After: ${p.after.clicks} clicks, ${p.after.impressions} impressions, CTR ${(p.after.ctr * 100).toFixed(2)}%, position ${p.after.position.toFixed(1)}`);
      L.push(`- Change: clicks ${p.delta.clicks}, impressions ${p.delta.impressions}, CTR ${p.delta.ctrPercentagePoints} points, position ${p.delta.position}`);
      L.push(`- Verdict: **${p.verdict}**. ${p.explanation}`);
    } else L.push('- After: not measured yet');
    L.push('');
  }
  L.push('## Caveat', '', doc.caveat, '');
  return L.join('\n');
}
