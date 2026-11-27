/**
 * Controlled knowledge-base update process.
 *
 * Re-checks every official Google source in docs/seo/sources.json: it must still resolve (HTTP 200, same address, no
 * redirect to another page), and Google's own "Last updated" date is compared with the one recorded. Pages that changed
 * since the recorded date are listed: a human should re-read them and update the affected rules, then bump the
 * knowledge-base version. Audits never download Google documentation; they only use the stored rules.
 *
 *   npm run script:verify-sources            # report only
 *   npm run script:verify-sources -- --write # also refresh lastVerifiedAt and googleLastUpdated in sources.json
 */
import fs from 'node:fs';
import path from 'node:path';
import { load } from 'cheerio';

const FILE = path.resolve(__dirname, '../docs/seo/sources.json');
const write = process.argv.includes('--write');
const today = new Date().toISOString().slice(0, 10);

interface Source {
  id: string;
  url: string;
  title: string;
  googleLastUpdated: string;
  lastVerifiedAt: string;
}

async function check(s: Source) {
  const res = await fetch(`${s.url}?hl=en`, { headers: { 'accept-language': 'en-US,en;q=0.9', 'user-agent': 'RankPilot knowledge-base verification' }, redirect: 'follow' });
  const html = await res.text();
  const $ = load(html);
  const finalPath = new URL(res.url).pathname;
  const expectedPath = new URL(s.url).pathname;
  const title = $('h1').first().text().trim();
  const updated = /Last updated (\d{4}-\d{2}-\d{2})/.exec(html)?.[1] ?? null;
  const problems: string[] = [];
  if (res.status !== 200) problems.push(`HTTP ${res.status}`);
  if (finalPath !== expectedPath) problems.push(`moved to ${finalPath}`);
  if (res.status === 200 && !title) problems.push('page has no heading (may no longer be documentation)');
  if (res.status === 200 && title === 'Latest documentation updates') problems.push('now shows the documentation-updates list (page removed?)');
  return { status: res.status, title, updated, problems };
}

async function main() {
  const json = JSON.parse(fs.readFileSync(FILE, 'utf8')) as { sources: Source[] };
  let bad = 0;
  let changed = 0;
  for (const s of json.sources) {
    try {
      const r = await check(s);
      const drift = r.updated && r.updated !== s.googleLastUpdated;
      const flag = r.problems.length ? 'PROBLEM' : drift ? 'CHANGED' : 'ok';
      console.log(`${flag.padEnd(8)} ${s.id.padEnd(24)} ${r.updated ?? 'no date'} (recorded ${s.googleLastUpdated}) ${r.problems.join('; ')}`);
      if (r.problems.length) bad++;
      else {
        if (drift) {
          changed++;
          console.log(`         -> Google updated this page after ${s.googleLastUpdated}. Re-read it and review rules citing "${s.id}".`);
        }
        if (write) {
          s.lastVerifiedAt = today;
          if (r.updated) s.googleLastUpdated = r.updated;
        }
      }
    } catch (err) {
      bad++;
      console.log(`PROBLEM  ${s.id.padEnd(24)} ${(err as Error).message}`);
    }
  }
  if (write && !bad) {
    fs.writeFileSync(FILE, `${JSON.stringify(json, null, 2)}\n`);
    console.log(`sources.json refreshed (${today}). If any page CHANGED, review its rules and bump the knowledge-base version.`);
  } else if (write) console.log('Not written: fix the PROBLEM entries first.');
  console.log(`\n${json.sources.length} sources checked: ${bad} problem(s), ${changed} changed since recorded.`);
  process.exit(bad ? 1 : 0);
}

main();
