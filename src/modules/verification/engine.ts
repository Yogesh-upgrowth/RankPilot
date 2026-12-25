import { reviewClaims } from '../content-intel/engine/claims';
import { groundClaims, type GroundingSource } from '../content-intel/engine/grounding';
import { detectBlock } from '../seo-auditor/scanner/pageScanner';
import type { VolumeDetail } from '../seo-research/types';
import { JUDGED, notBetter } from './better';
import { identityProblem, type Identity } from './identity';
import type { CheckStatus } from './models';

/**
 * The checks themselves: pure functions (no database, no network), each returning a result with the reason in plain
 * words. They check RankPilot's own data and output against what can be confirmed: a second source, Search Console,
 * the page itself, and Google's published guidance (titles, snippets, spam policies).
 */
export interface CheckResult {
  checkId: string;
  status: CheckStatus;
  title: string;
  detail: string;
  evidence?: unknown;
}
const r = (checkId: string, status: CheckStatus, title: string, detail: string, evidence?: unknown): CheckResult => ({ checkId, status, title, detail, ...(evidence === undefined ? {} : { evidence }) });

const STOP = new Set(
  'a an and are as at be by for from has have in into is it its of on or our the their this to was we with you your near best top new more most all any can will about how what which who why when where i me my us vs via per also than then them they these those there here not no yes do does did get got just only very'.split(' '),
);
/** Words a title may add without the page saying them (generic, not facts). */
const GENERIC = new Set('guide complete latest updated explore discover find buy sale rent rental sell price prices list listing listings options option available today 2025 2026 2027 online official home homes property properties india'.split(' '));
const words = (s: string) => (s.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter(Boolean);
const stem = (w: string) => w.replace(/(ies)$/, 'y').replace(/(es|s)$/, '');
const norm = (s: string) => words(s).join(' ');

// ------------------------------------------------------------------------------------------------ keyword volumes
/**
 * One keyword's volume: is it cross-checked, is it fresh, and does Search Console (Google's own count of our
 * impressions) allow it? `owned`: our impressions and average position for the query over `days` days.
 */
export function checkVolume(v: VolumeDetail, opts: { now?: number; ttlDays: number; owned?: { impressions: number; position: number; days: number } | null }): CheckResult[] {
  const out: CheckResult[] = [];
  const now = opts.now ?? Date.now();
  const status: Record<VolumeDetail['agreement'], CheckStatus> = { agree: 'pass', single: 'unverified', disagree: 'fail', estimate_only: 'warn', none: 'unverified' };
  const title: Record<VolumeDetail['agreement'], string> = {
    agree: 'Two independent Google figures agree',
    single: 'Only one source so far',
    disagree: 'Sources disagree on the volume',
    estimate_only: 'Estimate only (no Google figure)',
    none: 'No volume known',
  };
  out.push(r('volume.cross_check', status[v.agreement], title[v.agreement], v.detail, { observations: v.observations.map((o) => ({ source: o.source, value: o.value, low: o.low, high: o.high, measuredAt: o.measuredAt })) }));

  const dates = v.observations.map((o) => Date.parse(o.measuredAt)).filter((t) => Number.isFinite(t));
  if (dates.length) {
    const age = Math.floor((now - Math.max(...dates)) / 86_400_000);
    out.push(age > opts.ttlDays ? r('volume.fresh', 'warn', 'Volume is old', `The newest figure is ${age} days old (older than ${opts.ttlDays}); search demand changes with the season.`) : r('volume.fresh', 'pass', 'Volume is recent', `The newest figure is ${age} day${age === 1 ? '' : 's'} old.`));
  }

  const o = opts.owned;
  if (o && v.high !== null && o.position > 0 && o.position <= 10 && o.days > 0) {
    // on page one we are shown in most searches, so our impressions a month cannot be far above the searches a month
    const perMonth = Math.round((o.impressions * 30) / o.days);
    const high = Math.max(v.high, 10);
    if (perMonth > high * 2) out.push(r('volume.search_console', 'fail', 'Search Console shows more searches than the volume allows', `We were shown about ${perMonth.toLocaleString('en-IN')} times a month at position ${o.position.toFixed(1)}, but the volume says at most ${high.toLocaleString('en-IN')} searches. The volume is too low (or it is for another country or spelling).`, { ...o, perMonth }));
    else out.push(r('volume.search_console', 'pass', 'Search Console agrees', `About ${perMonth.toLocaleString('en-IN')} impressions a month at position ${o.position.toFixed(1)}, within the volume.`, { ...o, perMonth }));
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ search results
const domainOf = (u: string) => {
  try {
    return new URL(u).hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
};

export function checkSerp(res: { searchEngine: string; results: { url: string; position: number }[]; retrievedAt: string; source: string }): CheckResult[] {
  const out: CheckResult[] = [];
  out.push(res.searchEngine === 'google' ? r('serp.engine', 'pass', "Google's results", `From ${res.source}.`) : r('serp.engine', 'warn', "Not Google's results", `From ${res.source} (${res.searchEngine}'s own index): rankings can differ from Google's.`));
  const valid = res.results.filter((x) => /^https?:\/\//i.test(x.url) && domainOf(x.url));
  const positions = valid.map((x) => x.position);
  const ordered = positions.every((p, i) => i === 0 || p > positions[i - 1]!);
  if (!valid.length) out.push(r('serp.results', 'fail', 'No results', 'The service returned no results: it was probably blocked or the query is wrong. Nothing was learnt from it.'));
  else if (!ordered) out.push(r('serp.results', 'warn', 'Positions out of order', 'The result positions are not in order; the response may be damaged.'));
  else if (valid.length < 5) out.push(r('serp.results', 'warn', 'Few results', `Only ${valid.length} results; Google usually shows about 10.`));
  else out.push(r('serp.results', 'pass', 'Complete results', `${valid.length} results in order.`));
  return out;
}

/** Two services' results for the same search: the share of top-10 sites they have in common. */
export function compareSerps(a: { source: string; results: { url: string }[] }, b: { source: string; results: { url: string }[] }): CheckResult {
  const top = (x: { results: { url: string }[] }) => new Set(x.results.slice(0, 10).map((y) => domainOf(y.url)).filter(Boolean));
  const A = top(a);
  const B = top(b);
  if (!A.size || !B.size) return r('serp.cross_check', 'unverified', 'Could not cross-check', 'One of the two services returned no results.');
  const common = [...A].filter((d) => B.has(d));
  const share = common.length / Math.min(A.size, B.size);
  const ev = { a: a.source, b: b.source, common, share: Math.round(share * 100) / 100 };
  const pct = Math.round(share * 100);
  if (share >= 0.5) return r('serp.cross_check', 'pass', 'A second service sees the same results', `${a.source} and ${b.source} share ${pct}% of their top-10 sites.`, ev);
  if (share >= 0.3) return r('serp.cross_check', 'warn', 'A second service sees somewhat different results', `${a.source} and ${b.source} share only ${pct}% of their top-10 sites (location or personalisation can explain some of it).`, ev);
  return r('serp.cross_check', 'fail', 'A second service sees different results', `${a.source} and ${b.source} share only ${pct}% of their top-10 sites: one of them is probably not showing Google India's results.`, ev);
}

// ------------------------------------------------------------------------------------------------ pages as read
export interface AuditFacts {
  submittedUrl: string;
  finalUrl: string;
  httpStatus: number;
  pageTitle: string | null;
  wordCount: number;
}

/** Did the audit read the real page? Everything learnt about a page (and every change for it) rests on this. */
export function checkPageRead(f: AuditFacts): CheckResult[] {
  const out: CheckResult[] = [];
  out.push(f.httpStatus >= 200 && f.httpStatus < 300 ? r('page.status', 'pass', 'The page answered normally', `HTTP ${f.httpStatus}.`) : r('page.status', 'fail', 'The page did not answer normally', `HTTP ${f.httpStatus}: what was read is not the page.`));
  const block = detectBlock(f.httpStatus, f.pageTitle, f.finalUrl, f.wordCount);
  out.push(block ? r('page.real_content', 'fail', 'A bot-protection page was read instead of the page', `${block.charAt(0).toUpperCase()}${block.slice(1)}.`) : r('page.real_content', 'pass', 'The real page was read', `Title: "${(f.pageTitle ?? '').slice(0, 80)}".`));
  const host = (u: string) => domainOf(u);
  out.push(host(f.finalUrl) && host(f.finalUrl) !== host(f.submittedUrl) ? r('page.same_site', 'fail', 'It redirected to another site', `${f.submittedUrl} ended on ${f.finalUrl}.`) : r('page.same_site', 'pass', 'Stayed on the site', f.finalUrl));
  if (f.wordCount < 50) out.push(r('page.enough_text', 'fail', 'Almost no text was read', `${f.wordCount} words: the page may build its text with JavaScript the audit could not run, so the audit's view of it is not reliable.`));
  else if (f.wordCount < 150) out.push(r('page.enough_text', 'warn', 'Little text was read', `${f.wordCount} words.`));
  else out.push(r('page.enough_text', 'pass', 'Enough text was read', `${f.wordCount} words.`));
  return out;
}

// ------------------------------------------------------------------------------------------------ proposed changes
export interface ChangeFacts {
  type: string;
  before: string | null;
  after: string;
  origin?: 'deterministic' | 'ai';
  basis?: string | null;
  verdict: { status: 'verified' | 'unverified' | 'worse'; explanation: string };
  /** what the page says (text, current title and description, structured data) */
  sources: GroundingSource[];
  /** a page that has the same text, or gets it in the same pack */
  duplicateOf?: string | null;
  /** what the page is, to keep another page's place, number or kind out of its title */
  identity?: Identity | null;
  /** what people type to find the page, the main search first */
  searches?: string[];
}

const TITLE = 'replace_title';
const DESC = 'replace_meta_description';
const MISLEADING = /\b(guaranteed?|100\s?%|#\s?1|no\.?\s?1|number one|cheapest|lowest price|best price|free gift|click here|act now|limited (time|offer)|hurry|don'?t miss)\b/i;

/**
 * One proposed change, checked against the page and Google's guidance: did the re-audit confirm it, does it change
 * anything, is every figure on the page, is it about what the page is about, is it free of keyword stuffing and
 * misleading wording, will Google show it whole.
 */
export function checkChange(c: ChangeFacts): CheckResult[] {
  const out: CheckResult[] = [];
  const after = c.after.trim();

  // 1. the re-audit's verdict
  if (c.verdict.status === 'worse') out.push(r('change.reaudit', 'fail', 'The re-audit found it makes the page worse', c.verdict.explanation));
  else if (c.verdict.status === 'unverified') out.push(r('change.reaudit', 'warn', 'The re-audit could not confirm it', c.verdict.explanation));
  else out.push(r('change.reaudit', 'pass', 'The re-audit confirmed it', c.verdict.explanation));

  // 2. it actually changes something
  if (!after) out.push(r('change.changed', 'fail', 'The new text is empty', 'Nothing to publish.'));
  else if (c.before !== null && norm(c.before) === norm(after)) out.push(r('change.changed', 'fail', 'Nothing actually changes', 'The new text says the same as the current one.'));
  else out.push(r('change.changed', 'pass', 'It changes the page', c.before ? `Replaces "${c.before.slice(0, 80)}".` : 'Adds text the page did not have.'));

  // 3. every figure is stated on the page (prices, RERA numbers, distances, dates)
  const claims = reviewClaims(after).claims;
  if (!claims.length) out.push(r('change.grounded', 'pass', 'No figures to check', 'It states no price, RERA number, distance, return or date.'));
  else {
    const g = groundClaims(after, [...c.sources, ...(c.before ? [{ name: 'text it replaces', text: c.before }] : [])]);
    const missing = g.filter((x) => x.status === 'not_found');
    const loose = g.filter((x) => x.status === 'qualifier_dropped' || x.status === 'vague');
    const ev = g.map((x) => ({ claim: x.claim.text, status: x.status, evidence: x.evidence }));
    if (missing.length) out.push(r('change.grounded', 'fail', 'It states figures the page does not', `Not found on the page: ${missing.map((x) => `"${x.claim.text}"`).join(', ')}. A figure that cannot be backed must not be published.`, ev));
    else if (loose.length) out.push(r('change.grounded', 'warn', 'A figure is stated more firmly than on the page', loose.map((x) => x.detail).join(' '), ev));
    else out.push(r('change.grounded', 'pass', 'Every figure is on the page', g.map((x) => `"${x.claim.text}"`).join(', '), ev));
  }

  // 4. about what the page is about
  const pageText = c.sources.map((s) => s.text).join('\n') + (c.before ? `\n${c.before}` : '');
  if (!pageText.trim()) out.push(r('change.on_topic', 'unverified', 'The page text was not available', 'Could not check the new text against the page.'));
  else {
    const have = new Set(words(pageText).map(stem));
    const content = [...new Set(words(after).filter((w) => w.length >= 3 && !STOP.has(w) && !GENERIC.has(w) && !/^\d+$/.test(w)))];
    if (content.length) {
      const absent = content.filter((w) => !have.has(stem(w)));
      const share = 1 - absent.length / content.length;
      const pct = Math.round(share * 100);
      if (share < 0.4) out.push(r('change.on_topic', 'fail', 'It is not about what the page says', `Only ${pct}% of its words appear on the page; not on the page: ${absent.slice(0, 8).join(', ')}. A title or text that promises something the page does not have misleads searchers.`, { absent }));
      else if (share < 0.65) out.push(r('change.on_topic', 'warn', 'Partly about something else', `${pct}% of its words appear on the page; not on the page: ${absent.slice(0, 8).join(', ')}.`, { absent }));
      else out.push(r('change.on_topic', 'pass', "Matches the page's content", `${pct}% of its words appear on the page.`));
    }
  }

  // 4b. about this page and no other
  if (c.identity && (c.type === TITLE || c.type === DESC || c.type === 'replace_h1')) {
    const wrong = identityProblem(after, c.identity, c.type === TITLE);
    out.push(wrong ? r('change.right_page', 'fail', wrong.title, wrong.detail) : r('change.right_page', 'pass', 'It is about this page', 'It names no other place, number or kind.'));
  }

  // 4c. better than what the page has now
  if (c.identity && JUDGED.has(c.type)) {
    const worse = notBetter({ type: c.type, before: c.before, after, url: c.identity.url, h1: c.identity.h1, pageText: c.identity.text || null, searches: c.searches });
    out.push(worse ? r('change.better', 'fail', worse.title, worse.detail) : r('change.better', 'pass', 'It is better than what is there now', 'It keeps what matters in the present wording, or says something the page did not say.'));
  }

  // 5. keyword stuffing and misleading wording (Google's spam policies)
  const counts = new Map<string, number>();
  for (const w of words(after).filter((x) => x.length >= 3 && !STOP.has(x))) counts.set(stem(w), (counts.get(stem(w)) ?? 0) + 1);
  const limit = c.type === TITLE ? 3 : c.type === DESC ? 4 : Math.max(6, Math.ceil(words(after).length * 0.06));
  const stuffed = [...counts.entries()].filter(([, n]) => n >= limit);
  const caps = (after.match(/\b[A-Z]{4,}\b/g) ?? []).filter((w) => !/^(RERA|BHK|EMI|NRI|PMAY|MIDC|PCMC|PMRDA|CIDCO|MHADA)$/.test(w));
  const spam = [stuffed.length ? `repeats ${stuffed.map(([w, n]) => `"${w}" ${n} times`).join(', ')}` : '', MISLEADING.test(after) ? `uses "${MISLEADING.exec(after)![0]}"` : '', caps.length >= 2 ? 'shouts in capitals' : '', /!{2,}|(!.*){3,}/.test(after) ? 'has several exclamation marks' : ''].filter(Boolean);
  if (stuffed.length) out.push(r('change.spam', 'fail', 'Keyword stuffing', `It ${spam.join('; ')}. Google treats repeated keywords as spam and may rewrite or demote it.`));
  else if (spam.length) out.push(r('change.spam', 'warn', 'Wording Google may see as misleading', `It ${spam.join('; ')}.`));
  else out.push(r('change.spam', 'pass', 'No stuffing or misleading wording', 'No repeated keywords, hype words or capitals.'));

  // 6. Google shows it whole
  const n = after.length;
  if (c.type === TITLE) {
    if (n < 10) out.push(r('change.length', 'fail', 'Title too short', `${n} characters: too short to say what the page is.`));
    else if (n < 25) out.push(r('change.length', 'warn', 'Title short', `${n} characters; 30-60 uses the space Google gives.`));
    else if (n > 70) out.push(r('change.length', 'warn', 'Title will be cut', `${n} characters; Google shows about 60 (600 pixels).`));
    else out.push(r('change.length', 'pass', 'Title length fits', `${n} characters.`));
  } else if (c.type === DESC) {
    if (n < 50) out.push(r('change.length', 'warn', 'Description short', `${n} characters; Google often replaces short ones with page text.`));
    else if (n > 170) out.push(r('change.length', 'warn', 'Description will be cut', `${n} characters; Google shows about 155-160.`));
    else out.push(r('change.length', 'pass', 'Description length fits', `${n} characters.`));
  }

  // 7. AI text says what it rests on
  if (c.origin === 'ai') out.push(c.basis ? r('change.basis', 'pass', 'The AI text says what it rests on', c.basis.slice(0, 200)) : r('change.basis', 'warn', 'AI text without a basis', 'The AI wrote it without quoting the page text it rests on; read it against the page.'));

  // 8. unique across pages
  if (c.duplicateOf) out.push(r('change.unique', 'fail', 'Another page has the same text', `Also on or proposed for ${c.duplicateOf}. Two pages with one title or description compete with each other.`));
  else if (c.type === TITLE || c.type === DESC) out.push(r('change.unique', 'pass', 'Unique in this change pack', 'No other page gets the same text.'));
  return out;
}

/** Checks whose failure stops a change from being published automatically. */
export const BLOCKING = new Set(['change.reaudit', 'change.changed', 'change.grounded', 'change.on_topic', 'change.right_page', 'change.better', 'change.spam', 'change.unique', 'page.status', 'page.real_content', 'page.same_site', 'page.enough_text']);
