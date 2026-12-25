/**
 * Is the new wording about this page and no other? Works for any website: it compares the numbers and the kind of thing a
 * page names in its address, main heading and title ("Sector 26", "for sale", "commercial") with what the new text names.
 */
export interface Identity {
  url: string;
  title: string | null;
  h1: string | null;
  /** everything the page says */
  text: string;
}
const lower = (s: string): string => s.toLowerCase().normalize('NFKC').replace(/[^\p{L}\p{N}]+/gu, ' ').replace(/\s+/g, ' ').trim();
const address = (url: string): string => {
  try {
    return decodeURIComponent(new URL(url).pathname);
  } catch {
    return url;
  }
};

/** "sector 26", "phase 2", "pin code 122018": a word and the number right after it. */
function numbered(text: string): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>();
  for (const m of lower(text).matchAll(/(?<![\p{L}\p{N}])(\p{L}{3,}) (\d{1,6}[a-z]?)(?![\p{L}\p{N}])/gu)) out.set(m[1]!, (out.get(m[1]!) ?? new Set()).add(m[2]!));
  return out;
}
/** Kinds that exclude each other unless the page names both. */
const KINDS: [RegExp, RegExp][] = [
  [/\bresidential\b/, /\bcommercial\b/],
  [/\b(rent|rental|rentals|lease)\b/, /\b(sale|buy|purchase)\b/],
  [/\b(flat|flats|apartment|apartments)\b/, /\b(plot|plots|office|offices|shop|shops)\b/],
  [/\b(new)\b/, /\b(used|second hand|resale)\b/],
  [/\b(new launch|under construction|upcoming)\b/, /\bready to move\b/],
  [/\b(men|mens)\b/, /\b(women|womens)\b/],
];
const STOP = new Set('a an the in at of for to on and or with by from is are be your our best top buy new all near more'.split(' '));
const OPEN_END = /(\b(in|at|for|with|and|or|of|to|the|a|an|by|from|near|on|vs)|[,:;|\-–—&(/+])\s*$/i;

export interface IdentityProblem {
  title: string;
  detail: string;
}
/** What is wrong with a new title, description or main heading for this page, or null. */
export function identityProblem(after: string, page: Identity, isTitle: boolean): IdentityProblem | null {
  const names = lower([address(page.url), page.h1 ?? '', page.title ?? ''].join(' '));
  const text = lower(after);
  const own = numbered(names);
  for (const [word, numbers] of numbered(text)) {
    const mine = own.get(word);
    const wrong = mine ? [...numbers].find((n) => !mine.has(n)) : undefined;
    if (wrong) return { title: 'It names another place or number', detail: `It says “${word} ${wrong}”; this page is about ${[...mine!].map((n) => `${word} ${n}`).join(', ')}.` };
  }
  const body = lower(page.text);
  for (const pair of KINDS) {
    for (const [said, other] of [pair, [pair[1], pair[0]] as [RegExp, RegExp]]) {
      if (!said.test(text) || other.test(text)) continue;
      const wrong = (other.test(names) && !said.test(names)) || (other.test(body) && !said.test(body) && !said.test(names));
      if (wrong) return { title: 'It says the wrong kind', detail: `It says “${said.exec(text)![0]}”; this page is about “${(other.exec(names) ?? other.exec(body))![0]}”.` };
    }
  }
  if (!isTitle) return null;
  if (OPEN_END.test(after.trim())) return { title: 'The title is cut off', detail: `It ends with “${after.trim().split(/\s+/).slice(-2).join(' ')}”.` };
  const subject = [...new Set(lower(page.h1 || address(page.url)).split(' ').filter((w) => w.length > 1 && !STOP.has(w)))];
  const has = new Set(text.split(' '));
  if (subject.length >= 2 && subject.filter((w) => has.has(w)).length / subject.length < 0.3) return { title: 'It does not name the page', detail: `The page is about “${(page.h1 || address(page.url)).slice(0, 120)}”; the new title could stand on any other page.` };
  return null;
}
