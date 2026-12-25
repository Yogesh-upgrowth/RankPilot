import { PLACE } from './phrases';
import { config } from '../../config';
import { competitorSerpStatus } from '../competitor-benchmark/services/serpSource';
import { FreeSerpChain } from '../seo-research/providers/freeSerp';
import type { SerpProvider } from '../seo-research/providers/interfaces';
import { captureSnapshot } from '../serp-snapshots/service';
import { expandSuggest } from './discover';
import type { Signal, Source } from './engine';
import { addSighting, type Candidate } from './phrases';

/** The three sources, and what each gave: how many texts, and in words why not when it gave none. */
export interface SourceReport {
  ok: boolean;
  count: number;
  /** where the texts came from: Reddit's own search, or Google's results for site:reddit.com */
  via: string | null;
  note: string | null;
  snapshotId?: string | null;
}

export interface Gathered {
  signals: Signal[];
  titles: string[];
  report: Record<Source, SourceReport>;
  ownRank: { domain: string; position: number | null; url: string | null } | null;
  /** the phrases people search about the topic: what Google's search box offers, and Google's related searches */
  phrases: Candidate[];
}

/** Replaceable in tests. */
export const trendDeps = {
  fetchJson: async (url: string, timeoutMs = 15_000): Promise<unknown> => {
    const res = await fetch(url, { headers: { 'user-agent': 'RankPilot/1.0 (SEO research; contact via site owner)', accept: 'application/json' }, signal: AbortSignal.timeout(timeoutMs) });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return res.json();
  },
  serp: (): SerpProvider | null => {
    const s = competitorSerpStatus();
    return s.configured && s.provider === 'free' ? new FreeSerpChain() : null;
  },
  /** saves and returns the top Google results for the topic (the same saved copy the top-50 feature keeps) */
  googleTop: captureSnapshot,
  now: () => Date.now(),
};

const DAY = 86_400_000;
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n) : s);

interface RedditChild {
  data?: { title?: string; selftext?: string; score?: number; num_comments?: number; created_utc?: number; subreddit?: string; permalink?: string; over_18?: boolean };
}

/** A thread counts more with more votes and comments, and more when it is recent. Never below 1. */
export function redditWeight(score: number, comments: number, ageDays: number): number {
  const w = 1 + Math.log10(1 + Math.max(0, score)) + Math.log10(1 + Math.max(0, comments));
  const fresh = ageDays <= 90 ? 1.5 : ageDays <= 365 ? 1.2 : 1;
  return Math.round(w * fresh * 10) / 10;
}

async function redditDirect(topic: string): Promise<Signal[]> {
  const q = encodeURIComponent(topic);
  const urls = [`https://www.reddit.com/search.json?q=${q}&sort=relevance&t=year&limit=25&raw_json=1`];
  if (PLACE.test(topic)) urls.push(`https://www.reddit.com/r/gurgaon/search.json?q=${q}&restrict_sr=1&sort=top&t=year&limit=25&raw_json=1`);
  const out: Signal[] = [];
  let failed = 0;
  let lastErr = '';
  for (const u of urls) {
    try {
      const j = (await trendDeps.fetchJson(u)) as { data?: { children?: RedditChild[] } };
      for (const c of j.data?.children ?? []) {
        const d = c.data;
        if (!d?.title || d.over_18) continue;
        const age = d.created_utc ? Math.max(0, (trendDeps.now() - d.created_utc * 1000) / DAY) : 365;
        const body = clip((d.selftext ?? '').replace(/\s+/g, ' ').trim(), 300);
        out.push({ source: 'reddit', text: body ? `${d.title}. ${body}` : d.title, label: d.title, weight: redditWeight(d.score ?? 0, d.num_comments ?? 0, age), url: d.permalink ? `https://www.reddit.com${d.permalink}` : undefined });
      }
    } catch (e) {
      failed++;
      lastErr = (e as Error).message;
    }
  }
  if (failed === urls.length) throw new Error(lastErr || 'Reddit did not answer');
  const seen = new Set<string>();
  return out.filter((s) => (s.url && seen.has(s.url) ? false : (s.url && seen.add(s.url), true)));
}

/** Google's results for a search limited to one site: how Quora is read (it has no free API), and Reddit when it blocks us. */
async function viaGoogle(provider: SerpProvider, host: string, source: 'reddit' | 'quora', topic: string): Promise<Signal[]> {
  const m = config.competitors.market;
  const res = await provider.getSearchResults({ keyword: `site:${host} ${topic}`, target: { country: m.country, language: m.language, ...(m.location ? { location: m.location } : {}) }, depth: 10 });
  return res.results
    .filter((r) => r.domain.replace(/^www\./, '').endsWith(host))
    .slice(0, 10)
    .map((r) => ({ source, text: r.snippet ? `${r.title}. ${clip(r.snippet, 250)}` : r.title, label: r.title.replace(/\s*[-|]\s*(Reddit|Quora).*$/i, '').replace(/^r\/\w+\s*[-:]\s*/i, ''), weight: r.position <= 3 ? 2 : 1.5, url: r.url }));
}

