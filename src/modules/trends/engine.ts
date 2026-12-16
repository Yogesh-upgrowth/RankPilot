/**
 * Trends, the pure part: what the three sources (Google's top results, Reddit, Quora) say people want, turned into tags
 * (a sector, a developer, a kind of property, a worry such as possession or price), and the pages of the site that
 * those tags point at. No network and no AI here, so every tag can be traced to the words it came from.
 */

/** google = Google's top results and related searches; suggest = what Google's search box completes; reddit; quora */
export type Source = 'google' | 'suggest' | 'reddit' | 'quora';
export const SOURCES: Source[] = ['google', 'suggest', 'reddit', 'quora'];
const emptyMentions = (): Record<Source, number> => ({ google: 0, suggest: 0, reddit: 0, quora: 0 });
export type PageKind = 'sector' | 'developer' | 'project' | 'listing' | 'status' | 'blog' | 'other';
export type TagKind = 'sector' | 'developer' | 'property' | 'topic' | 'place';

/** One piece of text from a source: a result title, a question, a thread title. `weight` is how much it counts. */
export interface Signal {
  source: Source;
  text: string;
  weight: number;
  /** a short form for showing as evidence */
  label?: string;
  url?: string;
}

/** A phrase people search for, how strongly the sources show it, and its monthly searches when a source has them. */
export interface SearchPhrase {
  keyword: string;
  /** monthly searches (Google's own figure, or an estimate - see kind); null when no source has one */
  volume: number | null;
  kind: 'measured' | 'range' | 'estimate' | 'none';
  /** where the figure came from (Google Ads API, an upload, ...), or null */
  volumeSource: string | null;
  from: Source[];
  /** the ranking score: how often and how high the sources show it, raised by its searches */
  score: number;
}

export interface Tag {
  key: string;
  label: string;
  kind: TagKind;
  score: number;
  mentions: Record<Source, number>;
  /** how many of the sources mention it */
  sources: number;
  examples: { source: Source; text: string; url?: string }[];
  /** true when it is the search itself (the sector that was searched), which is context, not a trend */
  own: boolean;
}

// ------------------------------------------------------------------ page kinds

const lastSegs = (url: string): string[] => {
  let p: string;
  try {
    p = new URL(url).pathname;
  } catch {
    p = url;
  }
  return p.toLowerCase().split('/').filter(Boolean);
};

/** What kind of page an address is, from the way homzrealtor.com builds its addresses. */
export function pageKind(url: string): PageKind {
  const s = lastSegs(url);
  if (!s.length || s.includes('page')) return 'other';
  const first = s[0]!;
  if (first === 'developer' || first === 'developers' || first === 'builder') return s.length === 2 ? 'developer' : 'other';
  if (first === 'blog' || first === 'guides' || first === 'news') return 'blog';
  if (s.includes('sectors') || s.some((x) => /^sector-\d+[a-z]?$/.test(x))) return s.length <= 4 ? 'sector' : 'other';
  if (first === 'project-listing') {
    if (s.includes('status') || s.includes('corridors') || s.includes('corridor')) return 'status';
    return s.length === 3 ? 'project' : 'other';
  }
  if (['buy-property', 'rent-property', 'commercial', 'pg-property'].includes(first)) return s.length === 3 ? 'listing' : 'other';
  return 'other';
}

export const KIND_LABEL: Record<PageKind, string> = { sector: 'Sector pages', developer: 'Developer pages', project: 'Project pages', listing: 'Listing pages', status: 'Status pages', blog: 'Blog pages', other: 'Other pages' };

// ------------------------------------------------------------------ tag dictionaries

/** Developers to look for. Developers found on the site's own developer pages are added to this list at run time. */
export const KNOWN_DEVELOPERS = [
  'DLF', 'M3M', 'Godrej', 'Emaar', 'Sobha', 'Signature Global', 'Tata', 'Adani', 'Smartworld', 'Ireo', 'Vatika', 'Ansal', 'Puri', 'Bestech', 'Experion', 'Conscient', 'Elan', 'BPTP', 'Central Park', 'Mahindra', 'Birla', 'Whiteland', 'Trump', 'ATS', 'Raheja', 'Paras', 'Orris', 'Shapoorji', 'Max Estates', 'Krisumi', 'Hero Homes', 'Unitech', 'Ambience', 'Suncity', 'Pioneer', 'Tulip', 'ROF', 'Spaze', 'Silverglades', 'Sare', 'Ashiana', 'Pyramid', 'Sunrise', 'Imperia', 'Anant Raj', 'Eldeco', 'Prestige', 'Brigade', 'Oberoi', 'Lodha', 'Hiranandani', 'AIPL', 'Rustomjee', 'Microtek', 'Bharat City', 'TARC', 'Alpha Corp',
];

