import { norm, pageText, type PageInput } from '../../seo-improvement-strategist/engine/util';
import type { Recommendation } from '../../seo-improvement-strategist/types';
import type { ChangeType, PageChange } from '../types';
import { isRewriteRec } from './rewriteRule';
import { findComparableTable, tableBasis } from './table';

/** A change before the service numbers it and sets its status. */
export type RawChange = Omit<PageChange, 'id' | 'status' | 'review'>;

export interface Outcome {
  changes: RawChange[];
  /** why nothing (or not everything) could be drafted without a language model or a person */
  notDrafted?: string;
  /** a language model could write this one */
  needsAi?: boolean;
  /** the fix is rewriting existing text: handled by the rewrite stage, not the section writer */
  rewrite?: boolean;
}

const METADATA: Record<string, ChangeType> = { '<title>': 'replace_title', '<meta name="description">': 'replace_meta_description', '<h1>': 'replace_h1' };
export const pageByUrl = (pages: PageInput[], url: string) => pages.find((p) => p.url === url);

/** The change types a recommendation may be drafted as (the AI stage may only choose among these). */
export function allowedTypes(r: Recommendation): ChangeType[] {
  if (isRewriteRec(r)) return [];
  const comp = r.affectedComponent ? METADATA[r.affectedComponent] : undefined;
  if (r.category === 'metadata_improvement' || comp) return comp ? [comp] : [];
  switch (r.category) {
    case 'heading_improvement':
      return ['rename_heading'];
    case 'table_addition':
      return ['add_table'];
    case 'content_addition':
    case 'content_update':
    case 'content_rewrite':
    case 'aio_improvement':
    case 'user_experience':
      return ['insert_section'];
    default:
      return [];
  }
}

const base = (r: Recommendation) => ({ recommendationId: r.id, pageUrl: r.pageUrl, origin: 'deterministic' as const, placeholders: [] as string[] });

function linkChanges(r: Recommendation, pages: PageInput[]): Outcome {
  const out: RawChange[] = [];
  const skipped: string[] = [];
  for (const l of r.guidance.links) {
    const src = pageByUrl(pages, l.sourceUrl);
    const ctx = l.insertionContext.trim();
    if (!src || !norm(pageText(src.report)).includes(norm(ctx))) { skipped.push(`${l.sourceUrl}: the sentence to link from was not found in the stored page`); continue; }
    const at = ctx.toLowerCase().indexOf(l.anchorText.toLowerCase());
    if (at < 0) { skipped.push(`${l.sourceUrl}: the anchor text is not in that sentence`); continue; }
    const shown = ctx.slice(at, at + l.anchorText.length);
    out.push({
      ...base(r),
      pageUrl: l.sourceUrl,
      type: 'insert_link',
      target: l.destinationUrl,
      before: ctx,
      after: `${ctx.slice(0, at)}[${shown}](${l.destinationUrl})${ctx.slice(at + l.anchorText.length)}`,
      placement: 'In the sentence shown, link the words already there. No new text is added.',
      basis: l.reason,
      confidence: 0.75,
    });
  }
  return out.length ? { changes: out, notDrafted: skipped.length ? skipped.join('; ') : undefined } : { changes: [], notDrafted: skipped.join('; ') || 'The plan lists no specific sentence to link from.' };
}

function visualChange(r: Recommendation): RawChange {
  const v = r.guidance.visual!;
  return {
    ...base(r),
    type: 'add_visual_spec',
    target: v.suggestedLocation,
    before: null,
    after: [`**Add a ${v.type}.** ${v.purpose}`, `- Where: ${v.suggestedLocation}`, `- What it shows: ${v.description}`, `- Caption: ${v.caption}`, `- Alt text: ${v.altText}`, `- Origin: ${v.origin}${v.requiredSource ? ` (${v.requiredSource})` : ''}`].join('\n'),
    placement: v.suggestedLocation,
    basis: 'Specification taken from the approved recommendation. The module does not create images.',
    placeholders: ['A person must create or supply the actual visual; the module only specifies it.'],
    confidence: 0.6,
  };
}

