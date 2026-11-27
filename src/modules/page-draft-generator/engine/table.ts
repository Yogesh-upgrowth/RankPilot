import { sectionsOf } from '../../seo-improvement-strategist/engine/content';
import { clip, oneLine, pageText, type PageInput } from '../../seo-improvement-strategist/engine/util';

/**
 * A comparable list found in the page's own text: several named items, each followed by the same kind of figure.
 * Every cell is copied from the page; nothing is computed, converted or completed.
 */
export interface FoundTable {
  heading: string | null;
  column: string;
  rows: { label: string; value: string; quote: string }[];
  markdown: string;
}

const KINDS: { column: string; re: RegExp }[] = [
  { column: 'Price', re: /(?:₹|Rs\.?|INR|USD|\$|€|£)\s?\d[\d,]*(?:\.\d+)?(?:\s?(?:Cr|Crores?|Lakhs?|Lacs?|K|M|Million|Billion)(?![a-z]))?/g },
  { column: 'Size', re: /\d[\d,]*(?:\.\d+)?\s?(?:sq\.?\s?ft\.?|sqft|sq\.?\s?m\b|sqm|sq\.?\s?yd\.?|acres?)/gi },
  { column: 'Configuration', re: /\d(?:\.\d)?\s?BHK/gi },
  { column: 'Rate', re: /\d[\d,]*(?:\.\d+)?\s?%/g },
];

const MIN_ROWS = 3;
const MAX_ROWS = 12;

/** The run of capitalised (or numeric-led) words that ends a gap, i.e. the name written just before a figure. */
function labelOf(gap: string): { label: string; at: number } | null {
  const cleaned = gap.replace(/[\s:–—\-|,•*()]+$/g, '');
  const ws = [...cleaned.matchAll(/\S+/g)];
  const picked: RegExpMatchArray[] = [];
  for (let i = ws.length - 1; i >= 0 && picked.length < 5; i--) {
    const w = ws[i]!;
    if (!/^[A-Z0-9]/.test(w[0]) || /[.!?;]$/.test(w[0])) {
      if (!picked.length) return null;
      break;
    }
    picked.unshift(w);
  }
  if (!picked.length) return null;
  const at = picked[0]!.index!;
  const label = cleaned.slice(at).trim();
  return label.length >= 2 && label.length <= 60 ? { label, at } : null;
}

const UNIT_WORDS = new Set(['lakh', 'lakhs', 'lac', 'lacs', 'cr', 'crore', 'crores', 'million', 'billion', 'k', 'm', 'sq', 'ft', 'sqft', 'yd', 'acre', 'acres', 'rs', 'inr']);

/**
 * A row label has to read like a name: words (optionally ending in a short number such as "Sector 45"), not a fragment of a
 * figure. "Lakh28~", "Cr67~" or "Sector 9% 22" are rejected; a wrong table is worse than none.
 */
export function plausibleLabel(label: string): boolean {
  const l = label.trim();
  if (!/^[A-Za-z][A-Za-z&'.\- ]*(?: \d{1,3}[A-Za-z]?)?$/.test(l)) return false;
  const words = l.split(/\s+/).filter((w) => /^[A-Za-z]{3,}/.test(w));
  if (!words.length) return false;
  return !UNIT_WORDS.has(l.split(/\s+/)[0]!.toLowerCase().replace(/[^a-z]/g, ''));
}

function rowsFor(text: string, kind: { column: string; re: RegExp }) {
  const rows: FoundTable['rows'] = [];
  let figures = 0;
  let prevEnd = 0;
  for (const m of text.matchAll(new RegExp(kind.re.source, kind.re.flags))) {
    figures++;
    const gap = text.slice(prevEnd, m.index);
    prevEnd = m.index! + m[0].length;
    // a line break or sentence end limits where a name can start
    const tail = gap.split(/\n|(?<=[.!?])\s|(?<=[a-z][.!?])(?=[A-Z])/).pop() ?? '';
    const l = labelOf(tail);
    if (!l || !plausibleLabel(oneLine(l.label))) continue;
    const start = m.index! - (tail.length - l.at);
    rows.push({ label: oneLine(l.label), value: oneLine(m[0]), quote: oneLine(text.slice(start, prevEnd)) });
  }
  return { rows, figures };
}

const cell = (s: string) => s.replace(/\|/g, '/');

/** Looks for a clear comparable list in the section (or, failing that, anywhere in the page). Returns null when unsure. */
export function findComparableTable(p: PageInput, sectionHeading: string | null): FoundTable | null {
  const text = pageText(p.report);
  const secs = sectionsOf(p.report);
  const sec = sectionHeading ? secs.find((s) => s.heading.toLowerCase() === sectionHeading.toLowerCase()) : undefined;
  const scopes: { text: string; heading: string | null }[] = [];
  if (sec) scopes.push({ text: text.slice(sec.start + sec.heading.length, sec.end), heading: sec.heading });
  scopes.push({ text, heading: sec?.heading ?? null });
  for (const scope of scopes) {
    let best: { column: string; rows: FoundTable['rows']; figures: number } | null = null;
    for (const k of KINDS) {
      const r = rowsFor(scope.text, k);
      // distinct names only, and most of the figures of this kind must have a clear name
      const seen = new Set<string>();
      const rows = r.rows.filter((x) => (seen.has(x.label.toLowerCase()) ? false : (seen.add(x.label.toLowerCase()), true)));
      if (rows.length >= MIN_ROWS && rows.length >= r.figures * 0.75 && (!best || rows.length > best.rows.length)) best = { column: k.column, rows: rows.slice(0, MAX_ROWS), figures: r.figures };
    }
    if (best) {
      const md = ['| Name | ' + best.column + ' |', '| --- | --- |', ...best.rows.map((x) => `| ${cell(x.label)} | ${cell(x.value)} |`)].join('\n');
      return { heading: scope.heading, column: best.column, rows: best.rows, markdown: md };
    }
  }
  return null;
}

export const tableBasis = (t: FoundTable) => `Page text: ${t.rows.slice(0, 4).map((r) => `"${clip(r.quote, 90)}"`).join('; ')}${t.rows.length > 4 ? `; and ${t.rows.length - 4} more rows` : ''}. Every cell is copied from the page.`;
