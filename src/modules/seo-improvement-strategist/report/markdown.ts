import { COMPETITOR_SOURCE_LABEL, type ImprovementPlanReport, type PagePlan, type Recommendation, type RecCategory } from '../types';

const bullet = (xs: string[]) => xs.map((x) => `- ${x}`).join('\n');
const CONTENT: RecCategory[] = ['content_addition', 'content_update', 'content_rewrite', 'content_removal', 'heading_improvement'];
const VISUAL: RecCategory[] = ['image_addition', 'image_replacement', 'image_alt_text', 'diagram_addition', 'table_addition'];

function recBlock(r: Recommendation): string {
  const g = r.guidance;
  const lines = [
    `#### ${r.id} · ${r.title}`,
    `*${r.category.replace(/_/g, ' ')} · priority **${r.priority}** · impact ${r.impact} · effort ${r.effort} · confidence ${r.confidence} (engine's own estimate)${r.scope === 'site' ? ` · site-wide, ${r.affectedUrls.length} pages` : ''}${r.origin === 'ai' ? ' · model suggestion, review before use' : ''}*`,
    '',
    `**Issue.** ${r.issue}`,
    `**Evidence.** ${r.evidence.observed}${r.evidence.sourceRuleIds.length ? ` (rules: ${r.evidence.sourceRuleIds.join(', ')})` : ''}${r.evidence.quotes.length ? `  Quoted: ${r.evidence.quotes.map((q) => `"${q}"`).join(' · ')}` : ''}`,
    ...(r.evidence.competitors ? [competitorLine(r.evidence.competitors)] : []),
    `**Why it matters.** ${r.whyItMatters}`,
    `**Recommended action.** ${r.recommendedAction}`,
    `**Why this priority.** ${r.priorityReason}`,
  ];
  if (g.currentValue || g.proposedValue) lines.push(`**Current:** ${g.currentValue ?? '(none)'}  \n**Proposed${g.proposalBasis ? ` (draft, ${g.proposalBasis})` : ''}:** ${g.proposedValue ?? '(no draft: the page gives nothing reliable to build one from)'}`);
  if (g.suggestedHeading) lines.push(`**Suggested heading:** ${g.suggestedHeading}`);
  if (g.suggestedPosition) lines.push(`**Position:** ${g.suggestedPosition}`);
  if (g.requiredPoints.length) lines.push(`**Must cover:**\n${bullet(g.requiredPoints)}`);
  if (g.visual) lines.push(`**Visual:** ${g.visual.type}, ${g.visual.suggestedLocation}. ${g.visual.purpose} ${g.visual.description}  \nCaption: "${g.visual.caption}" · Alt text: "${g.visual.altText}" · Origin: ${g.visual.origin}${g.visual.requiredSource ? ` · ${g.visual.requiredSource}` : ''}`);
  if (g.links.length) lines.push(`**Links:**\n${bullet(g.links.map((l) => `${l.sourceUrl} → ${l.destinationUrl}, anchor "${l.anchorText}". ${l.reason}`))}`);
  if (g.outdated) lines.push(`**Needs verification (${g.outdated.freshnessClass.replace(/_/g, ' ')}):** "${g.outdated.existingStatement}"  \nWhy: ${g.outdated.whyVerify} Source needed: ${g.outdated.sourceNeeded} Update direction: ${g.outdated.updateDirection}`);
  if (r.requiresResearch) lines.push(`**Research:** ${r.research.length ? r.research.map((x) => `${x.title} (${x.url}, accessed ${x.accessedAt.slice(0, 10)})`).join('; ') : `required, not done. ${r.researchNeeded ?? ''}`}`);
  lines.push(`**${r.developerAction ? 'Developer action required' : 'Editorial change'}.**${r.affectedComponent ? ` Component: ${r.affectedComponent}.` : ''}`);
  lines.push(`**How to verify.** ${r.verification.howToVerify}`);
  return lines.join('\n');
}

