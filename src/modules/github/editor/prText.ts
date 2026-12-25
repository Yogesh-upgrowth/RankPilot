import { isDocument } from './documents';
import type { LeanDoc } from '../../results/models';

/**
 * The text of a pull request, written from the change ledger, so it always describes exactly what the pull request holds
 * now. Two rules: it never says a person read something nobody read, and every page can be left out with one click.
 */

const TYPE_NAMES: Record<string, string> = {
  replace_title: 'Search title',
  replace_meta_description: 'Search description',
  insert_section: 'New text after the page’s own content',
  replace_h1: 'Main heading',
  rewrite_text: 'Text on the page',
  rename_heading: 'Heading',
  add_table: 'Table',
  insert_link: 'Link',
};
export const typeName = (t: string): string => TYPE_NAMES[t] ?? t.replace(/_/g, ' ');

/** Text in a code span: GitHub reads no links, mentions or issue numbers in it. */
export const code = (s: string): string => `\`${s.replace(/`/g, "'").replace(/\s+/g, ' ').trim()}\``;
/** Plain words from outside, made safe for Markdown: no mentions, issue references, links or tags. */
export const words = (s: string): string => s.replace(/\s+/g, ' ').replace(/[<>]/g, '').replace(/([@#])(?=\w)/g, '$1\u200b').replace(/([*_`[\]|~\\])/g, '\\$1').trim();
const block = (s: string, max = 1500): string => ['```text', (s.length > max ? `${s.slice(0, max)}…` : s).replace(/```/g, "'''"), '```'].join('\n');
const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

export interface NotIncluded {
  pageUrl: string;
  type: string;
  reason: string;
}

export interface PrTextInput {
  repo: string;
  branch: string;
  host: string;
  rows: Pick<LeanDoc, 'pageUrl' | 'path' | 'changes' | 'readBy' | 'why' | 'file' | 'unwired'>[];
  notIncluded: NotIncluded[];
  /** the folder of page files, when the pull request has any */
  pagesDir: string | null;
  /** the file that lets RankPilot tell Bing and others about changed pages */
  indexNow?: string | null;
  helperPath: string | null;
  /** how a preview is asked for on this repository, in words */
  preview: string | null;
  /** rolling: the one pull request RankPilot keeps adding to. loop: one cycle of the closed loop. loop-auto: with auto-merge on */
  kind: 'rolling' | 'loop' | 'loop-auto';
}

const url = (repo: string, action: 'delete' | 'edit' | 'blob', branch: string, file: string) => `https://github.com/${repo}/${action}/${branch.split('/').map(encodeURIComponent).join('/')}/${file.split('/').map(encodeURIComponent).join('/')}`;

function change(c: { type: string; before: string | null; after: string }): string[] {
  if (c.type === 'insert_section' || c.after.length > 300 || /\n/.test(c.after)) return [`- [ ] **${typeName(c.type)}**`, '', block(c.after), ''];
  return [`- [ ] **${typeName(c.type)}**`, ...(c.before ? [`  - now: ${code(c.before)}`] : []), `  - new: ${code(c.after)}`];
}

/** The people who read each page's words, and how many pages nobody read. */
export function whoRead(rows: Pick<LeanDoc, 'readBy'>[]): string {
  const read = rows.filter((r) => r.readBy);
  const unread = rows.length - read.length;
  const people = [...new Set(read.map((r) => String(r.readBy)))];
  if (!read.length) return `**Nobody has read ${rows.length === 1 ? 'this change' : 'these changes'} yet.** ${rows.length === 1 ? 'It comes' : 'They come'} from an automatic run that checked ${rows.length === 1 ? 'it' : 'them'} with rules only. Please read before merging.`;
  const by = people.map((p) => code(p)).join(', ');
  return unread ? `${plural(read.length, 'page was', 'pages were')} read in RankPilot by ${by}. **${plural(unread, 'page was', 'pages were')} read by nobody yet** (marked below): please read ${unread === 1 ? 'it' : 'them'} before merging.` : `Read in RankPilot by ${by}.`;
}

export function pullRequestTitle(rows: Pick<LeanDoc, 'pageUrl' | 'path'>[]): string {
  const pages = new Set(rows.map((r) => r.path)).size;
  if (!pages) return 'SEO: nothing to review at the moment';
  return pages === 1 ? `SEO: update ${rows[0]!.path}` : `SEO: update ${pages} pages`;
}

export function pullRequestBody(i: PrTextInput): string {
  const byPage = new Map<string, PrTextInput['rows']>();
  for (const r of i.rows) byPage.set(r.path, [...(byPage.get(r.path) ?? []), r]);
  const changes = i.rows.reduce((n, r) => n + (r.changes ?? []).length, 0);
  const left = i.notIncluded.length
    ? ['', '## Not in this pull request', ...i.notIncluded.slice(0, 40).map((x) => `- ${code(new URL(x.pageUrl).pathname)}, ${typeName(x.type).toLowerCase()}: ${words(x.reason)}`), ...(i.notIncluded.length > 40 ? [`- and ${i.notIncluded.length - 40} more`] : [])]
    : [];
  if (!byPage.size) return ['RankPilot looked at its own changes here again and took all of them back, so there is nothing to review at the moment. It adds the next changes to this same pull request. Until then, merging it changes nothing on the website.', ...left].join('\n');
  const merging =
    i.kind === 'loop-auto'
      ? 'Nothing is live until this is merged. Auto-merge is on for this site: RankPilot merges it by itself once the build passed and the preview shows the new titles and descriptions. Close it to stop that.'
      : 'Nothing is live until this is merged, and merging is the approval: RankPilot does not merge this pull request itself.';
  const out: string[] = [
    `RankPilot prepared ${plural(changes, 'change')} on ${plural(byPage.size, 'page')} of ${i.host}. ${merging}`,
    '',
    whoRead(i.rows),
    '',
    ...(i.kind === 'rolling' ? ['RankPilot keeps this one pull request open and adds to it, so there is only one place to review. Once it is merged or closed, the next changes start a new one.', ''] : []),
    '## Pages',
  ];
  let n = 0;
  let size = 0;
  const brief: string[] = [];
  for (const [path, rows] of byPage) {
    const first = rows[0]!;
    const at = out.length;
    n++;
    // GitHub takes 65,536 characters: once most of that is used, the remaining pages get one line each
    if (size > 45_000) {
      const all = rows.flatMap((r) => (r.changes ?? []) as { type: string; after: string }[]);
      const title = all.find((c) => c.type === 'replace_title');
      if (brief.length < 120) brief.push(`- [ ] ${n}. [${path.replace(/[[\]]/g, '')}](${first.pageUrl}): ${title ? code(title.after.slice(0, 80)) : [...new Set(all.map((c) => typeName(c.type).toLowerCase()))].join(', ')}`);
      continue;
    }
    out.push('', `### ${n}. [${path.replace(/[[\]]/g, '')}](${first.pageUrl})`);
    const why = rows.map((r) => r.why).find(Boolean);
    if (why) out.push('', `Why this page: ${words(String(why))}`);
    out.push('');
    for (const r of rows) for (const c of (r.changes ?? []) as { type: string; before: string | null; after: string }[]) out.push(...change(c));
    if (rows.some((r) => r.unwired)) out.push('', '**Shows nothing yet:** no route file for this page was found, so a developer has to connect it.');
    const reader = rows.every((r) => r.readBy) ? `Read by ${[...new Set(rows.map((r) => code(String(r.readBy))))].join(', ')}.` : '**Read by nobody yet.**';
    const file = first.file && i.pagesDir && String(first.file).startsWith(i.pagesDir) ? String(first.file) : null;
    size += out.slice(at).join('\n').length;
    out.push('', `${reader}${file ? ` [Leave this page out](${url(i.repo, 'delete', i.branch, file)}) · [Edit the text](${url(i.repo, 'edit', i.branch, file)})` : isDocument(first.file) ? ` [Edit the page](${url(i.repo, 'edit', i.branch, first.file)})` : ''}`);
  }
  if (brief.length) out.push('', `### ${plural(brief.length, 'more page')}`, i.pagesDir ? `Their full texts are in the files under \`${i.pagesDir}\` (Files changed).` : 'Their full texts are under Files changed.', '', ...brief);
  out.push(...left);
  const own = i.rows.some((r) => isDocument(r.file));
  if (own && !i.pagesDir) {
    out.push('', '## How it works', '- Titles and descriptions are changed where they stand in each page’s own file.', '- New text and links are at the end of the content, between two “rankpilot” comments. Delete what is between them and the page is back to what it was.');
  }
  if (i.pagesDir) {
    out.push(
      '',
      '## How it works',
      `- Each changed page has its own small file in \`${i.pagesDir}\`. Delete the file and the page is back to what it was.`,
      ...(i.helperPath ? [`- \`${i.helperPath}\` reads those files. A route that needed it gets two lines at its end; pages without a file stay exactly as they are.`] : []),
      '- New text is shown after the page’s own content.',
    );
  }
  if (i.indexNow && (own || i.pagesDir)) out.push(`- \`${i.indexNow}\` (added once) holds a public code, not a password. With it RankPilot tells Bing, and the AI assistants that search with it, about each changed page the moment it is live.`);
  out.push(
    '',
    '## Before you merge',
    '- Check every figure (pin codes, prices, distances) against a current source. Text with a price, a listing count, a RERA number or status, a distance, a return or a possession date is only here because a person approved those exact words in RankPilot.',
    ...(i.preview ? [`- ${i.preview}`] : []),
    '- After the merge RankPilot opens each page, tells search engines once the change is really live, and compares its clicks with pages that were left alone after 7, 14 and 28 days.',
  );
  return out.join('\n');
}

/** A short commit message. The pull request's own text stays out of it, so no word in it can start or stop a build. */
export function commitMessage(rows: Pick<LeanDoc, 'path' | 'changes'>[], tag: string | null): string {
  const pages = [...new Set(rows.map((r) => String(r.path)))];
  const head = pages.length === 1 ? `SEO: update ${pages[0]}` : `SEO: update ${pages.length} pages`;
  return [`${head}${tag ? ` ${tag}` : ''}`, '', ...pages.slice(0, 40).map((p) => `- ${p}`), ...(pages.length > 40 ? [`- and ${pages.length - 40} more`] : [])].join('\n');
}
