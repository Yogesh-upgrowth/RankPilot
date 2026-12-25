import { pathKey, type OverrideEntry } from '../../github/editor/overrides';

export interface ChangeRow {
  changeId: string;
  type: string;
  before: string | null;
  after: string;
  /** what people type to find the page: the evidence for this wording */
  searches?: string[];
  /** a person changed these words in the pull request */
  edited?: boolean;
}

export interface PageExpect {
  title?: string;
  titleIncludes?: string;
  description?: string;
  descriptionIncludes?: string;
  /** pieces of added text that must be on the page */
  text?: string[];
}

const linkPath = (after: string): string | null => {
  const m = /\[[^\]]+\]\(([^)\s]+)\)/.exec(after);
  return m ? pathKey(m[1]!) : null;
};

/**
 * What a row's changes are now, read from the page's file: on GitHub a person may have edited the words or taken a part out.
 * Changes that are not in the file any more are left out; changes made in the page's own code are kept as they were.
 */
export function changesNow(row: { handoffId: string | null; changes: ChangeRow[] }, e: OverrideEntry, titleSuffix: string | null): ChangeRow[] {
  const title = e.titleAbsolute ?? (e.title ? `${e.title}${titleSuffix ?? ''}` : null);
  const grown = (c: ChangeRow, extra: string) => (c.after.includes(extra) ? c.after : `${c.before ?? '…'} ${extra}`);
  const scope = row.handoffId ? `${row.handoffId.slice(-6)}-` : '';
  const now = (c: ChangeRow): string | null => {
    switch (c.type) {
      case 'replace_title':
        return title ?? (e.titleAppend ? grown(c, e.titleAppend) : null);
      case 'replace_meta_description':
        return e.description ?? (e.descriptionAppend ? grown(c, e.descriptionAppend) : null);
      case 'insert_section':
      case 'add_table':
        return e.content?.find((x) => x.id === `${scope}${c.changeId}`)?.text ?? null;
      case 'insert_link':
        return e.links?.some((l) => pathKey(l.href) === linkPath(c.after)) ? c.after : null;
      default:
        return c.after;
    }
  };
  return row.changes.flatMap((c) => {
    const after = now(c);
    return after ? [{ ...c, after }] : [];
  });
}

/** The same rows after a look at the files: words that are no longer the ones RankPilot wrote are a person's. */
export const markEdited = (was: ChangeRow[], is: ChangeRow[]): ChangeRow[] =>
  is.map((c) => {
    const old = was.find((x) => x.changeId === c.changeId && x.type === c.type);
    return old && (old.edited || old.after.trim() !== c.after.trim()) ? { ...c, edited: true } : c;
  });

/** Takes one change out of a page's file; what else is in it stays. */
export function dropChange(e: OverrideEntry, handoffId: string | null, c: ChangeRow): void {
  if (c.type === 'replace_title') for (const k of ['title', 'titleAbsolute', 'titleAppend'] as const) delete e[k];
  else if (c.type === 'replace_meta_description') for (const k of ['description', 'descriptionAppend'] as const) delete e[k];
  else if (c.type === 'insert_link') e.links = e.links?.filter((l) => pathKey(l.href) !== linkPath(c.after));
  else e.content = e.content?.filter((x) => x.id !== `${handoffId ? `${handoffId.slice(-6)}-` : ''}${c.changeId}`);
  if (!e.links?.length) delete e.links;
  if (!e.content?.length) delete e.content;
}

/** Plain words of a line of added text, as a visitor reads them. */
export const plainText = (s: string): string =>
  s
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/[*_`#|]+/g, ' ')
    .replace(/^\s*[-•]\s+/, '')
    .replace(/\s+/g, ' ')
    .trim();

/** What the live page must show for these changes to be there: the new title and description, and the first line of added text. */
export function expectFrom(e: OverrideEntry | null, changes: ChangeRow[], titleSuffix: string | null): PageExpect {
  const x: PageExpect = {};
  const has = (t: string) => changes.some((c) => c.type === t);
  const change = (t: string) => changes.find((c) => c.type === t);
  if (has('replace_title')) {
    if (e?.titleAbsolute) x.title = e.titleAbsolute;
    else if (e?.title) x.title = `${e.title}${titleSuffix ?? ''}`;
    else if (e?.titleAppend) x.titleIncludes = e.titleAppend;
    else if (!e) x.title = change('replace_title')!.after;
  }
  if (has('replace_meta_description')) {
    if (e?.description) x.description = e.description;
    else if (e?.descriptionAppend) x.descriptionIncludes = e.descriptionAppend;
    else if (!e) x.description = change('replace_meta_description')!.after;
  }
  const text = changes
    .filter((c) => ['insert_section', 'rewrite_text', 'replace_h1', 'rename_heading'].includes(c.type))
    .map((c) => c.after.split(/\r?\n/).map(plainText).find((l) => l.length > 3))
    .filter((l): l is string => Boolean(l))
    .map((l) => l.slice(0, 120).trim());
  if (text.length) x.text = text;
  return x;
}
