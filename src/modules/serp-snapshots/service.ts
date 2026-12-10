import { config } from '../../config';
import { AppError, NotFoundError, ServiceUnavailableError } from '../../shared/errors';
import { competitorSerpStatus } from '../competitor-benchmark/services/serpSource';
import { FreeSerpChain } from '../seo-research/providers/freeSerp';
import type { SerpProvider } from '../seo-research/providers/interfaces';
import { SerpSnapshot, type LeanDoc } from './models';
import type { SerpResearchResult } from '../seo-research/types';

export const MAX_DEPTH = 50;
export const DEFAULT_DEPTH = 50;

export const keywordKey = (k: string) => k.toLowerCase().replace(/\s+/g, ' ').trim();
const bare = (host: string) => host.toLowerCase().replace(/^www\./, '');

/** Where the given domain ranks in the results (its best page), or null when it is not among them. */
export function ownRank(results: { position: number; url: string; domain: string }[], domain?: string | null) {
  if (!domain) return null;
  const d = bare(domain.replace(/^https?:\/\//i, '').replace(/\/.*$/, ''));
  const hit = [...results].sort((a, b) => a.position - b.position).find((r) => bare(r.domain) === d || bare(r.domain).endsWith(`.${d}`));
  return { domain: d, position: hit ? hit.position : null, url: hit ? hit.url : null };
}

/** Turns a provider's answer into the stored document, and says in words when fewer results came back than asked for. */
export function toSnapshot(res: SerpResearchResult, requested: number, domain?: string | null) {
  const results = res.results.map((r) => ({ position: r.position, title: r.title, url: r.url, domain: r.domain, snippet: r.snippet }));
  const returned = results.length;
  const note =
    returned >= requested
      ? null
      : `Asked for ${requested} results but ${res.source} gave ${returned}. Only Serper returns more than about 10 in one search; the other services stop at the first page.`;
  return {
    keyword: res.keyword,
    keywordKey: keywordKey(res.keyword),
    country: res.country,
    language: res.language,
    location: res.location,
    requested,
    returned,
    source: res.source,
    searchEngine: res.searchEngine,
    results,
    featuredSnippet: res.featuredSnippet,
    relatedQuestions: res.relatedQuestions,
    relatedSearches: res.relatedSearches,
    serpFeatures: res.serpFeatures,
    ownRank: ownRank(results, domain),
    note,
    retrievedAt: new Date(res.retrievedAt),
  };
}

/** Replaceable in tests. */
export const snapshotDeps: { provider: () => SerpProvider | null } = {
  provider: () => {
    const s = competitorSerpStatus();
    if (!s.configured || s.provider !== 'free') return null;
    return new FreeSerpChain();
  },
};

export interface CaptureInput {
  keyword: string;
  depth?: number;
  /** the site whose rank to note, e.g. homzrealtor.com */
  domain?: string;
}

export async function captureSnapshot(input: CaptureInput) {
  const keyword = input.keyword.trim();
  if (keyword.length < 2) throw new AppError(400, 'VALIDATION_ERROR', 'Give a search to look up.');
  const depth = Math.max(10, Math.min(MAX_DEPTH, input.depth ?? DEFAULT_DEPTH));
  const provider = snapshotDeps.provider();
  if (!provider) {
    throw new ServiceUnavailableError(`Google results need a search service: ${competitorSerpStatus().reason ?? 'set SERPER_API_KEY or SERPAPI_API_KEY (docs/free-stack.md).'}`);
  }
  const m = config.competitors.market;
  const res = await provider.getSearchResults({ keyword, target: { country: m.country, language: m.language, ...(m.location ? { location: m.location } : {}) }, depth, force: true });
  if (res.searchEngine !== 'google') throw new ServiceUnavailableError('Only Google results are saved; the service that answered is not Google.');
  const doc = toSnapshot(res, depth, input.domain);
  const saved = await SerpSnapshot.create(doc);
  return view(saved.toObject() as LeanDoc);
}

function view(d: LeanDoc): Record<string, any> & { id: string } {
  const { _id, ...rest } = d;
  return { id: String(_id), ...rest };
}

export async function listSnapshots(keyword?: string, limit = 50) {
  const q = keyword ? { keywordKey: keywordKey(keyword) } : {};
  const docs = await SerpSnapshot.find(q, { results: 0, featuredSnippet: 0, relatedQuestions: 0, relatedSearches: 0 }).sort({ retrievedAt: -1 }).limit(Math.max(1, Math.min(200, limit))).lean<LeanDoc[]>();
  return docs.map(view);
}

export async function getSnapshot(id: string) {
  const d = await SerpSnapshot.findById(id).lean<LeanDoc | null>();
  if (!d) throw new NotFoundError('Saved search');
  return view(d);
}

/** Who moved between the two newest snapshots of a search: new entries, drops out, and position changes. */
export async function whatChanged(keyword: string) {
  const [a, b] = await SerpSnapshot.find({ keywordKey: keywordKey(keyword) }).sort({ retrievedAt: -1 }).limit(2).lean<LeanDoc[]>();
  if (!a || !b) return { keyword, enough: false as const, message: 'Two saved searches are needed to compare. Save this one again later.' };
  const pos = (d: LeanDoc) => new Map<string, number>((d.results as { url: string; position: number }[]).map((r) => [r.url, r.position]));
  const now = pos(a);
  const before = pos(b);
  const moved = [...now].filter(([u, p]) => before.has(u) && before.get(u) !== p).map(([url, p]) => ({ url, from: before.get(url)!, to: p }));
  return {
    keyword,
    enough: true as const,
    from: b.retrievedAt,
    to: a.retrievedAt,
    entered: [...now].filter(([u]) => !before.has(u)).map(([url, position]) => ({ url, position })),
    left: [...before].filter(([u]) => !now.has(u)).map(([url, position]) => ({ url, position })),
    moved,
  };
}
