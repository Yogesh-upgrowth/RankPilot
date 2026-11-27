import { load, type CheerioAPI } from 'cheerio';
import { termRegex } from '../../seo-improvement-strategist/engine/searchAware';
import type { AppliedChange, ChangeCheckItem, ChangeCheckResult } from '../types';
import type { ChangeInput } from './applyChanges';

/**
 * Direct checks of drafted changes on the changed copy of the page.
 *
 * Many recommendations (a term in the meta description, an answer at the top of the page) have no audit rule behind them, so the rule
 * comparison can neither confirm nor reject them. These checks look at the changed copy itself: is the text there, is it where the
 * change said it would go, does it contain the term it was written for, and can the audit's own main-content extraction see it.
 * They prove the change is in the page. They do not say it will move rankings.
 */

const norm = (s: string) => s.replace(/\s+/g, ' ').trim().toLowerCase();
const words = (s: string) => (norm(s) ? norm(s).split(' ').length : 0);
/** how many words from the top of the page still count as "at the top" */
export const TOP_OF_PAGE_WORDS = 150;

/** The search term a recommendation was raised for: its first quoted phrase ("Mention "pin code" in the meta description"). */
export function targetTerm(title: string): string | null {
  const m = /["“”']([^"“”']{2,40})["“”']/.exec(title);
  return m ? m[1]!.trim() : null;
}

const ok = (name: string, detail: string): ChangeCheckItem => ({ name, passed: true, detail });
const bad = (name: string, detail: string): ChangeCheckItem => ({ name, passed: false, detail });
const note = (name: string, passed: boolean, detail: string): ChangeCheckItem => ({ name, passed, detail, caveat: true });

/** Text of the page body in reading order, without scripts and styles. */
function bodyText($: CheerioAPI): string {
  const c = load($.html(), { scriptingEnabled: false } as never);
  c('script,style,noscript,template,head').remove();
  return c('body').text().replace(/\s+/g, ' ').trim();
}

export interface VerifyContext {
  /** the changed copy of the page (HTML) */
  afterHtml: string;
  /** the original page (HTML), to tell what the change added */
  beforeHtml: string;
  /** the text the audit's main-content extraction reads from the changed copy */
  afterArticleText: string;
  /** recommendation id -> title, to find each change's target term */
  recTitles: Map<string, string>;
}

