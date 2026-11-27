import { escHtml } from '../services/snippets';
import type { HandoffChange, HandoffPack } from '../types';

const label = (c: HandoffChange) => (c.verdict.doNotPublish ? 'DO NOT PUBLISH (worse in re-audit)' : c.verdict.status === 'verified' ? 'Verified' : 'Not verified');
const fence = (s: string) => '```html\n' + s.replace(/```/g, "'''") + '\n```';

export function handoffToMarkdown(p: HandoffPack): string {
  const o: string[] = ['# Change pack', '', `Re-audit: ${p.reaudit.id}${p.onlyVerified ? ' (verified changes only)' : ''}`, '', `Changes: ${p.summary.changes} (verified ${p.summary.verified}, not verified ${p.summary.unverified}, worse ${p.summary.worse}). Needs a person: ${p.summary.needsAPerson}.`, ''];
  for (const pg of p.pages) {
    o.push(`## ${pg.pageUrl}`, '');
    if (pg.scores.before && pg.scores.after) o.push(`SEO score ${pg.scores.before.seo ?? 'n/a'} -> ${pg.scores.after.seo ?? 'n/a'}; AIO ${pg.scores.before.aio ?? 'n/a'} -> ${pg.scores.after.aio ?? 'n/a'}`, '');
    for (const c of pg.changes) {
      o.push(`### ${c.changeId} - ${c.type} - ${label(c)}`, '', c.instructions, '', `Why: ${c.verdict.explanation}`, '');
      if (c.before) o.push(`Before: ${c.before}`, '');
      o.push(`After: ${c.after}`, '');
      if (c.placement) o.push(`Where: ${c.placement}`, '');
      if (c.html) o.push(fence(c.html), '');
      o.push(`Your decision: ${c.decision}${c.note ? ` (${c.note})` : ''}`, '');
    }
    if (pg.needsAPerson.length) { o.push('### Needs a person', ''); pg.needsAPerson.forEach((n) => o.push(`- [${n.decision === 'published' ? 'x' : ' '}] ${n.changeId} (${n.type}): ${n.text}`)); o.push(''); }
    if (pg.stillNeedsWork.length) { o.push('### Still needs work', ''); pg.stillNeedsWork.forEach((s) => o.push(`- ${s.text}`)); o.push(''); }
  }
  o.push('## Notes', '', ...p.notes.map((n) => `- ${n}`), '');
  return o.join('\n');
}

export function handoffToHtml(p: HandoffPack): string {
  const e = escHtml;
  const body: string[] = [`<h1>Change pack</h1>`, `<p>Re-audit ${e(p.reaudit.id)}${p.onlyVerified ? ' (verified changes only)' : ''}. ${p.summary.changes} changes: ${p.summary.verified} verified, ${p.summary.unverified} not verified, ${p.summary.worse} worse. Needs a person: ${p.summary.needsAPerson}.</p>`];
  for (const pg of p.pages) {
    body.push(`<h2>${e(pg.pageUrl)}</h2>`);
    if (pg.scores.before && pg.scores.after) body.push(`<p>SEO score ${e(String(pg.scores.before.seo ?? 'n/a'))} &rarr; ${e(String(pg.scores.after.seo ?? 'n/a'))}; AIO ${e(String(pg.scores.before.aio ?? 'n/a'))} &rarr; ${e(String(pg.scores.after.aio ?? 'n/a'))}</p>`);
    for (const c of pg.changes) {
      body.push(`<section class="chg ${c.verdict.status}"><h3>${e(c.changeId)} &middot; ${e(c.type)} <span class="tag">${e(label(c))}</span></h3><p>${e(c.instructions)}</p><p class="why">${e(c.verdict.explanation)}</p>`);
      if (c.before) body.push(`<p><b>Before:</b> ${e(c.before)}</p>`);
      body.push(`<p><b>After:</b> ${e(c.after)}</p>`);
      if (c.placement) body.push(`<p><b>Where:</b> ${e(c.placement)}</p>`);
      if (c.html) body.push(`<pre>${e(c.html)}</pre>`);
      body.push(`<p><b>Your decision:</b> ${e(c.decision)}${c.note ? ` (${e(c.note)})` : ''}</p></section>`);
    }
    if (pg.needsAPerson.length) body.push(`<h3>Needs a person</h3><ul>${pg.needsAPerson.map((n) => `<li>${n.decision === 'published' ? '&#9745;' : '&#9744;'} ${e(n.changeId)} (${e(n.type)}): ${e(n.text)}</li>`).join('')}</ul>`);
    if (pg.stillNeedsWork.length) body.push(`<h3>Still needs work</h3><ul>${pg.stillNeedsWork.map((s) => `<li>${e(s.text)}</li>`).join('')}</ul>`);
  }
  body.push(`<h2>Notes</h2><ul>${p.notes.map((n) => `<li>${e(n)}</li>`).join('')}</ul>`);
  const css = 'body{font:15px/1.5 system-ui,sans-serif;max-width:860px;margin:2rem auto;padding:0 1rem;color:#111}pre{background:#f4f4f5;padding:.6rem;overflow:auto;white-space:pre-wrap;word-break:break-word}.chg{border:1px solid #ccc;border-radius:6px;padding:.5rem 1rem;margin:1rem 0;page-break-inside:avoid}.worse{border-color:#b00020}.verified{border-color:#1b7f3b}.tag{font-size:12px;border:1px solid #888;border-radius:4px;padding:0 .4rem}.why{color:#444}@media print{body{margin:0}}';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Change pack</title><style>${css}</style></head><body>${body.join('\n')}</body></html>`;
}
