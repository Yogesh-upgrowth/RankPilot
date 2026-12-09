import { config } from '../../../config';
import { AppError } from '../../../shared/errors';
import type { Availability, BacklinkSummary, BrandMentions, CompetitorBacklinks, DomainAuthority, OffPageProvider } from '../../scraper/scorers/offPage';
import { getDomain } from 'tldts';
import { SeoLoop } from '../../seo-loop/models';
import { BacklinkDomain, BacklinkLink, BacklinkRun, BacklinkSettings, DomainRank, type BacklinkSource } from '../models';

// ------------------------------------------------------------------------------------------------ domains
/** "https://www.HomzRealtor.com/x" or "blog.example.co.uk" -> the registrable domain; null when it is not a domain. */
export function toDomain(input: string | null | undefined): string | null {
  if (!input) return null;
  let host = input.trim().toLowerCase();
  if (!host) return null;
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(host) ? host : `https://${host}`).hostname;
  } catch {
    return null;
  }
  host = host.replace(/^www\./, '').replace(/\.$/, '');
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) return null;
  // The public suffix list (ICANN part, as Common Crawl uses it): x.gov.in and y.gov.in stay two sites. A host that
  // is itself a suffix (gov.in) is kept as it is.
  return getDomain(host) ?? host;
}

/** Common Crawl writes domains reversed: com.homzrealtor <-> homzrealtor.com */
export const reverseDomain = (d: string) => d.split('.').reverse().join('.');

// ------------------------------------------------------------------------------------------------ settings
export async function getTargets(): Promise<{ ours: string[]; competitors: string[] }> {
  const s = (await BacklinkSettings.findOne({ key: 'targets' }).lean()) as { ours?: string[]; competitors?: string[] } | null;
  let ours = s?.ours ?? [];
  if (!ours.length) {
    const loops = (await SeoLoop.find({}, { siteUrl: 1 }).lean()) as unknown as { siteUrl: string }[];
    ours = [...new Set(loops.map((l) => toDomain(l.siteUrl)).filter((d): d is string => !!d))];
  }
  return { ours, competitors: s?.competitors ?? [] };
}

export async function setTargets(body: { ours?: string[]; competitors?: string[] }) {
  const clean = (l?: string[]) => (l === undefined ? undefined : [...new Set(l.map(toDomain).filter((d): d is string => !!d))].slice(0, 25));
  const ours = clean(body.ours);
  const competitors = clean(body.competitors);
  await BacklinkSettings.updateOne({ key: 'targets' }, { $set: { ...(ours ? { ours } : {}), ...(competitors ? { competitors } : {}), updatedAt: new Date() } }, { upsert: true });
  return getTargets();
}

// ------------------------------------------------------------------------------------------------ storing
export async function saveDomains(target: string, source: BacklinkSource, rows: { refDomain: string; linkingPages?: number | null }[], release: string | null = null): Promise<number> {
  const now = new Date();
  const ops = rows
    .filter((r) => r.refDomain && r.refDomain !== target)
    .map((r) => ({
      updateOne: {
        filter: { target, source, refDomain: r.refDomain },
        update: { $set: { lastSeen: now, release, ...(r.linkingPages !== undefined && r.linkingPages !== null ? { linkingPages: r.linkingPages } : {}) }, $setOnInsert: { firstSeen: now } },
        upsert: true,
      },
    }));
  for (let i = 0; i < ops.length; i += 1000) await BacklinkDomain.bulkWrite(ops.slice(i, i + 1000), { ordered: false });
  return ops.length;
}