/** Gathers the three sources for a topic. A source that fails does not stop the others; it says why in its report. */
export async function gather(topic: string, domain?: string): Promise<Gathered> {
  const report: Record<Source, SourceReport> = {
    google: { ok: false, count: 0, via: null, note: null },
    suggest: { ok: false, count: 0, via: null, note: null },
    reddit: { ok: false, count: 0, via: null, note: null },
    quora: { ok: false, count: 0, via: null, note: null },
  };
  const signals: Signal[] = [];
  const titles: string[] = [];
  let ownRank: Gathered['ownRank'] = null;
  const provider = trendDeps.serp();
  const cands = new Map<string, Candidate>();

  const google = async () => {
    try {
      const snap = await trendDeps.googleTop({ keyword: topic, depth: 10, domain });
      const rs = snap.results as { position: number; title: string; url: string; domain: string; snippet: string | null }[];
      for (const r of rs.slice(0, 10)) {
        const w = r.position <= 3 ? 3 : 2;
        signals.push({ source: 'google', text: r.snippet ? `${r.title}. ${r.snippet}` : r.title, label: r.title, weight: w, url: r.url });
        titles.push(r.title);
      }
      const fs = snap.featuredSnippet as { title?: string; text?: string | null } | null;
      if (fs?.title) signals.push({ source: 'google', text: `${fs.title}. ${fs.text ?? ''}`, label: fs.title, weight: 3 });
      for (const q of (snap.relatedQuestions ?? []) as string[]) signals.push({ source: 'google', text: q, label: q, weight: 3 });
      ((snap.relatedSearches ?? []) as string[]).forEach((q, i) => {
        signals.push({ source: 'google', text: q, label: q, weight: 2 });
        addSighting(cands, q, 'google', i, 1.5);
      });
      ownRank = (snap.ownRank as Gathered['ownRank']) ?? null;
      const n = signals.filter((s) => s.source === 'google').length;
      report.google = { ok: n > 0, count: n, via: `Google top ${rs.length} (${snap.source})`, note: n ? null : 'Google gave no results for this search.', snapshotId: snap.id };
    } catch (e) {
      report.google = { ok: false, count: 0, via: null, note: (e as Error).message.slice(0, 200) };
    }
  };

  const suggest = async () => {
    try {
      const mine = new Map<string, Candidate>();
      const r = await expandSuggest(topic, mine);
      const top = [...mine.values()].sort((a, b) => b.weight - a.weight).slice(0, 30);
      for (const c of top) {
        signals.push({ source: 'suggest', text: c.keyword, label: c.keyword, weight: 1.5 });
        addSighting(cands, c.keyword, 'suggest', 0, c.weight);
      }
      report.suggest = { ok: top.length > 0, count: top.length, via: "Google's search box (autocomplete)", note: top.length ? null : r.failed ? "Google's search box did not answer." : 'Google offered no completions for this search.' };
    } catch (e) {
      report.suggest.note = (e as Error).message.slice(0, 200);
    }
  };

  const reddit = async () => {
    try {
      const s = await redditDirect(topic);
      signals.push(...s);
      report.reddit = { ok: s.length > 0, count: s.length, via: "Reddit's own search", note: s.length ? null : 'Reddit had no threads for this search.' };
      return;
    } catch (e) {
      report.reddit.note = `Reddit refused or did not answer (${(e as Error).message.slice(0, 80)}).`;
    }
    if (!provider) return;
    try {
      const s = await viaGoogle(provider, 'reddit.com', 'reddit', topic);
      signals.push(...s);
      report.reddit = { ok: s.length > 0, count: s.length, via: 'Google results for site:reddit.com', note: `${report.reddit.note} Read through Google instead: titles and snippets only, no vote counts.` };
    } catch (e) {
      report.reddit.note = `${report.reddit.note} Google could not stand in either: ${(e as Error).message.slice(0, 100)}`;
    }
  };

  const quora = async () => {
    if (!provider) {
      report.quora.note = 'Quora can only be read through Google results, and no Google results service is set up.';
      return;
    }
    try {
      const s = await viaGoogle(provider, 'quora.com', 'quora', topic);
      signals.push(...s);
      report.quora = { ok: s.length > 0, count: s.length, via: 'Google results for site:quora.com', note: s.length ? 'Question titles and snippets only; Quora has no free way to read the answers.' : 'No Quora questions came up for this search.' };
    } catch (e) {
      report.quora.note = (e as Error).message.slice(0, 200);
    }
  };

  await Promise.all([google(), suggest(), reddit(), quora()]);
  return { signals, titles, report, ownRank, phrases: [...cands.values()] };
}
