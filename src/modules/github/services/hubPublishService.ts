import { AppError } from '../../../shared/errors';
import type { HubSpec } from '../../site-model/adapters/types';
import { HELPER_SOURCE, HOMZ_PATCHES, HUBS_DATA, HUBS_HELPER, HUBS_LINKS, HUBS_VERSION_MARK, LINKS_SOURCE, emptyHubData, entryFromSpec, serializeHubs, type HubData, type HubEntry } from '../editor/hubs';
import { propertyFor, recordOpened, refreshRows, rowsOfPr, type OpenedRow } from '../../results/services/ledger';
import { pathKey, syntaxProblem } from '../editor/overrides';
import { code, words } from '../editor/prText';
import type { PrState } from './prService';
import { grantedRepo, repoView } from './publishService';
import type { FileEdit, PullRequestResult } from './repoService';
import { inLane, peekLane, pushToLane, type LaneRef } from './rollingService';

/**
 * Adds listing hubs a person accepted to the website, in the one pull request RankPilot keeps open for hubs. The first
 * one also installs the hook (see editor/hubs.ts); after that, a new hub changes only lib/rankpilot/hubs.json. New pages
 * are never merged by RankPilot: a person opens each hub and merges.
 */

export interface HubToPublish {
  spec: HubSpec;
  evidence: HubEntry['evidence'];
  reasons: string[];
}

export interface HubPublishOutcome {
  dryRun: boolean;
  repo: string;
  base: string;
  install: boolean;
  files: string[];
  added: string[];
  skipped: { slug: string; reason: string }[];
  manualSteps: string[];
  joins: { number: number; url: string } | null;
  pullRequest: PullRequestResult | null;
  note: string;
}

export interface HubsInput {
  installationId: number;
  repo: string;
  base?: string;
  hubs: HubToPublish[];
  dryRun: boolean;
  siteHost: string;
  /** the site's address as visitors see it */
  origin?: string;
  siteUrl?: string;
  /** the person who accepted these hubs in RankPilot */
  readBy?: string | null;
}

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

interface HubPlan {
  out: HubPublishOutcome;
  files: FileEdit[];
  /** every hub the pull request holds after this */
  inPr: HubEntry[];
}

async function readHubs(view: { paths: string[]; read: (p: string) => Promise<string> }): Promise<HubData> {
  if (!view.paths.includes(HUBS_DATA)) return emptyHubData();
  try {
    const data = JSON.parse(await view.read(HUBS_DATA)) as HubData;
    if (!Array.isArray(data.hubs)) throw new Error('no hubs');
    return data;
  } catch {
    throw new AppError(409, 'HUBS_UNREADABLE', `${HUBS_DATA} exists but is not valid, so RankPilot did not touch it.`);
  }
}

const idOf = (h: { category: string; slug: string }) => `${h.category}:${h.slug}`;

async function plan(i: HubsInput, lane: LaneRef, open: PrState | null): Promise<HubPlan> {
  const baseView = await repoView(i.installationId, lane.repo, lane.base);
  const view = open ? await repoView(i.installationId, lane.repo, open.headSha) : baseView;
  const { paths, read } = view;
  if (!paths.includes('lib/listings/facets.ts')) throw new AppError(409, 'NOT_A_HUB_SITE', `${lane.repo} has no lib/listings/facets.ts, so it does not look like the site whose listing hubs RankPilot knows. Choose the website's repository.`);
  const data = await readHubs(view);
  const onBase = new Set((open ? await readHubs(baseView) : data).hubs.map(idOf));
  const files: FileEdit[] = [];
  const manualSteps: string[] = [];
  const helperNow = paths.includes(HUBS_HELPER) ? await read(HUBS_HELPER).catch(() => '') : null;
  const install = helperNow === null || !helperNow.includes(HUBS_VERSION_MARK);
  if (install) {
    files.push({ path: HUBS_HELPER, content: HELPER_SOURCE }, { path: HUBS_LINKS, content: LINKS_SOURCE });
    for (const p of HOMZ_PATCHES) {
      if (!paths.includes(p.path)) {
        manualSteps.push(`${p.path} was not found: ${p.what}`);
        continue;
      }
      const src = await read(p.path);
      const next = p.apply(src);
      if (next === null) {
        manualSteps.push(`${p.path}: the line RankPilot anchors on has changed, so this was not edited. ${p.what}`);
        continue;
      }
      const broken = next !== src ? await syntaxProblem(p.path, next) : null;
      if (broken) {
        manualSteps.push(`${p.path}: not edited, because ${broken}. ${p.what}`);
        continue;
      }
      if (next !== src) files.push({ path: p.path, content: next });
    }
  }
  const added: string[] = [];
  const skipped: { slug: string; reason: string }[] = [];
  for (const h of i.hubs) {
    if (data.hubs.some((x) => idOf(x) === idOf(h.spec))) {
      skipped.push({ slug: h.spec.slug, reason: 'Already in hubs.json.' });
      continue;
    }
    data.hubs.push(entryFromSpec(h.spec, h.evidence));
    added.push(h.spec.slug);
  }
  if (added.length) files.push({ path: HUBS_DATA, content: serializeHubs(data) });
  const out: HubPublishOutcome = { dryRun: i.dryRun, repo: lane.repo, base: lane.base, install, files: added.length ? files.map((f) => f.path) : [], added, skipped, manualSteps, joins: open ? { number: open.number, url: open.url } : null, pullRequest: null, note: added.length ? '' : 'Every hub is already in the site or in the open pull request, so there is nothing to publish.' };
  return { out, files, inPr: data.hubs.filter((h) => !onBase.has(idOf(h))) };
}