function checkOne(c: ChangeInput, $a: CheerioAPI, $b: CheerioAPI, ctx: VerifyContext): ChangeCheckItem[] | null {
  const term = targetTerm(ctx.recTitles.get(c.recommendationId) ?? '');
  const re = term ? termRegex(term) : null;
  const items: ChangeCheckItem[] = [];
  switch (c.type) {
    case 'replace_meta_description': {
      const after = $a('meta[name="description" i]').first().attr('content') ?? '';
      const before = $b('meta[name="description" i]').first().attr('content') ?? '';
      items.push(norm(after) === norm(c.after) ? ok('The new description is the page\'s description', `The changed copy's meta description reads "${after}".`) : bad('The new description is the page\'s description', `The changed copy's meta description is "${after}", not the drafted text.`));
      if (re) items.push(re.test(after) ? ok(`"${term}" is in the description`, re.test(before) ? `"${term}" was already in it.` : `"${term}" was not in the description before.`) : bad(`"${term}" is in the description`, `"${term}" is still missing from the description.`));
      items.push(after.length <= 160 ? ok('Length is within what a search result usually shows', `${after.length} characters.`) : note('Length is within what a search result usually shows', false, `${after.length} characters; a search result may cut it off after about 160.`));
      return items;
    }
    case 'replace_title': {
      const after = $a('head title').first().text();
      items.push(norm(after) === norm(c.after) ? ok('The new title is the page\'s title', `The changed copy's title reads "${after}".`) : bad('The new title is the page\'s title', `The changed copy's title is "${after}", not the drafted text.`));
      if (re) items.push(re.test(after) ? ok(`"${term}" is in the title`, 'Present.') : bad(`"${term}" is in the title`, `"${term}" is not in the title.`));
      return items;
    }
    case 'replace_h1':
    case 'rename_heading': {
      const heads = $a('h1,h2,h3,h4,h5,h6').toArray().map((h) => norm($a(h).text()));
      items.push(heads.includes(norm(c.after)) ? ok('The new heading is on the page', `A heading reads "${c.after}".`) : bad('The new heading is on the page', `No heading reads "${c.after}" in the changed copy.`));
      return items;
    }
    case 'insert_section':
    case 'add_table': {
      const firstLine = norm(c.after.replace(/[*_#>|`-]/g, ' ')).slice(0, 80);
      const text = norm(bodyText($a));
      const before = norm(bodyText($b));
      const probe = firstLine.split(' ').slice(0, 8).join(' ');
      const present = !!probe && text.includes(probe);
      const newlyAdded = present && !before.includes(probe);
      items.push(newlyAdded ? ok('The text is in the changed copy', 'It is on the page now and was not before.') : present ? bad('The text is in the changed copy', 'The same text was already on the page before the change.') : bad('The text is in the changed copy', 'The drafted text was not found in the changed copy.'));
      if (present) {
        const at = text.indexOf(probe);
        const wordsBefore = words(text.slice(0, at));
        if (c.target === '<h1>') {
          items.push(wordsBefore <= TOP_OF_PAGE_WORDS ? ok('It is at the top of the page', `${wordsBefore} words of page text come before it.`) : bad('It is at the top of the page', `${wordsBefore} words of page text come before it (more than ${TOP_OF_PAGE_WORDS}).`));
          const h1 = norm($a('h1').first().text());
          const h1At = h1 ? text.indexOf(h1) : -1;
          if (h1At >= 0) items.push(at > h1At ? ok('It comes after the main heading', 'Directly under the H1.') : bad('It comes after the main heading', 'It sits above the H1.'));
        }
        if (re) items.push(re.test(c.after) ? ok(`"${term}" is in the inserted text`, 'Present.') : bad(`"${term}" is in the inserted text`, `The inserted text does not contain "${term}".`));
        const seen = norm(ctx.afterArticleText).includes(probe);
        items.push(note('The audit\'s main-content extraction sees it', seen, seen ? 'Rules that read the main text will see it.' : 'The extraction the audit uses for main text drops this short line, so audit rules that read the main text cannot see it. It is on the page; judge it by reading.'));
      }
      return items;
    }
    case 'insert_link': {
      const m = /\[([^\]]+)\]\(([^)\s]+)\)/.exec(c.after);
      if (!m) return null;
      const found = $a('a').toArray().some((a) => norm($a(a).text()) === norm(m[1]!) && ($a(a).attr('href') ?? '').length > 0 && norm($a(a).attr('href') ?? '').includes(norm(m[2]!).replace(/^https?:\/\/[^/]+/, '')));
      items.push(found ? ok('The link is in the changed copy', `"${m[1]}" links to ${m[2]}.`) : bad('The link is in the changed copy', `No link "${m[1]}" to ${m[2]} was found.`));
      return items;
    }
    case 'rewrite_text': {
      const text = norm(bodyText($a));
      const after = norm(c.after).slice(0, 80);
      const before = c.before ? norm(c.before).slice(0, 80) : '';
      items.push(after && text.includes(after) ? ok('The rewritten text is in the changed copy', 'Present.') : bad('The rewritten text is in the changed copy', 'The rewritten text was not found.'));
      if (before) items.push(!text.includes(before) ? ok('The old wording is gone', 'The original passage no longer appears.') : bad('The old wording is gone', 'The original passage still appears.'));
      return items;
    }
    default:
      return null;
  }
}

/** Runs the direct checks for every change that was applied. Changes without a check (developer tasks, visual specs) are left out. */
export function verifyChanges(changes: ChangeInput[], applied: AppliedChange[], ctx: VerifyContext): ChangeCheckResult[] {
  const $a = load(ctx.afterHtml);
  const $b = load(ctx.beforeHtml);
  const out: ChangeCheckResult[] = [];
  for (const c of changes) {
    if (!applied.find((a) => a.changeId === c.id)?.applied) continue;
    let items: ChangeCheckItem[] | null = null;
    try {
      items = checkOne(c, $a, $b, ctx);
    } catch {
      items = [bad('The change could be checked', 'The check itself failed on this page.')];
    }
    if (!items?.length) continue;
    out.push({ changeId: c.id, recommendationId: c.recommendationId, type: c.type, items, confirmed: items.every((i) => i.passed || i.caveat) });
  }
  return out;
}
