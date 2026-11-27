import { markdownToHtml } from '../../draft-reauditor/engine/applyChanges';
import type { HandoffVerdict } from '../types';

export const escHtml = (s: string) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const safeHref = (h: string) => (/^(https?:\/\/|\/|#|mailto:)/i.test(h.trim()) ? h.trim() : null);

/** Ready HTML for one change, or null when there is nothing to paste. Everything is escaped. */
export function buildHtml(type: string, after: string): string | null {
  switch (type) {
    case 'replace_title': return `<title>${escHtml(after)}</title>`;
    case 'replace_meta_description': return `<meta name="description" content="${escHtml(after)}">`;
    case 'replace_h1': return `<h1>${escHtml(after)}</h1>`;
    case 'rename_heading': return `<h2>${escHtml(after)}</h2>`;
    case 'rewrite_text': return `<p>${escHtml(after)}</p>`;
    case 'insert_section':
    case 'add_table': return markdownToHtml(after) || null;
    case 'insert_link': {
      const m = /\[([^\]]+)\]\(([^)\s]+)\)/.exec(after);
      const href = m ? safeHref(m[2]!) : null;
      return m && href ? `<a href="${escHtml(href)}">${escHtml(m[1]!)}</a>` : null;
    }
    default: return null;
  }
}

const q = (s: string | null | undefined, n = 300) => `"${(s ?? '').slice(0, n)}"`;

/** What to do in the CMS, in plain words. */
export function buildInstructions(type: string, c: { before: string | null; after: string; target: string | null }): string {
  switch (type) {
    case 'replace_title': return `Replace the page title (the SEO title) with: ${q(c.after)}`;
    case 'replace_meta_description': return `Set the meta description (the search snippet field) to: ${q(c.after)}`;
    case 'replace_h1': return `Replace the main heading (H1) of the page with: ${q(c.after)}. A page should have one H1.`;
    case 'rename_heading': return `Find the heading ${q(c.before, 120)} and change its text to: ${q(c.after)}. Keep the heading level that is already there.`;
    case 'insert_section': return c.target === '<h1>' ? 'Add this line directly under the main heading (H1), using the HTML provided.' : c.target ? `Add the new section below the section headed ${q(c.target, 120)}, using the HTML provided.` : 'Add the new section near the end of the main content, using the HTML provided.';
    case 'add_table': return c.target ? `Add the table below the section headed ${q(c.target, 120)}, using the HTML provided.` : 'Add the table in the main content where it fits best, using the HTML provided.';
    case 'rewrite_text': return `Find this passage: ${q(c.before, 200)} and replace its text with the rewritten text provided. Keep any links or formatting around it.`;
    case 'insert_link': return `In the sentence ${q(c.before, 160)}, turn the matching words into a link, using the HTML provided.`;
    case 'add_visual_spec': return 'A person needs to create this image, chart or diagram from the specification and add it to the page.';
    case 'developer_task': return 'A developer needs to do this on the site itself.';
    default: return 'Apply this change to the page by hand.';
  }
}

/** Maps a re-audit outcome to the handoff verdict. Only improved/partly_improved count as verified. */
export function mapVerdict(v: { outcome?: string; explanation?: string } | undefined | null): HandoffVerdict {
  const outcome = v?.outcome ?? 'not_measurable';
  const expl = v?.explanation ?? '';
  if (outcome === 'improved' || outcome === 'partly_improved') {
    return { outcome, status: 'verified', explanation: expl || 'The audit rules this change targets improved.', doNotPublish: false };
  }
  // No audit rule measures these, but a direct check on the changed copy found the change in the page as intended (text present, placed, target term in it).
  if (outcome === 'confirmed_in_copy') {
    return { outcome, status: 'verified', explanation: expl || 'The change was checked directly on the changed copy of the page and is there as intended. No audit rule measures its effect on search results.', doNotPublish: false };
  }
  if (outcome === 'worse') {
    return { outcome, status: 'worse', explanation: expl || 'The re-audit found this recommendation made the page worse.', doNotPublish: true };
  }
  const base = outcome === 'no_change' ? 'The re-audit found no measurable change from this recommendation.' : outcome === 'not_applied' ? 'The change could not be applied to the page in the re-audit.' : outcome === 'check_failed' ? 'The direct check of this change on the changed copy of the page failed.' : 'The re-audit could not measure the effect of this recommendation with its rule checks.';
  return { outcome, status: 'unverified', explanation: expl ? `${base} ${expl}` : base, doNotPublish: false };
}