const PROPERTY: [string, RegExp][] = [
  ['1 BHK', /\b1\s*-?\s*bhk\b/i], ['2 BHK', /\b2\s*-?\s*bhk\b/i], ['3 BHK', /\b3\s*-?\s*bhk\b/i], ['4 BHK', /\b4\s*-?\s*bhk\b/i], ['5 BHK', /\b5\s*-?\s*bhk\b/i],
  ['Apartments', /\b(apartments?|flats?)\b/i], ['Villas', /\b(villas?|independent house)\b/i], ['Plots', /\bplots?\b/i], ['Builder floors', /\bbuilder floors?\b/i],
  ['Penthouse', /\bpenthouses?\b/i], ['Studio', /\bstudio\b/i], ['Commercial', /\b(commercial|office space|retail|shops?)\b/i], ['Luxury', /\b(luxury|ultra[- ]?luxury|premium)\b/i],
  ['Affordable', /\b(affordable|budget|low[- ]cost)\b/i], ['Ready to move', /\bready[- ]to[- ]move\b/i], ['Under construction', /\bunder[- ]construction\b/i],
  ['New launch', /\b(new launch(?:es)?|pre[- ]?launch)\b/i], ['Resale', /\bresale\b/i], ['Rental', /\b(rent|rental|renting|lease)\b/i], ['Co-living / PG', /\b(pg|co[- ]?living|paying guest)\b/i],
];

const TOPIC: [string, RegExp][] = [
  ['Price and rates', /\b(price|prices|pricing|rate|rates|cost|per sq\.? ?ft|psf|budget)\b/i],
  ['Possession and delays', /\b(possession|delivery|delay|delayed|handover|on time)\b/i],
  ['RERA and legal', /\b(rera|legal|approval|oc\b|occupation certificate|registry|title)\b/i],
  ['Investment and returns', /\b(invest|investment|roi|returns?|appreciation|rental yield|yield)\b/i],
  ['Connectivity and metro', /\b(connectivity|metro|expressway|commute|airport|highway)\b/i],
  ['Schools and hospitals', /\b(school|schools|hospital|hospitals|college)\b/i],
  ['Amenities and society', /\b(amenities|clubhouse|society|gated|swimming pool|gym)\b/i],
  ['Safety and area quality', /\b(safe|safety|crime|pollution|aqi|waterlogging|water logging|traffic)\b/i],
  ['Water and power supply', /\b(water supply|water shortage|power cut|electricity|borewell)\b/i],
  ['Maintenance and builder trust', /\b(maintenance|builder reputation|trust|scam|fraud|complaint)\b/i],
  ['Home loan and payment plans', /\b(home loan|loan|emi|payment plan|subvention)\b/i],
  ['Floor plan and size', /\b(floor plan|layout|carpet area|super area|sq\.? ?ft|size|vastu)\b/i],
];

const PLACE: [string, RegExp][] = [
  ['Golf Course Road', /\bgolf course road\b/i], ['Golf Course Extension', /\bgolf course ext(?:ension)?\b/i], ['Dwarka Expressway', /\bdwarka expressway\b/i], ['Southern Peripheral Road', /\b(spr|southern peripheral road)\b/i],
  ['Sohna Road', /\bsohna\b/i], ['New Gurgaon', /\bnew gurgaon\b/i], ['MG Road', /\bmg road\b/i], ['NH-48', /\b(nh[- ]?48|nh8|delhi[- ]jaipur highway)\b/i], ['Cyber City', /\bcyber ?city\b/i], ['Udyog Vihar', /\budyog vihar\b/i],
  ['DLF Phases', /\bdlf phase\b/i], ['Manesar', /\bmanesar\b/i], ['Gurugram', /\b(gurgaon|gurugram)\b/i],
];

