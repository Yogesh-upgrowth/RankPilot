import mongoose, { Schema, type Model } from 'mongoose';
import { config } from '../../../../config';
import { logger } from '../../../../shared/logger';
import type { LexiconEntry } from '../../types';
import type { SupplyRow } from '../types';
import { corridorOf, localityOf, sectorTokenOf } from './grammar';

/**
 * Supply from HomzRealtor's own public listings feed (the files its pages are built from: <feed>/<segment>/manifest.json
 * and its parts). This is data coming in from the site's own source; nothing is sent. Rows are reduced to the few
 * fields supply counting needs as each part arrives, and the reduced index is cached for a day, so a refresh never
 * holds the full 40 MB feed in memory or fetches it twice.
 */

type LeanDoc = Record<string, any> & { _id: mongoose.Types.ObjectId };

const snapshotSchema = new Schema(
  {
    key: { type: String, required: true, unique: true },
    builtAt: { type: Date, required: true },
    rows: { type: Schema.Types.Mixed, default: [] },
    note: { type: String, default: null },
  },
  { versionKey: false, minimize: false },
);
const SupplySnapshot: Model<LeanDoc> = (mongoose.models.SupplySnapshot as Model<LeanDoc>) || (mongoose.model('SupplySnapshot', snapshotSchema, 'rp_supply_snapshots') as unknown as Model<LeanDoc>);

/** Replaceable in tests so nothing contacts the network. */
export const feedDeps = {
  fetch: (url: string, init: RequestInit) => fetch(url, init),
  maxBytesPerPart: 25_000_000,
  concurrency: 4,
  /** reuse a reduced snapshot this long */
  cacheMs: 20 * 3600_000,
};

async function getJson<T>(url: string): Promise<T> {
  let last: unknown;
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      const res = await feedDeps.fetch(url, { headers: { accept: 'application/json', 'user-agent': 'RankPilotBot/1.0 (supply)' }, signal: AbortSignal.timeout(45_000) });
      if (!res.ok) throw Object.assign(new Error(`feed answered ${res.status}`), { status: res.status });
      const text = await res.text();
      if (text.length > feedDeps.maxBytesPerPart) throw new Error('feed part too large');
      return JSON.parse(text) as T;
    } catch (e) {
      last = e;
      if ((e as { status?: number }).status && (e as { status: number }).status < 500) break;
      await new Promise((r) => setTimeout(r, 500 * attempt));
    }
  }
  throw last instanceof Error ? last : new Error('feed unreachable');
}

async function readSegment<T>(segment: string, each: (row: Record<string, any>) => T | null): Promise<T[]> {
  const base = config.discovery.homzFeedBase;
  const manifest = await getJson<{ parts?: number }>(`${base}/${segment}/manifest.json`);
  const parts = manifest.parts;
  if (typeof parts !== 'number' || parts < 1 || parts > 500) throw new Error(`bad manifest for ${segment}`);
  const out: T[][] = new Array(parts);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(feedDeps.concurrency, parts) }, async () => {
      for (;;) {
        const i = next++;
        if (i >= parts) return;
        const body = await getJson<{ results?: Record<string, any>[] }>(`${base}/${segment}/${i}.json`);
        out[i] = (body.results ?? []).map(each).filter((x): x is T => x !== null);
      }
    }),
  );
  return out.flat();
}

const furnishingOf = (p: Record<string, any>): string | null => {
  const read = (v: unknown) => {
    const t = String(v ?? '').toLowerCase().trim();
    if (!t) return null;
    if (/semi/.test(t)) return 'Semi-furnished';
    if (/unfurnished|not furnished/.test(t)) return 'Unfurnished';
    if (/furnished/.test(t)) return 'Furnished';
    return null;
  };
  const direct = read(p.furnishing);
  if (direct) return direct;
  const spec = ((p.specifications ?? []) as { heading?: string; value?: string }[]).find((s) => /furnish/i.test(s?.heading ?? ''));
  return read(spec?.value);
};

const toRow = (rent: boolean) => (p: Record<string, any>): SupplyRow | null => {
  if (p.reclassified === 'residential-in-commercial') return null;
  const price = rent ? p.rentMonthly : p.priceValue;
  return {
    s: sectorTokenOf(p.location, p.title),
    c: corridorOf(p.location, p.title),
    l: localityOf(p.location, p.title),
    b: typeof p.bedrooms === 'number' ? p.bedrooms : null,
    p: typeof price === 'number' && Number.isFinite(price) && price > 0 ? price : null,
    st: typeof p.projectStatus === 'string' ? p.projectStatus : null,
    t: typeof p.propertyType === 'string' ? p.propertyType : null,
    f: rent ? furnishingOf(p) : null,
  };
};

const pack = (r: SupplyRow) => [r.s, r.c, r.l, r.b, r.p, r.st, r.t, r.f];
const unpack = (a: unknown[]): SupplyRow => ({ s: a[0] as string | null, c: a[1] as string | null, l: a[2] as string | null, b: a[3] as number | null, p: a[4] as number | null, st: a[5] as string | null, t: a[6] as string | null, f: a[7] as string | null });

/** Gurgaon sale or rent listings, reduced for counting (cached for a day). */
export async function loadSupply(category: 'sale' | 'rent'): Promise<SupplyRow[]> {
  const segment = category === 'sale' ? 'ggnSaleProperties' : 'ggnRentProperties';
  const key = `homzrealtor:${segment}`;
  const hit = (await SupplySnapshot.findOne({ key }).lean().catch(() => null)) as LeanDoc | null;
  if (hit && Date.now() - new Date(hit.builtAt).getTime() < feedDeps.cacheMs) return (hit.rows as unknown[][]).map(unpack);
  const rows = await readSegment(segment, toRow(category === 'rent'));
  await SupplySnapshot.updateOne({ key }, { $set: { builtAt: new Date(), rows: rows.map(pack), note: `${rows.length} listings` } }, { upsert: true }).catch((err) => logger.warn({ err: (err as Error).message }, 'supply snapshot not cached'));
  return rows;
}

const slugify = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 80);
const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Gurgaon project names from the projects feed, as lexicon entries (a query naming a project is about that project). */
export async function loadProjects(): Promise<LexiconEntry[]> {
  const key = 'homzrealtor:ggnResidentialProjects';
  const hit = (await SupplySnapshot.findOne({ key }).lean().catch(() => null)) as LeanDoc | null;
  let names: string[];
  if (hit && Date.now() - new Date(hit.builtAt).getTime() < 7 * feedDeps.cacheMs) names = hit.rows as string[];
  else {
    names = await readSegment('ggnResidentialProjects', (p) => (typeof p.projectTitle === 'string' ? p.projectTitle.trim() : null));
    names = [...new Set(names.filter((n) => n.length >= 4 && n.length <= 60))].slice(0, 4000);
    await SupplySnapshot.updateOne({ key }, { $set: { builtAt: new Date(), rows: names, note: `${names.length} projects` } }, { upsert: true }).catch(() => undefined);
  }
  return names
    .map((label) => {
      const folded = label.toLowerCase().normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^a-z0-9\s]+/g, ' ').replace(/\s+/g, ' ').trim();
      // one-word names ("Elan", "Vatika") are too ambiguous to recognise in a query on their own
      if (folded.split(' ').length < 2) return null;
      return { kind: 'project' as const, slug: slugify(label), label, match: new RegExp(`\\b${escape(folded).replace(/ /g, '\\s+')}\\b`) };
    })
    .filter((x): x is NonNullable<typeof x> => x !== null);
}
