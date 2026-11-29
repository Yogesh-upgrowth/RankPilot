import { AppError } from '../../../shared/errors';
import type { HubSpec } from '../../site-model/adapters/types';
import { HELPER_SOURCE, HOMZ_PATCHES, HUBS_DATA, HUBS_HELPER, HUBS_LINKS, HUBS_VERSION_MARK, LINKS_SOURCE, emptyHubData, entryFromSpec, serializeHubs, type HubData, type HubEntry } from '../editor/hubs';
import { syntaxProblem } from '../editor/overrides';
import { findPullRequestByBranch } from './prService';
import { listFiles, listRepos, openPullRequest, readFile, type PullRequestResult } from './repoService';

/**
 * Opens one pull request that adds approved listing hubs to the website. The first one also installs the hook (see
 * editor/hubs.ts); after that, a new hub changes only lib/rankpilot/hubs.json. New pages are never merged by RankPilot:
 * a person reviews the hubs, opens the preview, and merges.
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
  pullRequest: PullRequestResult | null;
  note: string;
}

export async function publishHubs(i: { installationId: number; repo: string; base?: string; hubs: HubToPublish[]; dryRun: boolean; branch: string; siteHost: string }): Promise<HubPublishOutcome> {
  const repoInfo = (await listRepos(i.installationId)).find((r) => r.fullName.toLowerCase() === i.repo.toLowerCase());
  if (!repoInfo) throw new AppError(403, 'REPO_NOT_GRANTED', 'RankPilot has not been given access to that repository. Add it on GitHub, then try again.');
  const base = i.base ?? repoInfo.defaultBranch;
  const { paths } = await listFiles(i.installationId, repoInfo.fullName, base);
  if (!paths.includes('lib/listings/facets.ts')) throw new AppError(409, 'NOT_A_HUB_SITE', `${repoInfo.fullName} has no lib/listings/facets.ts, so it does not look like the site whose listing hubs RankPilot knows. Choose the website's repository.`);

  let data: HubData = emptyHubData();
  if (paths.includes(HUBS_DATA)) {
    try {
      data = JSON.parse(await readFile(i.installationId, repoInfo.fullName, HUBS_DATA, base)) as HubData;
      if (!Array.isArray(data.hubs)) throw new Error('no hubs');
    } catch {
      throw new AppError(409, 'HUBS_UNREADABLE', `${HUBS_DATA} exists but is not valid, so RankPilot did not touch it.`);
    }
  }
  const files: { path: string; content: string }[] = [];
  const manualSteps: string[] = [];
  const helperNow = paths.includes(HUBS_HELPER) ? await readFile(i.installationId, repoInfo.fullName, HUBS_HELPER, base).catch(() => '') : null;
  const install = helperNow === null || !helperNow.includes(HUBS_VERSION_MARK);
  if (install) {
    files.push({ path: HUBS_HELPER, content: HELPER_SOURCE }, { path: HUBS_LINKS, content: LINKS_SOURCE });
    for (const p of HOMZ_PATCHES) {
      if (!paths.includes(p.path)) {
        manualSteps.push(`${p.path} was not found: ${p.what}`);
        continue;
      }
      const src = await readFile(i.installationId, repoInfo.fullName, p.path, base);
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
    if (data.hubs.some((x) => x.category === h.spec.category && x.slug === h.spec.slug)) {
      skipped.push({ slug: h.spec.slug, reason: 'Already in hubs.json.' });
      continue;
    }
    data.hubs.push(entryFromSpec(h.spec, h.evidence));
    added.push(h.spec.slug);
  }
  if (!added.length) return { dryRun: i.dryRun, repo: repoInfo.fullName, base, install, files: [], added, skipped, manualSteps, pullRequest: null, note: 'Every hub is already in the site, so there is nothing to publish.' };
  files.push({ path: HUBS_DATA, content: serializeHubs(data) });

  const out: HubPublishOutcome = { dryRun: i.dryRun, repo: repoInfo.fullName, base, install, files: files.map((f) => f.path), added, skipped, manualSteps, pullRequest: null, note: '' };
  if (i.dryRun) {
    out.note = `Dry run: ${added.length} hub${added.length === 1 ? '' : 's'} would be added in ${files.length} file${files.length === 1 ? '' : 's'}${install ? ' (including the one-time hook)' : ''}. Nothing was written to GitHub.`;
    return out;
  }
  const existing = await findPullRequestByBranch(i.installationId, repoInfo.fullName, i.branch);
  if (existing) throw new AppError(409, 'PR_EXISTS', `A pull request from ${i.branch} already exists (#${existing.number}). Merge or close it first.`);

  const hubLines = i.hubs.filter((h) => added.includes(h.spec.slug)).flatMap((h) => [
    `#### \`${h.spec.path}\`: ${h.spec.label}`,
    `- Filters: ${Object.entries(h.spec.filters).map(([k, v]) => `\`${k}=${v}\``).join(', ')}; narrows \`${h.spec.parent ?? 'the citywide page'}\`.`,
    ...h.reasons.map((r) => `- ${r}`),
    `- Searches: ${h.evidence.queries.slice(0, 6).map((q) => `"${q}"`).join(', ')}`,
    '',
  ]);
  const body = [
    `New listing hubs for ${i.siteHost}, proposed by RankPilot from Search Console demand and the live inventory, and accepted by a person.`,
    '',
    '### Why these pages, and why not more',
    '- People search for each combination and no page serves exactly it today (the searches land on broader pages).',
    `- Each has live inventory above a margin over the site's floor of 8, and is not a near-copy of the page it narrows (at most 80% of its listings).`,
    '- At most two refinements, a capped number per refresh: a finite, evidence-led set, never all combinations (the doorway-page rule in lib/listings/facets.ts).',
    '- The site stays in charge: a hub renders with the site\'s own template and figures, 404s below the floor, and leaves the sitemap when its inventory drops.',
    '',
    '### Hubs in this pull request',
    ...hubLines,
    ...(install
      ? [
          '### One-time hook (this pull request only)',
          `- \`${HUBS_HELPER}\` reads and validates \`${HUBS_DATA}\`; \`${HUBS_LINKS}\` links each hub to its parent and back.`,
          ...HOMZ_PATCHES.filter((p) => files.some((f) => f.path === p.path)).map((p) => `- \`${p.path}\`: ${p.what}`),
          ...(manualSteps.length ? ['', '**Steps for a developer** (RankPilot did not guess at changed code):', ...manualSteps.map((s) => `- ${s}`)] : []),
          '',
          'Later hub pull requests change only the data file.',
          '',
        ]
      : []),
    '### Before you merge',
    '- Open each hub on the preview: it should list real listings and the site\'s computed figures. A hub below the floor shows a 404 (by design).',
    '- Check the labels read naturally. Delete any hub you do not want from hubs.json (it is data only).',
    '- RankPilot never merges new pages by itself.',
  ].join('\n');
  const pr = await openPullRequest({ installationId: i.installationId, repo: repoInfo.fullName, base, branch: i.branch, files, title: `SEO: ${added.length} new listing hub${added.length === 1 ? '' : 's'} from search demand${install ? ' (installs the hub hook)' : ''}`, body });
  out.pullRequest = pr;
  out.note = `Pull request #${pr.number} is open. A person reviews and merges it.`;
  return out;
}
