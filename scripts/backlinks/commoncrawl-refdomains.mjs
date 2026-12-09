#!/usr/bin/env node
/**
 * Who links to our site and to our competitors, from the Common Crawl web graph (free and open data, CC BY-style terms:
 * https://commoncrawl.org/terms-of-use). Domain-level: one row per linking site, with that site's harmonic centrality
 * and PageRank positions (lower = better connected), which RankPilot turns into a 0-100 authority score.
 *
 * Streams the graph files straight from data.commoncrawl.org (about 13 GB compressed in all; nothing is written to
 * disk, memory stays small). Plain Node 18+, no dependencies. Runs monthly in GitHub Actions
 * (.github/workflows/backlinks-commoncrawl.yml), or by hand:
 *
 *   node scripts/backlinks/commoncrawl-refdomains.mjs --ours homzrealtor.com --competitor 99acres.com --competitor magicbricks.com --out cc.json
 *   RANKPILOT_URL=https://... RANKPILOT_API_KEY=... node scripts/backlinks/commoncrawl-refdomains.mjs --from-app --post
 *
 * In GitHub Actions no key is needed: with `permissions: id-token: write` the script asks GitHub for a short-lived
 * token before each call to RankPilot, which accepts it only from this repository's backlinks workflow.
 *
 * Options:
 *   --release <name>       graph release, e.g. cc-main-2026-may-jun-jul (default: the newest one found)
 *   --ours <domain>        our domain (repeatable)        --competitor <domain>   a competitor (repeatable)
 *   --from-app             read ours/competitors from RankPilot (GET /api/v1/backlinks/workflow/settings)
 *   --post                 send the results to RankPilot (POST /api/v1/backlinks/workflow/import/commoncrawl)
 *   --out <file>           also write them to a JSON file
 *   --max-per-target <n>   keep the n best-ranked linking sites per target (default 5000)
 *   --max-bytes <n>        read only the first n compressed bytes of each file (for a quick test; results are partial)
 */
import fs from 'node:fs';
import { Readable } from 'node:stream';
import zlib from 'node:zlib';

const BASE = 'https://data.commoncrawl.org/projects/hyperlinkgraph';
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

// ------------------------------------------------------------------------------------------------ arguments
const argv = process.argv.slice(2);
const opt = { ours: [], competitors: [], release: 'latest', fromApp: false, post: false, out: null, maxPerTarget: 5000, maxBytes: 0 };
for (let i = 0; i < argv.length; i++) {
  const a = argv[i];
  const next = () => argv[++i];
  if (a === '--ours') opt.ours.push(next());
  else if (a === '--competitor') opt.competitors.push(next());
  else if (a === '--release') opt.release = next() || 'latest';
  else if (a === '--from-app') opt.fromApp = true;
  else if (a === '--post') opt.post = true;
  else if (a === '--out') opt.out = next();
  else if (a === '--max-per-target') opt.maxPerTarget = Number(next());
  else if (a === '--max-bytes') opt.maxBytes = Number(next());
  else {
    console.error(`Unknown option ${a}`);
    process.exit(2);
  }
}
const APP = (process.env.RANKPILOT_URL ?? '').replace(/\/$/, '');
const KEY = process.env.RANKPILOT_API_KEY ?? '';
const OIDC_URL = process.env.ACTIONS_ID_TOKEN_REQUEST_URL ?? '';
const OIDC_TOKEN = process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN ?? '';
const AUDIENCE = process.env.RANKPILOT_OIDC_AUDIENCE || 'rankpilot';
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

const clean = (d) => String(d ?? '').trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '').replace(/^www\./, '').replace(/\.$/, '');
const rev = (d) => d.split('.').reverse().join('.');

/** An API key, else a fresh GitHub Actions token (they live a few minutes, and this job runs longer). */
async function auth() {
  if (KEY) return { 'x-api-key': KEY };
  if (!OIDC_URL || !OIDC_TOKEN) throw new Error('Set RANKPILOT_API_KEY, or run in GitHub Actions with permissions: id-token: write');
  const res = await fetch(`${OIDC_URL}&audience=${encodeURIComponent(AUDIENCE)}`, { headers: { authorization: `bearer ${OIDC_TOKEN}` } });
  if (!res.ok) throw new Error(`GitHub did not issue a token (${res.status})`);
  return { authorization: `Bearer ${(await res.json()).value}` };
}

async function app(path, init = {}) {
  if (!APP) throw new Error('Set RANKPILOT_URL');
  const res = await fetch(`${APP}${path}`, { ...init, headers: { 'content-type': 'application/json', ...(await auth()), ...(init.headers ?? {}) } });
  const text = await res.text();
  if (!res.ok) throw new Error(`RankPilot ${path} answered ${res.status}: ${text.slice(0, 300)}`);
  return JSON.parse(text);
}