export const slugify = (s: string): string => s.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const developerRe = (name: string): RegExp => new RegExp(`(?:^|[^a-z0-9])${esc(name.toLowerCase()).replace(/\s+/g, '[\\s-]*')}(?:$|[^a-z0-9])`, 'i');

const SECTOR_RE = /\bsector[\s-]*(\d{1,3}[a-z]?)\b/gi;

/** "Sector 56" and every other sector named in a text, once each. */
export function sectorsIn(text: string): string[] {
  const out = new Set<string>();
  for (const m of text.matchAll(SECTOR_RE)) out.add(`Sector ${m[1]!.toUpperCase()}`);
  return [...out];
}

interface Found {
  key: string;
  label: string;
  kind: TagKind;
}

export interface TagOptions {
  /** developer names to add to KNOWN_DEVELOPERS (from the site's developer pages) */
  extraDevelopers?: string[];
  /** the search that was run; tags inside it are marked `own` */
  topic?: string;
}

function developerList(extra: string[] = []): { name: string; re: RegExp }[] {
  const seen = new Set<string>();
  const out: { name: string; re: RegExp }[] = [];
  for (const n of [...KNOWN_DEVELOPERS, ...extra]) {
    const k = slugify(n);
    if (!k || k.length < 2 || seen.has(k)) continue;
    seen.add(k);
    out.push({ name: n, re: developerRe(n) });
  }
  return out;
}

const tagsOf = (text: string, devs: { name: string; re: RegExp }[]): Found[] => {
  const found: Found[] = [];
  for (const s of sectorsIn(text)) found.push({ key: `sector:${slugify(s)}`, label: s, kind: 'sector' });
  for (const d of devs) if (d.re.test(text)) found.push({ key: `developer:${slugify(d.name)}`, label: d.name, kind: 'developer' });
  for (const [label, re] of PROPERTY) if (re.test(text)) found.push({ key: `property:${slugify(label)}`, label, kind: 'property' });
  for (const [label, re] of TOPIC) if (re.test(text)) found.push({ key: `topic:${slugify(label)}`, label, kind: 'topic' });
  for (const [label, re] of PLACE) if (re.test(text)) found.push({ key: `place:${slugify(label)}`, label, kind: 'place' });
  return found;
};

