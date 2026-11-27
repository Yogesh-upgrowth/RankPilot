import type { DraftReport, PageChange } from '../types';

const fence = (s: string) => `\`\`\`\n${s}\n\`\`\``;

function changeBlock(c: PageChange): string[] {
  return [
    `#### ${c.id} · ${c.type.replace(/_/g, ' ')} · ${c.status}`,
    `*From ${c.recommendationId} · ${c.origin === 'ai' ? 'AI draft, review before use' : 'rules-based'} · confidence ${c.confidence}*`,
    '',
    ...(c.target ? [`**Target.** ${c.target}`] : []),
    ...(c.placement ? [`**Where.** ${c.placement}`] : []),
    ...(c.before !== null ? ['**Before.**', fence(c.before)] : []),
    '**After.**',
    fence(c.after),
    `**Basis.** ${c.basis}`,
    ...(c.placeholders.length ? [`**A person must supply:** ${c.placeholders.join('; ')}`] : []),
    ...(c.unconfirmedFacts?.length ? [`**Confirm before accepting:** ${c.unconfirmedFacts.map((f) => f.detail).join(' ')}`] : []),
    '',
  ];
}

/** Markdown of a draft report: what changed and why, per page, then what could not be drafted and what the AI did. */
export function draftToMarkdown(r: DraftReport): string {
  const L: string[] = [];
  L.push(`# Page drafts: ${r.plan.url}`);
  L.push(`*Engine ${r.engineVersion} · built from improvement plan ${r.plan.id}. Proposals only: nothing on the website was changed.*`, '');
  L.push('## Overview');
  L.push(`- Approved recommendations: ${r.coverage.approved}`);
  L.push(`- Drafted: ${r.coverage.drafted} (${r.coverage.changes} changes, ${r.coverage.ai} written by AI)`);
  L.push(`- Not drafted: ${r.coverage.notDrafted}`, '');
  for (const p of r.pages) {
    L.push(`## ${p.pageUrl}`, '', '### Changes', '');
    for (const c of p.changes) L.push(...changeBlock(c));
    L.push('### Preview', '', p.preview, '');
  }
  if (r.notDrafted.length) {
    L.push('## Not drafted', '');
    for (const n of r.notDrafted) L.push(`- **${n.recommendationId}** ${n.title}: ${n.reason}`);
    L.push('');
  }
  L.push('## AI use', '');
  L.push(r.ai.requested ? `- Requested; ${r.ai.ran ? `ran with ${r.ai.provider}${r.ai.model ? ` (${r.ai.model})` : ''}` : 'did not run'}. Proposed ${r.ai.proposed}, accepted ${r.ai.accepted}.` : '- Not requested: every draft is rules-based.');
  if (r.ai.businessContextSupplied) L.push('- Business context supplied by the owner was given to the AI as the only outside source of facts (its content is not repeated here).');
  for (const x of r.ai.rejected) L.push(`- Rejected ${x.recommendationId}: ${x.reason}`);
  if (r.ai.note) L.push(`- ${r.ai.note}`);
  if (r.notes.length) L.push('', '## Notes', '', ...r.notes.map((n) => `- ${n}`));
  return L.join('\n');
}