function developerTicket(r: Recommendation): RawChange {
  const urls = r.affectedUrls.length ? `\nAffected pages: ${r.affectedUrls.join(', ')}` : '';
  return {
    ...base(r),
    type: 'developer_task',
    target: r.affectedComponent,
    before: null,
    after: [`**${r.title}**`, `Problem: ${r.issue}`, `Fix: ${r.recommendedAction}`, `How to verify: ${r.verification.howToVerify}${urls}`].join('\n'),
    placement: null,
    basis: `Approved recommendation ${r.id}${r.evidence.sourceRuleIds.length ? ` (audit rules ${r.evidence.sourceRuleIds.join(', ')})` : ''}. This needs a change to the site's templates, server or markup, not to page text.`,
    confidence: 0.7,
  };
}

/** Rules-based drafting: only what the approved plan already specifies. Everything else is left to the AI stage or reported as not drafted. */
export function draftDeterministic(r: Recommendation, pages: PageInput[]): Outcome {
  if (r.requiresResearch) return { changes: [], notDrafted: 'It depends on current facts that need a verified source first. A draft now would risk stating something untrue.' };
  // search-aware answer line: one verbatim-fact sentence directly under the H1 (never goes to the AI stage)
  if (r.evidence.affectedSection === 'top of page' && r.guidance.proposedValue) {
    return { changes: [{ ...base(r), type: 'insert_section', target: '<h1>', before: null, after: r.guidance.proposedValue, placement: 'Directly after the main heading', basis: r.guidance.proposalBasis ?? "built from the page's own text", confidence: 0.6 }] };
  }
  const comp = r.affectedComponent ? METADATA[r.affectedComponent] : undefined;
  if (comp) {
    const g = r.guidance;
    if (g.proposedValue) {
      return { changes: [{ ...base(r), type: comp, target: r.affectedComponent, before: g.currentValue, after: g.proposedValue, placement: null, basis: g.proposalBasis ?? "drafted from the page's own text", confidence: Math.min(r.confidence, 0.7) }] };
    }
    return { changes: [], needsAi: true, notDrafted: 'The plan offers no draft for this and the page gives nothing to build one from without a language model.' };
  }
  if (r.category === 'internal_linking') return linkChanges(r, pages);
  if (isRewriteRec(r)) return { changes: [], needsAi: true, rewrite: true, notDrafted: 'Rewriting existing text needs a language model or a person (use "Use AI" to get a draft).' };
  if (r.category === 'table_addition') {
    // a real table only when the page itself lists comparable figures; otherwise the specification for a person
    const page = pageByUrl(pages, r.pageUrl);
    const t = page ? findComparableTable(page, r.evidence.affectedSection) : null;
    if (t) {
      return { changes: [{ ...base(r), type: 'add_table', target: t.heading ?? r.evidence.affectedSection, before: null, after: t.markdown, placement: t.heading ? `After the section "${t.heading}"` : 'Where the list of figures first appears', basis: tableBasis(t), placeholders: [], confidence: 0.65 }] };
    }
  }
  if (r.guidance.visual) return { changes: [visualChange(r)] };
  if (r.category === 'image_alt_text') return { changes: [], notDrafted: 'Alt text must describe what the image shows and this module cannot see images. Someone should write it while looking at the image.' };
  if (r.developerAction || r.category === 'technical_seo' || r.category === 'structured_data') return { changes: [developerTicket(r)] };
  if (r.scope === 'site') return { changes: [], notDrafted: 'A site-wide item needs a decision per page. Approve the page-level items, or decide what each affected page is for first.' };
  if (allowedTypes(r).length) return { changes: [], needsAi: true, notDrafted: 'Writing this needs a language model or a person (use "Use AI" to get a draft).' };
  return { changes: [], notDrafted: 'This kind of recommendation has no safe automatic draft; follow its recommended action by hand.' };
}