function text(i: HubsInput, p: HubPlan): string {
  const paths = new Map(i.hubs.map((h) => [idOf(h.spec), h]));
  return [
    `New listing pages for ${i.siteHost}: combinations people search for that no page of the site serves exactly today.`,
    '',
    `> ${i.readBy ? `The newest were accepted in RankPilot by ${code(i.readBy)}.` : 'Nobody has accepted these in RankPilot yet.'} Merging is the approval.`,
    '',
    ...p.inPr.flatMap((h) => {
      const now = paths.get(idOf(h));
      return [
        `- [ ] **${words(h.label)}**${now ? ` at ${code(now.spec.path)}` : ` (${h.category}, ${code(h.slug)})`}`,
        `  - shows listings where ${Object.entries(h.filters).map(([k, v]) => code(`${k}=${v}`)).join(', ')}; ${plural(h.evidence.listings, 'listing')} when it was proposed`,
        `  - people search: ${h.evidence.queries.slice(0, 6).map((q) => `"${words(q)}"`).join(', ') || 'no searches recorded'}`,
        ...(now?.reasons ?? []).map((r) => `  - ${words(r)}`),
      ];
    }),
    '',
    '### Before you merge',
    '- Open each page on the site after the merge (or on a preview): it should list real listings. A page with too few listings answers 404 on purpose.',
    `- To drop a page, delete its entry in ${code(HUBS_DATA)}.`,
    ...(p.files.some((f) => f.path === HUBS_HELPER) || p.out.joins ? ['', '### The code in this pull request', `The first time, it also connects these pages to the site's own listing template (${code(HUBS_HELPER)}, ${code(HUBS_LINKS)} and one anchored line in the files that list pages). Later pull requests change only the data file.`] : []),
    ...(p.out.manualSteps.length ? ['', '### To do by hand', ...p.out.manualSteps.map((s) => `- ${s}`)] : []),
    '',
    'RankPilot never merges new pages by itself. More are added to this pull request until it is merged or closed.',
  ].join('\n');
}

export async function publishHubs(i: HubsInput): Promise<HubPublishOutcome> {
  const repo = await grantedRepo(i.installationId, i.repo);
  const lane: LaneRef = { installationId: i.installationId, repo: repo.fullName, base: i.base ?? repo.defaultBranch, lane: 'hubs' };
  if (i.dryRun) {
    const { out, files } = await plan(i, lane, await peekLane(lane));
    if (out.added.length) out.note = `Dry run: ${plural(out.added.length, 'hub')} would be added in ${plural(files.length, 'file')}${out.install ? ' (including the one-time hook)' : ''}. Nothing was written to GitHub.`;
    return out;
  }
  return inLane(lane, async (open) => {
    const p = await plan(i, lane, open);
    const { out } = p;
    if (!out.added.length) return out;
    const origin = i.origin ?? `https://${i.siteHost}`;
    const siteUrl = i.siteUrl ?? (await propertyFor(origin));
    const rows: OpenedRow[] = i.hubs
      .filter((h) => out.added.includes(h.spec.slug))
      .map((h) => ({ siteUrl, installationId: i.installationId, repo: lane.repo, base: lane.base, pageUrl: new URL(h.spec.path, origin).toString(), path: pathKey(h.spec.path), source: { kind: 'hub', id: h.spec.slug }, handoffId: null, changes: [{ changeId: 'NEW', type: 'new_page', before: null, after: h.spec.label }], readBy: i.readBy ?? null, why: h.reasons[0] ?? null, file: HUBS_DATA, unwired: false, titleSuffix: null }));
    const existing = open ? await refreshRows(await rowsOfPr(lane.repo, open.number, ['in_pr']), await repoView(i.installationId, lane.repo, open.headSha)) : { rows: [], gone: [] };
    const pr = await pushToLane(lane, open, { files: p.files, message: `SEO: add ${plural(out.added.length, 'listing page')}\n\n${rows.map((r) => `- ${r.path}`).join('\n')}`, title: `SEO: add ${plural(p.inPr.length, 'listing page')}`, body: () => text(i, p) });
    await recordOpened(rows, { number: pr.number, url: pr.url, branch: pr.branch }, existing);
    return { ...out, pullRequest: pr, note: `${open ? `Added to pull request #${pr.number}, which was already open.` : `Pull request #${pr.number} is open.`} A person reviews and merges it.` };
  });
}