// ------------------------------------------------------------------------------------------------ release
/** Release names cover three months, e.g. cc-main-2026-may-jun-jul or cc-main-2025-26-dec-jan-feb. Newest first. */
function candidates(now = new Date()) {
  const out = [];
  for (let back = 0; back < 18; back++) {
    const end = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - back, 1));
    const months = [2, 1, 0].map((k) => new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() - k, 1)));
    const y1 = months[0].getUTCFullYear();
    const y3 = months[2].getUTCFullYear();
    const names = months.map((m) => MONTHS[m.getUTCMonth()]).join('-');
    out.push(y1 === y3 ? `cc-main-${y1}-${names}` : `cc-main-${y1}-${String(y3).slice(2)}-${names}`);
  }
  return out;
}
const fileUrl = (release, kind) => `${BASE}/${release}/domain/${release}-domain-${kind}.txt.gz`;

async function newestRelease() {
  for (const r of candidates()) {
    const res = await fetch(fileUrl(r, 'ranks'), { method: 'HEAD' }).catch(() => null);
    if (res?.ok) return r;
  }
  throw new Error('No Common Crawl web graph release found in the last 18 months; pass --release');
}

// ------------------------------------------------------------------------------------------------ streaming
/** Calls onChunk with each decompressed chunk of a graph file, in order. */
async function stream(url, onChunk) {
  const res = await fetch(url, { headers: opt.maxBytes ? { range: `bytes=0-${opt.maxBytes - 1}` } : {} });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  const gunzip = zlib.createGunzip({ chunkSize: 1 << 20 });
  Readable.fromWeb(res.body).on('error', (e) => gunzip.destroy(e)).pipe(gunzip);
  let bytes = 0;
  let lastLog = Date.now();
  try {
    for await (const chunk of gunzip) {
      onChunk(chunk);
      bytes += chunk.length;
      if (Date.now() - lastLog > 60_000) {
        lastLog = Date.now();
        log(`  ${(bytes / 1e9).toFixed(1)} GB read`);
      }
    }
  } catch (e) {
    // a partial read (--max-bytes) ends in the middle of the compressed data
    if (!(opt.maxBytes && /unexpected end of file/i.test(e.message))) throw e;
  }
  return bytes;
}

/** Splits chunks into lines (Buffer slices), carrying a partial line over to the next chunk. */
function lines(onLine) {
  let rest = null;
  return (chunk) => {
    const buf = rest ? Buffer.concat([rest, chunk]) : chunk;
    let start = 0;
    for (let i = buf.indexOf(10, start); i !== -1; i = buf.indexOf(10, start)) {
      if (i > start) onLine(buf, start, i);
      start = i + 1;
    }
    rest = start < buf.length ? Buffer.from(buf.subarray(start)) : null;
  };
}

/** Reads the leading integer of a line and the index just after its tab. */
function leadingInt(buf, s, e) {
  let n = 0;
  let i = s;
  for (; i < e; i++) {
    const c = buf[i];
    if (c === 9) break;
    if (c < 48 || c > 57) return [-1, e];
    n = n * 10 + (c - 48);
  }
  return [n, i + 1];
}