function competitorLine(c: NonNullable<Recommendation['evidence']['competitors']>): string {
  const who = c.items.map((i) => `${i.position !== null ? `#${i.position} ` : ''}${i.domain}${i.source === 'user' && i.position === null ? ' (added by you)' : ''}: ${i.observed}`);
  const head = `${c.coverage.count} of ${c.coverage.of} competitor pages read${c.coverage.includesTop1 ? ', including the top result,' : ''} for "${c.keyword ?? 'this search'}" (${c.market.location ?? c.market.country}, ${c.market.language}${c.source !== 'user_urls' ? `, Google results via ${COMPETITOR_SOURCE_LABEL[c.source]}` : ''}${c.retrievedAt ? `, checked ${c.retrievedAt.slice(0, 10)}` : ''})`;
  return `**Based on competitors.** ${head}:
${bullet(who)}`;
}

function competitionBlock(pg: PagePlan): string {
  const c = pg.competition;
  if (!c) return '';
  const pos = c.ownPosition !== null ? `This page ranks #${c.ownPosition}.` : (c.ownNote ?? (c.source === 'user_urls' ? 'Google results were not checked (automatic discovery was off).' : 'Not in the results checked.'));
  const notRead = c.pagesNotRead.length ? ` Not read: ${c.pagesNotRead.map((x) => `${x.domain} (${x.status.replace(/_/g, ' ')})`).join(', ')}.` : '';
  return `**Who ranks for "${c.keyword ?? 'n/a'}"${c.keywordSource ? ` (keyword from ${c.keywordSource.replace(/_/g, ' ')})` : ''}.** ${pos} ${c.pagesRead} of ${c.pagesCompared} competitor pages were read and compared; ${c.findings} difference${c.findings === 1 ? '' : 's'} found.${notRead}`;
}

/** The plan as Markdown, in the order of the report contract (A overview … K verification). */
export function planToMarkdown(p: ImprovementPlanReport): string {
  const recs = p.recommendations;
  const by = (cats: RecCategory[]) => recs.filter((r) => cats.includes(r.category));
  const section = (title: string, rs: Recommendation[], empty: string) => `## ${title}\n\n${rs.length ? rs.map(recBlock).join('\n\n') : `_${empty}_`}`;
  const metaRecs = by(['metadata_improvement']);
  const out: string[] = [
    `# SEO improvement plan: ${p.domain}`,
    `*Engine ${p.engineVersion} · built from audit ${p.source.auditId ?? p.source.siteAuditId} · knowledge base ${p.source.knowledgeBaseVersion ?? 'n/a'}. Proposals only: nothing on the website was changed.*`,
    '',
    '## A. Overview',
    `${p.overview.headline}`,
    bullet([`Pages: ${p.overview.pages}`, `Average SEO score ${p.overview.averageSeoScore ?? 'n/a'} · AIO ${p.overview.averageAioScore ?? 'n/a'}`, `Priorities: ${Object.entries(p.overview.byPriority).map(([k, v]) => `${v} ${k}`).join(', ')}`]),
    '',
    '## B. Page diagnosis',
    ...p.pages.map((pg) => [`### ${pg.overview.pageTitle ?? pg.url}`, `${pg.url} · SEO ${pg.overview.seoScore ?? 'n/a'} · AIO ${pg.overview.aioScore ?? 'n/a'} · ${pg.overview.issuesDiagnosed} issues, ${pg.overview.recommendations} recommendations`, pg.diagnosis.summary, pg.diagnosis.strengths.length ? `**Strengths**\n${bullet(pg.diagnosis.strengths)}` : '', pg.diagnosis.weaknesses.length ? `**Weaknesses**\n${bullet(pg.diagnosis.weaknesses)}` : '', competitionBlock(pg), `**Likely intent (an inference, not a fact):** ${pg.diagnosis.inferredIntent.intent.replace(/_/g, ' ')}. ${pg.diagnosis.inferredIntent.basis}`, `**Not assessed**\n${bullet(pg.diagnosis.notAssessed)}`].filter(Boolean).join('\n\n')),
    '',
    section('C. Content improvement plan', by(CONTENT), 'No content change is supported by the evidence.'),
    '',
    section('D. Visual improvement plan', by(VISUAL), 'No visual is recommended: nothing on the page shows a need for one.'),
    '',
    section('E. Metadata improvement plan', metaRecs, 'The current titles and descriptions need no change.'),
    '',
    section('F. Internal linking plan', by(['internal_linking']), 'No internal-link suggestion could be made from the audited pages.'),
    '',
    section('G. Technical improvement plan (developer work)', by(['technical_seo', 'structured_data']), 'No technical change was identified.'),
    '',
    section('H. AIO improvement plan', by(['aio_improvement', 'external_reference', 'user_experience', 'freshness_update']), 'No AI-search improvement beyond the items above.'),
    '',
    '## I. Prioritized recommendations',
    recs.length ? recs.map((r) => `${r.id} [${r.priority}] ${r.title}`).join('\n') : '_None._',
    '',
    '## J. Implementation roadmap',
    ...p.roadmap.map((g) => `**${g.label}:** ${g.recommendationIds.join(', ') || '—'}`),
    '',
    '## K. Verification',
    ...recs.map((r) => `- ${r.id}: ${r.verification.howToVerify}`),
    '',
    '## Notes',
    bullet(p.notes),
    `\nAI stage: ${p.ai.requested ? (p.ai.ran ? `${p.ai.provider}/${p.ai.model}${p.ai.synthetic ? ' (synthetic, not used)' : ''}, ${p.ai.accepted} accepted, ${p.ai.rejected.length} rejected` : 'requested but did not run') : 'not requested'}. Research: ${p.research.note}`,
  ];
  return out.join('\n');
}