const QUESTION = /^(how|what|which|is|are|should|why|can|where|when|does|do|will|who)\b|\?\s*$/i;
const clean = (s: string) => s.replace(/https?:\/\/\S+/g, ' ').replace(/\s+/g, ' ').trim();
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1).trimEnd()}…` : s);

export interface TagResult {
  tags: Tag[];
  /** the searched topic's own tags, as context */
  context: Tag[];
  questions: { text: string; source: Source }[];
}

/**
 * Counts what each source mentions. A tag's score is the sum of the weights of the texts that mention it, raised when
 * more than one source mentions it (a thing people talk about on Reddit and that Google's top pages also carry is
 * stronger than one source alone).
 */
export function extractTags(signals: Signal[], opts: TagOptions = {}): TagResult {
  const devs = developerList(opts.extraDevelopers);
  const ownTags = tagsOf(opts.topic ?? '', devs);
  const own = new Set(ownTags.map((t) => t.key));
  const map = new Map<string, Tag & { _ex: { w: number; source: Source; text: string; url?: string }[] }>();
  const questions = new Map<string, { text: string; source: Source; w: number }>();
  for (const sg of signals) {
    const text = clean(sg.text);
    if (!text) continue;
    for (const f of tagsOf(text, devs)) {
      let t = map.get(f.key);
      if (!t) {
        t = { key: f.key, label: f.label, kind: f.kind, score: 0, mentions: emptyMentions(), sources: 0, examples: [], own: own.has(f.key), _ex: [] };
        map.set(f.key, t);
      }
      t.score += sg.weight;
      t.mentions[sg.source]++;
      t._ex.push({ w: sg.weight, source: sg.source, text: clip(clean(sg.label ?? sg.text), 140), url: sg.url });
    }
    const q = clean(sg.label ?? sg.text);
    if (q.length >= 15 && q.length <= 200 && QUESTION.test(q)) {
      const k = q.toLowerCase().replace(/[^a-z0-9 ]+/g, '').replace(/\s+/g, ' ');
      const prev = questions.get(k);
      if (!prev || prev.w < sg.weight) questions.set(k, { text: q, source: sg.source, w: sg.weight });
    }
  }
  // the searched topic's own tags are always context, even when no source text repeats them
  for (const f of ownTags) {
    if (!map.has(f.key)) map.set(f.key, { key: f.key, label: f.label, kind: f.kind, score: 0, mentions: emptyMentions(), sources: 0, examples: [], own: true, _ex: [] });
  }
  const all: Tag[] = [...map.values()].map((t) => {
    t.sources = SOURCES.filter((s) => t.mentions[s] > 0).length;
    t.score = Math.round(t.score * (1 + 0.5 * (t.sources - 1)) * 10) / 10;
    const seen = new Set<string>();
    t.examples = t._ex
      .sort((a, b) => b.w - a.w)
      .filter((e) => (seen.has(e.text) ? false : (seen.add(e.text), true)))
      .slice(0, 3)
      .map(({ source, text, url }) => ({ source, text, ...(url ? { url } : {}) }));
    const { _ex, ...rest } = t;
    void _ex;
    return rest;
  });
  all.sort((a, b) => b.score - a.score || b.sources - a.sources || a.label.localeCompare(b.label));
  return {
    tags: all.filter((t) => !t.own),
    context: all.filter((t) => t.own),
    questions: [...questions.values()].sort((a, b) => b.w - a.w).slice(0, 12).map(({ text, source }) => ({ text, source })),
  };
}

// ------------------------------------------------------------------ what the topic is about

/** The kind of page a search is about: a sector, a developer, or a project/property. */
export function topicKind(topic: string, extraDevelopers: string[] = []): PageKind {
  if (sectorsIn(topic).length) return 'sector';
  if (/\b(builder|developer)s?\b/i.test(topic) || developerList(extraDevelopers).some((d) => d.re.test(topic))) return 'developer';
  return 'project';
}

// ------------------------------------------------------------------ pages the tags point at

export interface InvPage {
  url: string;
  impressions: number;
  clicks: number;
}

export interface Target {
  url: string;
  kind: PageKind;
  /** the tags that point at this page, in words */
  why: string[];
  impressions: number;
  /** true when no tag matched and the page was only taken as the best of its kind */
  fallback: boolean;
  score: number;
}

export interface TargetGroup {
  kind: PageKind;
  label: string;
  /** a primary group is the kind the search is about; the others are offered but not chosen by default */
  primary: boolean;
  pages: Target[];
  note: string | null;
}

const hasSlug = (url: string, slug: string): boolean => new RegExp(`(?:^|[-/])${esc(slug)}(?:$|[-/])`).test(lastSegs(url).join('/'));

const MAX_PER_GROUP = 25;

/**
 * Which pages the tags point at. A sector tag points at the sector page of that sector, a developer tag at the page of
 * that developer, and a project or listing page is picked when its address names a tag's sector or developer. The kind
 * the search is about comes first and is selected by default; the other kinds that have matching tags are offered too.
 */
export function pickTargets(pages: InvPage[], result: TagResult, primary: PageKind, topN = 6): TargetGroup[] {
  const entities = [...result.context, ...result.tags.slice(0, 40)].filter((t) => t.kind === 'sector' || t.kind === 'developer');
  const pool = new Map<PageKind, InvPage[]>();
  for (const p of pages) {
    const k = pageKind(p.url);
    if (k === 'sector' || k === 'developer' || k === 'project' || k === 'listing') (pool.get(k) ?? pool.set(k, []).get(k)!).push(p);
  }
  const ent = (kind: 'sector' | 'developer') => entities.filter((t) => t.kind === kind).slice(0, kind === 'sector' ? topN : topN);
  const kinds: PageKind[] = [primary, ...(['sector', 'developer', 'project', 'listing'] as PageKind[]).filter((k) => k !== primary)];
  const groups: TargetGroup[] = [];
  for (const kind of kinds) {
    const list = pool.get(kind) ?? [];
    const found = new Map<string, Target>();
    const add = (p: InvPage, why: string, score: number) => {
      const prev = found.get(p.url);
      if (prev) {
        if (!prev.why.includes(why)) prev.why.push(why);
        prev.score += score;
      } else found.set(p.url, { url: p.url, kind, why: [why], impressions: p.impressions, fallback: false, score });
    };
    const wanted = kind === 'sector' ? ent('sector') : kind === 'developer' ? ent('developer') : [...ent('sector'), ...ent('developer')];
    for (const t of wanted) {
      const slug = t.kind === 'sector' ? slugify(t.label) : slugify(t.label);
      for (const p of list) if (hasSlug(p.url, slug)) add(p, `${t.label}${t.own ? ' (the search)' : ` (trending, ${t.sources} of 3 sources)`}`, t.score + (t.own ? 100 : 0));
    }
    let chosen = [...found.values()].sort((a, b) => b.score - a.score || b.impressions - a.impressions).slice(0, MAX_PER_GROUP);
    let note: string | null = null;
    if (!chosen.length) {
      const hasTags = kind === 'sector' ? ent('sector').length : kind === 'developer' ? ent('developer').length : ent('sector').length + ent('developer').length;
      if (kind === primary) {
        note = hasTags ? `No ${KIND_LABEL[kind].toLowerCase()} of the site names these tags. The best ${KIND_LABEL[kind].toLowerCase()} by views are shown instead; choose them only if they fit.` : `The sources named no ${kind === 'sector' ? 'sector' : kind === 'developer' ? 'developer' : 'sector or developer'} to match, so the best ${KIND_LABEL[kind].toLowerCase()} by views are shown.`;
        chosen = [...list].sort((a, b) => b.impressions - a.impressions).slice(0, topN).map((p) => ({ url: p.url, kind, why: ['Best of its kind by views (no tag matched)'], impressions: p.impressions, fallback: true, score: 0 }));
      }
    }
    if (chosen.length || kind === primary) groups.push({ kind, label: KIND_LABEL[kind], primary: kind === primary, pages: chosen, note });
  }
  return groups;
}

// ------------------------------------------------------------------ the brief for the drafts

const bullet = (s: string) => `- ${s}`;

export interface TrendBriefInput {
  topic: string;
  kind: PageKind;
  tags: Tag[];
  questions: { text: string; source: Source }[];
  titles: string[];
  sourceNotes: string[];
  /** the phrases people search, ranked, with monthly searches when a Keyword Planner source gave them */
  searches?: SearchPhrase[];
}

/**
 * What the draft writer is told: what is trending and asked about this topic. It is guidance for wording and for what to
 * cover, never text to copy; prices and RERA details stay as they are.
 */
export function buildTrendBrief(i: TrendBriefInput): string {
  const top = (k: TagKind, n: number) => i.tags.filter((t) => t.kind === k).slice(0, n);
  const line = (t: Tag) => `${t.label} (${SOURCES.filter((s) => t.mentions[s] > 0).join(' + ')})`;
  const parts: string[] = [`What is trending for "${i.topic}" right now, from Google's top results and search box, Reddit and Quora. These pages are ${KIND_LABEL[i.kind].toLowerCase()}.`];
  const add = (head: string, items: string[]) => {
    if (items.length) parts.push(`${head}\n${items.map(bullet).join('\n')}`);
  };
  add('Most-mentioned topics people care about:', top('topic', 6).map(line));
  add('Kinds of property in demand:', top('property', 6).map(line));
  add('Sectors in the conversation:', top('sector', 5).map(line));
  add('Developers in the conversation:', top('developer', 5).map(line));
  add('Places and roads people name:', top('place', 4).map(line));
  add('Phrases people actually search (use their words in headings and sections where they fit; the number is searches a month where known):', (i.searches ?? []).slice(0, 10).map((p) => (p.volume ? `${p.keyword} (${p.volume.toLocaleString('en-IN')} a month)` : p.keyword)));
  add('Questions people ask (answer these in your own words, as FAQs or sections where they fit):', i.questions.slice(0, 8).map((q) => q.text));
  add('Titles of the pages that rank on Google (for the angle only; never copy):', i.titles.slice(0, 6));
  if (i.sourceNotes.length) parts.push(`Not available: ${i.sourceNotes.join(' ')}`);
  parts.push('Use this to reframe titles, descriptions, headings and sections so they answer what people are looking for. Write original wording. Do not change prices, RERA details, distances, returns or dates.');
  return parts.join('\n\n').slice(0, 3800);
}