// ------------------------------------------------------------------------------------------------ main
async function main() {
  if (opt.fromApp) {
    const s = await app('/api/v1/backlinks/workflow/settings');
    opt.ours.push(...(s.ours ?? []));
    opt.competitors.push(...(s.competitors ?? []));
  }
  const targets = [...new Set([...opt.ours, ...opt.competitors].map(clean).filter(Boolean))];
  if (!targets.length) throw new Error('No domains: pass --ours/--competitor, or --from-app with targets set in RankPilot');
  const release = opt.release === 'latest' ? await newestRelease() : opt.release;
  log(`release ${release}; targets: ${targets.join(', ')}${opt.maxBytes ? ` (partial read: ${opt.maxBytes} bytes per file)` : ''}`);

  // 1. vertices: the id of each target ("id \t rev_domain \t hosts")
  const wanted = new Map(targets.map((d) => [rev(d), d]));
  const idOf = new Map();
  await stream(
    fileUrl(release, 'vertices'),
    lines((buf, s, e) => {
      const [id, at] = leadingInt(buf, s, e);
      if (id < 0) return;
      let end = at;
      while (end < e && buf[end] !== 9) end++;
      const d = wanted.get(buf.toString('latin1', at, end));
      if (d) idOf.set(id, d);
    }),
  );
  const missing = targets.filter((d) => ![...idOf.values()].includes(d));
  log(`found ${idOf.size} of ${targets.length} targets in the graph${missing.length ? `; not in it: ${missing.join(', ')}` : ''}`);

  // 2. edges ("from \t to"): every site that links to a target. A byte-level parser: this file is about 10 GB compressed.
  const linkers = new Map([...idOf.keys()].map((id) => [id, new Set()]));
  const targetIds = new Set(idOf.keys());
  let from = 0;
  let to = 0;
  let inTo = false;
  let edges = 0;
  if (targetIds.size) {
    await stream(fileUrl(release, 'edges'), (buf) => {
      for (let i = 0, n = buf.length; i < n; i++) {
        const c = buf[i];
        if (c >= 48 && c <= 57) {
          if (inTo) to = to * 10 + (c - 48);
          else from = from * 10 + (c - 48);
        } else if (c === 9) inTo = true;
        else if (c === 10) {
          if (inTo && targetIds.has(to) && from !== to) linkers.get(to).add(from);
          edges++;
          from = 0;
          to = 0;
          inTo = false;
        }
      }
    });
  }
  const allLinkers = new Set();
  for (const s of linkers.values()) for (const id of s) allLinkers.add(id);
  log(`read ${edges.toLocaleString('en')} links; ${allLinkers.size.toLocaleString('en')} distinct linking sites`);

  // 3. vertices again: the domain of each linking site
  const domainOf = new Map();
  if (allLinkers.size) {
    await stream(
      fileUrl(release, 'vertices'),
      lines((buf, s, e) => {
        const [id, at] = leadingInt(buf, s, e);
        if (id < 0 || !allLinkers.has(id)) return;
        let end = at;
        while (end < e && buf[end] !== 9) end++;
        domainOf.set(id, rev(buf.toString('latin1', at, end)));
      }),
    );
  }

  // 4. ranks ("#harmonicc_pos #harmonicc_val #pr_pos #pr_val #host_rev #n_hosts"): authority of every domain involved
  const need = new Set([...targets.map(rev), ...[...domainOf.values()].map(rev)]);
  const rankOf = new Map();
  let total = 0;
  await stream(
    fileUrl(release, 'ranks'),
    lines((buf, s, e) => {
      if (buf[s] === 35) return; // header
      total++;
      const cols = [];
      let a = s;
      for (let i = s; i <= e; i++) {
        if (i === e || buf[i] === 9) {
          cols.push([a, i]);
          a = i + 1;
          if (cols.length === 5) break;
        }
      }
      if (cols.length < 5) return;
      const host = buf.toString('latin1', cols[4][0], cols[4][1]);
      if (!need.has(host)) return;
      const num = (k) => Number(buf.toString('latin1', cols[k][0], cols[k][1]));
      rankOf.set(rev(host), { harmonicPos: num(0), harmonicVal: num(1), prPos: num(2), prVal: num(3) });
    }),
  );
  log(`ranked ${rankOf.size.toLocaleString('en')} domains out of ${total.toLocaleString('en')}`);

  // results: per target, linking sites best-ranked first
  const result = {
    release,
    totalDomains: opt.maxBytes ? null : total,
    partial: Boolean(opt.maxBytes),
    targets: targets.map((domain) => {
      const id = [...idOf].find(([, d]) => d === domain)?.[0];
      const refs = id === undefined ? [] : [...linkers.get(id)].map((x) => domainOf.get(x)).filter(Boolean);
      const ranked = [...new Set(refs)]
        .map((d) => ({ domain: d, ...(rankOf.get(d) ?? {}) }))
        .sort((x, y) => (x.harmonicPos ?? Infinity) - (y.harmonicPos ?? Infinity));
      return { domain, inGraph: id !== undefined, linkingSites: ranked.length, rank: rankOf.get(domain) ?? null, refDomains: ranked.slice(0, opt.maxPerTarget) };
    }),
  };
  for (const t of result.targets) log(`${t.domain}: ${t.inGraph ? `${t.linkingSites} linking sites${t.rank ? `, harmonic position ${t.rank.harmonicPos}` : ''}` : 'not in this graph release'}`);
  if (opt.out) fs.writeFileSync(opt.out, JSON.stringify(result, null, 1));

  if (opt.post) {
    if (result.partial) throw new Error('Refusing to send partial results (--max-bytes) to RankPilot');
    const CHUNK = 4000;
    for (const t of result.targets) {
      const parts = Math.max(1, Math.ceil(t.refDomains.length / CHUNK));
      for (let p = 0; p < parts; p++) {
        const body = { release, totalDomains: result.totalDomains, finalize: p === parts - 1, targets: [{ domain: t.domain, rank: p === 0 ? t.rank : null, refDomains: t.refDomains.slice(p * CHUNK, (p + 1) * CHUNK) }] };
        await app('/api/v1/backlinks/workflow/import/commoncrawl', { method: 'POST', body: JSON.stringify(body) });
      }
      log(`sent ${t.domain} (${t.refDomains.length} linking sites)`);
    }
  }
}

main().catch((e) => {
  console.error(e.message);
  process.exit(1);
});
