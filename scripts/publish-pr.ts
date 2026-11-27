/**
 * Apply a RankPilot hand-off pack to a local clone of the site repo by running Claude Code inside it, then (optionally) push
 * a branch and open a pull request. Nothing is ever pushed to the base branch, and nothing is pushed without --push.
 *
 *   npm run script:publish-pr -- --handoff <id> --repo "C:/path/to/homzrealtor" [--page <url-substring>] [--base main] [--push]
 *
 * Without --push this is a dry run: it edits a local branch and prints the diff, so you can read it first.
 */
import { spawnSync } from 'node:child_process';
import 'dotenv/config';

interface Change { changeId: string; type: string; before: string | null; after: string; target: string | null; placement: string | null; instructions: string; verdict: { status: string; doNotPublish: boolean; explanation: string }; decision: string }
interface Page { pageUrl: string; changes: Change[]; needsAPerson?: { changeId: string; text: string }[] }

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);

function run(cmd: string, args: string[], cwd: string, input?: string) {
  const r = spawnSync(cmd, args, { cwd, input, encoding: 'utf8', shell: process.platform === 'win32', maxBuffer: 64 * 1024 * 1024 });
  return { code: r.status ?? 1, out: `${r.stdout ?? ''}${r.stderr ?? ''}`.trim() };
}
const git = (repo: string, ...a: string[]) => run('git', a, repo);

function fail(msg: string): never {
  console.error(`\n${msg}`);
  process.exit(1);
}

function promptFor(page: Page, changes: Change[]): string {
  const list = changes
    .map((c) => [`- ${c.changeId} (${c.type})`, `  What to do: ${c.instructions}`, c.before ? `  Current text: ${JSON.stringify(c.before)}` : null, `  New text: ${JSON.stringify(c.after)}`, c.placement ? `  Where: ${c.placement}` : null].filter(Boolean).join('\n'))
    .join('\n');
  return `You are editing a Next.js website repository. Make ONLY the content changes below for one live page.

Live page URL: ${page.pageUrl}

Changes to make:
${list}

How to work:
1. Work out which file(s) render that URL's path (check the app/ or pages/ folder, dynamic routes like [slug], generateMetadata / metadata / <Head>, and where the text comes from).
2. Make the smallest edit that applies each change to THAT page only. If one file serves many pages (a dynamic route), do NOT change the text for all of them: add a narrow condition for this page's slug/path, or a per-page override that the template reads, and keep every other page unchanged.
3. Do not touch unrelated files, dependencies, config or formatting. Do not run commands.
4. If a change cannot be applied from the repository (for example the text comes from a CMS or database), do not guess: leave it out and say so.
5. Finish with a short plain list: each change id, the file you edited, and "applied" or "not applied: reason".`;
}

async function main() {
  const handoffId = arg('handoff');
  const repo = arg('repo');
  const base = arg('base') ?? 'main';
  const only = arg('page');
  const push = flag('push');
  const api = arg('api') ?? `http://localhost:${process.env.PORT ?? 3000}`;
  if (!handoffId || !repo) fail('Usage: npm run script:publish-pr -- --handoff <id> --repo <path to local clone> [--page <url-substring>] [--base main] [--push]');

  if (git(repo, 'rev-parse', '--is-inside-work-tree').code !== 0) fail(`${repo} is not a git repository.`);
  if (git(repo, 'status', '--porcelain').out) fail('The repository has uncommitted changes. Commit or stash them first.');
  if (run('claude', ['--version'], repo).code !== 0) fail('The "claude" command was not found on PATH.');

  const res = await fetch(`${api}/api/v1/handoff/${handoffId}/report?format=json`);
  if (!res.ok) fail(`Could not read hand-off ${handoffId} from ${api} (HTTP ${res.status}). Is the server running?`);
  const body = (await res.json()) as { data?: { pages: Page[] }; pages?: Page[] };
  const pages = (body.data?.pages ?? body.pages ?? []).filter((p) => !only || p.pageUrl.includes(only));
  if (!pages.length) fail('No pages in that hand-off (or none match --page).');

  git(repo, 'fetch', 'origin', base);
  for (const page of pages) {
    const changes = page.changes.filter((c) => !c.verdict.doNotPublish && c.decision !== 'skipped');
    console.log(`\n=== ${page.pageUrl}`);
    if (!changes.length) { console.log('No publishable changes for this page. Skipped.'); continue; }
    for (const p of page.needsAPerson ?? []) console.log(`Needs a person (not applied): ${p.changeId}: ${p.text}`);

    const slug = new URL(page.pageUrl).pathname.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').toLowerCase().slice(0, 40) || 'home';
    const branch = `rankpilot/${slug}-${handoffId.slice(-6)}`;
    if (git(repo, 'checkout', '-B', branch, `origin/${base}`).code !== 0) fail(`Could not create branch ${branch} from origin/${base}.`);

    console.log(`Branch ${branch}: asking Claude to apply ${changes.length} change(s)...`);
    const r = run('claude', ['-p', '--allowedTools', 'Read,Glob,Grep,Edit,Write', '--permission-mode', 'acceptEdits'], repo, promptFor(page, changes));
    console.log(r.out);
    if (r.code !== 0) { git(repo, 'checkout', '-'); fail('Claude did not finish. Nothing was committed.'); }

    const diff = git(repo, 'diff', '--stat');
    if (!diff.out) { console.log('No files were changed for this page.'); git(repo, 'checkout', base); continue; }
    console.log('\n--- Files changed ---\n' + diff.out + '\n\n--- Diff ---\n' + git(repo, 'diff').out);

    if (!push) { console.log(`\nDry run: the edits are on local branch ${branch}, uncommitted. Re-run with --push to commit, push and open a pull request.`); git(repo, 'stash', '-u'); git(repo, 'checkout', base); continue; }

    git(repo, 'add', '-A');
    const msg = `SEO: update ${new URL(page.pageUrl).pathname}\n\nApplied from RankPilot hand-off ${handoffId}: ${changes.map((c) => c.changeId).join(', ')}.`;
    if (run('git', ['commit', '-m', JSON.stringify(msg).replace(/\\n/g, ' ')], repo).code !== 0) fail('Commit failed.');
    if (git(repo, 'push', '-u', 'origin', branch).code !== 0) fail('Push failed. Check that you can push branches to this repository.');

    const prBody = ['Changes applied from a RankPilot hand-off. Review the diff before merging.', '', ...changes.map((c) => `- ${c.changeId} (${c.type}): ${c.verdict.status}. ${c.verdict.explanation}`)].join('\n');
    const pr = run('gh', ['pr', 'create', '--base', base, '--head', branch, '--title', `"SEO: update ${new URL(page.pageUrl).pathname}"`, '--body', JSON.stringify(prBody)], repo);
    if (pr.code === 0) console.log(`Pull request: ${pr.out}`);
    else {
      const remote = git(repo, 'remote', 'get-url', 'origin').out.replace(/\.git$/, '').replace(/^git@github\.com:/, 'https://github.com/');
      console.log(`Branch pushed. Open the pull request here: ${remote}/compare/${base}...${branch}?expand=1`);
    }
    git(repo, 'checkout', base);
  }
}

main().catch((e) => fail(String((e as Error).message ?? e)));