export async function saveLinks(target: string, source: BacklinkSource, rows: { sourceUrl: string; targetUrl?: string | null; anchor?: string | null }[]): Promise<number> {
  const now = new Date();
  const ops = [];
  for (const r of rows) {
    const refDomain = toDomain(r.sourceUrl);
    if (!refDomain || refDomain === target || !/^https?:\/\//i.test(r.sourceUrl)) continue;
    ops.push({
      updateOne: {
        filter: { target, sourceUrl: r.sourceUrl.slice(0, 2000), targetUrl: r.targetUrl?.slice(0, 2000) ?? null },
        update: { $set: { lastSeen: now, refDomain, ...(r.anchor ? { anchor: r.anchor.slice(0, 300) } : {}) }, $addToSet: { sources: source }, $setOnInsert: { firstSeen: now, status: 'unverified' } },
        upsert: true,
      },
    });
  }
  for (let i = 0; i < ops.length; i += 1000) await BacklinkLink.bulkWrite(ops.slice(i, i + 1000), { ordered: false });
  return ops.length;
}

export async function logRun(source: string, target: string | null, counts: Record<string, number>, note: string | null = null, error: string | null = null) {
  await BacklinkRun.create({ source, target, counts, note, error }).catch(() => undefined);
}

// ------------------------------------------------------------------------------------------------ reading
/** Distinct referring domains of a target over every source (page-level links included). */
export async function referringDomains(target: string): Promise<Set<string>> {
  const [a, b] = await Promise.all([BacklinkDomain.distinct('refDomain', { target }), BacklinkLink.distinct('refDomain', { target, status: { $ne: 'gone' } })]);
  return new Set([...(a as string[]), ...(b as string[])]);
}

/** 0-100 from a harmonic-centrality position: the best-connected domain scores 100, the least connected about 0. */
export function authorityScore(pos: number | null | undefined, total: number | null | undefined): number | null {
  if (!pos || !total || total < 2) return null;
  return Math.max(0, Math.min(100, Math.round(100 * (1 - Math.log10(pos) / Math.log10(total)))));
}

export async function summary(domainInput: string) {
  const domain = toDomain(domainInput);
  if (!domain) throw new AppError(400, 'BAD_DOMAIN', 'Give a domain such as homzrealtor.com');
  const [refs, bySource, links, rank, runs] = await Promise.all([
    referringDomains(domain),
    BacklinkDomain.aggregate([{ $match: { target: domain } }, { $group: { _id: '$source', n: { $sum: 1 } } }]),
    BacklinkLink.aggregate([{ $match: { target: domain } }, { $group: { _id: '$status', n: { $sum: 1 } } }]),
    DomainRank.findOne({ domain }).lean(),
    BacklinkRun.find({ target: { $in: [domain, null] } }).sort({ at: -1 }).limit(10).lean(),
  ]);
  const linkCounts = Object.fromEntries((links as { _id: string; n: number }[]).map((l) => [l._id, l.n]));
  const r = rank as { harmonicPos?: number; totalDomains?: number; prPos?: number; release?: string } | null;
  return {
    domain,
    referringDomains: refs.size,
    referringDomainsBySource: Object.fromEntries((bySource as { _id: string; n: number }[]).map((s) => [s._id, s.n])),
    links: { total: Object.values(linkCounts).reduce((a, b) => a + b, 0), ...linkCounts },
    authority: r ? { score: authorityScore(r.harmonicPos, r.totalDomains), harmonicPos: r.harmonicPos ?? null, pageRankPos: r.prPos ?? null, of: r.totalDomains ?? null, release: r.release ?? null, metric: 'Common Crawl harmonic centrality, 0-100' } : null,
    recentRuns: runs,
  };
}

/**
 * Sites whose links to the competitors come from search, app stores, hosting or a profile anyone can make, not from a
 * person who could be asked for one. The gap list leaves them out (and names them) unless asked for them.
 */
export const PLATFORMS: ReadonlySet<string> = new Set([
  'google.com', 'google.co.in', 'youtube.com', 'bing.com', 'yahoo.com', 'duckduckgo.com', 'apple.com', 'microsoft.com',
  'amazon.com', 'amazon.in', 'amazonaws.com', 'cloudfront.net', 'googleusercontent.com', 'akamaized.net', 'azurewebsites.net',
  'facebook.com', 'instagram.com', 'whatsapp.com', 'twitter.com', 'x.com', 't.co', 'linkedin.com', 'pinterest.com',
  'wikipedia.org', 'wikimedia.org', 'github.com', 'github.io', 'blogspot.com', 'wordpress.com', 'cloudflare.com',
]);

/**
 * Sites that link to at least `min` competitors and not to us: the most likely to link to us too. Ranked by how many
 * competitors they link to, then by their own authority.
 */
export async function linkGap(opts: { ours?: string; competitors?: string[]; min?: number; limit?: number; platforms?: boolean } = {}) {
  const t = await getTargets();
  const ours = toDomain(opts.ours) ?? t.ours[0];
  const competitors = (opts.competitors?.length ? opts.competitors.map(toDomain).filter((d): d is string => !!d) : t.competitors).filter((c) => c !== ours);
  if (!ours) throw new AppError(400, 'NO_TARGET', 'Which site is ours? Set it in the backlinks settings (or set up the closed loop).');
  if (competitors.length < 1) throw new AppError(400, 'NO_COMPETITORS', 'Add competitor domains in the backlinks settings first.');
  const min = Math.max(1, Math.min(opts.min ?? (competitors.length >= 2 ? 2 : 1), competitors.length));
  const limit = Math.max(1, Math.min(opts.limit ?? 100, 1000));
  const mine = await referringDomains(ours);
  const rows = (await BacklinkDomain.aggregate([
    { $match: { target: { $in: competitors } } },
    { $group: { _id: '$refDomain', competitors: { $addToSet: '$target' }, sources: { $addToSet: '$source' } } },
    { $match: { [`competitors.${min - 1}`]: { $exists: true } } },
  ])) as { _id: string; competitors: string[]; sources: string[] }[];
  const notOurs = rows.filter((r) => !mine.has(r._id) && r._id !== ours && !competitors.includes(r._id));
  const open = opts.platforms ? notOurs : notOurs.filter((r) => !PLATFORMS.has(r._id));
  const platformsSkipped = opts.platforms ? [] : notOurs.filter((r) => PLATFORMS.has(r._id)).map((r) => r._id).sort();
  const ranks = new Map(((await DomainRank.find({ domain: { $in: open.map((r) => r._id) } }).lean()) as unknown as { domain: string; harmonicPos: number | null; totalDomains: number | null }[]).map((d) => [d.domain, d]));
  const list = open
    .map((r) => {
      const k = ranks.get(r._id);
      return { domain: r._id, linksTo: r.competitors.sort(), competitorCount: r.competitors.length, authority: authorityScore(k?.harmonicPos, k?.totalDomains), harmonicPos: k?.harmonicPos ?? null, sources: r.sources.sort() };
    })
    .sort((a, b) => b.competitorCount - a.competitorCount || (a.harmonicPos ?? Infinity) - (b.harmonicPos ?? Infinity) || a.domain.localeCompare(b.domain));
  return { ours, competitors, min, total: list.length, opportunities: list.slice(0, limit), platformsSkipped, note: list.length ? null : 'No data yet: import competitor links (Common Crawl job or a CSV export) first.' };
}

// ------------------------------------------------------------------------------------------------ OffPageProvider
/** The free sources behind the existing off-page contract. Missing data is `available: false`, never zero. */
export class FreeOffPageProvider implements OffPageProvider {
  readonly name = 'free';
  private stamp = () => new Date().toISOString();

  async getBacklinkSummary(url: string): Promise<Availability<BacklinkSummary>> {
    const domain = toDomain(url);
    if (!domain) return { available: false, reason: 'Not a domain' };
    const refs = await referringDomains(domain);
    const pages = await BacklinkLink.countDocuments({ target: domain, status: { $ne: 'gone' } });
    if (!refs.size && !pages) return { available: false, reason: 'No backlink data for this domain yet (Bing Webmaster sync, CSV import or the Common Crawl job)' };
    return { available: true, data: { backlinkCount: pages, referringDomains: refs.size }, source: 'free: bing, gsc/csv, commoncrawl', fetchedAt: this.stamp() };
  }

  async getDomainAuthority(domainInput: string): Promise<Availability<DomainAuthority>> {
    const domain = toDomain(domainInput);
    const r = domain ? ((await DomainRank.findOne({ domain }).lean()) as { harmonicPos?: number; totalDomains?: number; updatedAt?: Date } | null) : null;
    const score = authorityScore(r?.harmonicPos, r?.totalDomains);
    if (score === null) return { available: false, reason: 'Not in the imported Common Crawl web graph' };
    return { available: true, data: { metric: 'commoncrawl_harmonic_0_100', value: score }, source: 'commoncrawl', fetchedAt: (r?.updatedAt ?? new Date()).toISOString() };
  }

  async getBrandMentions(): Promise<Availability<BrandMentions>> {
    return { available: false, reason: 'No free source for brand mentions' };
  }

  async getCompetitorBacklinks(domainInput: string, competitors: string[]): Promise<Availability<CompetitorBacklinks[]>> {
    const ours = toDomain(domainInput);
    if (!ours) return { available: false, reason: 'Not a domain' };
    const mine = await referringDomains(ours);
    const out: CompetitorBacklinks[] = [];
    for (const c of competitors.map(toDomain).filter((d): d is string => !!d)) {
      const refs = await referringDomains(c);
      if (!refs.size) continue;
      out.push({ competitorDomain: c, backlinkCount: await BacklinkLink.countDocuments({ target: c }), referringDomains: refs.size, sharedReferringDomains: [...refs].filter((d) => mine.has(d)).length });
    }
    if (!out.length) return { available: false, reason: 'No competitor backlink data yet' };
    return { available: true, data: out, source: 'free: commoncrawl, csv', fetchedAt: this.stamp() };
  }
}

export const backlinkSourcesConfigured = () => ({ bing: Boolean(config.backlinks.bingKey) });
