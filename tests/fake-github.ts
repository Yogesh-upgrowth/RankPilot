import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * GitHub's API as RankPilot uses it, answered from a real git repository on disk, so commits, diffs and "can this be
 * merged" are git's own answers. Pass `gh.fetch` to vi.stubGlobal('fetch', ...). `person` does what a person does on
 * github.com: edits a file, merges or closes a pull request.
 */

interface Pull {
  number: number;
  state: 'open' | 'closed';
  merged: boolean;
  merged_at: string | null;
  merge_commit_sha: string | null;
  head: string;
  base: string;
  title: string;
  body: string;
  /** the head when it was merged or closed (a deleted branch keeps its last commit) */
  headSha: string | null;
}

export const API = 'https://api.github.test';
const ZERO = '0'.repeat(40);

export class FakeGitHub {
  readonly dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rp-fake-gh-'));
  readonly pulls: Pull[] = [];
  readonly calls: { method: string; path: string; body: any }[] = [];
  /** called before each request; return a Response to answer it yourself (to fake an outage, a race, ...) */
  before: ((method: string, path: string, body: any) => Response | void) | null = null;
  statuses: { context: string; state: string }[] = [];
  /** what the website's host reports for a commit: sha -> state of its production deployment */
  readonly production = new Map<string, string>();
  now = () => new Date();
  private indexes = 0;

  constructor(
    readonly repo: string,
    files: Record<string, string>,
  ) {
    this.git(['init', '-q', '--bare', '-b', 'main', '.']);
    this.git(['update-ref', 'refs/heads/main', this.commit(files, 'Start', [])]);
  }

  dispose(): void {
    fs.rmSync(this.dir, { recursive: true, force: true });
  }

  git(args: string[], opts: { input?: string; env?: Record<string, string> } = {}): string {
    const who = { GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.test', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.test' };
    return execFileSync('git', args, { cwd: this.dir, input: opts.input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'], maxBuffer: 50_000_000, env: { ...process.env, ...who, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_SYSTEM: os.devNull, ...opts.env } }).trimEnd();
  }
  private sha(ref: string): string | null {
    try {
      return this.git(['rev-parse', '--verify', '-q', `${ref}^{commit}`]);
    } catch {
      return null;
    }
  }
  head(branch: string): string {
    const s = this.sha(`refs/heads/${branch}`);
    if (!s) throw new Error(`no branch ${branch}`);
    return s;
  }
  private blob = (content: string) => this.git(['hash-object', '-w', '--stdin'], { input: content });
  private tree(baseTree: string | null, entries: { path: string; sha: string | null }[]): string {
    const env = { GIT_INDEX_FILE: path.join(this.dir, `tmp-index-${++this.indexes}`) };
    this.git(baseTree ? ['read-tree', baseTree] : ['read-tree', '--empty'], { env });
    this.git(['update-index', '--index-info'], { env, input: entries.map((e) => (e.sha ? `100644 ${e.sha}\t${e.path}\n` : `0 ${ZERO}\t${e.path}\n`)).join('') });
    const out = this.git(['write-tree'], { env });
    fs.rmSync(env.GIT_INDEX_FILE, { force: true });
    return out;
  }
  /** A commit with these files changed on top of its first parent (null deletes). */
  commit(files: Record<string, string | null>, message: string, parents: string[]): string {
    const base = parents[0] ? this.git(['rev-parse', `${parents[0]}^{tree}`]) : null;
    const tree = this.tree(base, Object.entries(files).map(([p, c]) => ({ path: p, sha: c === null ? null : this.blob(c) })));
    return this.git(['commit-tree', tree, ...parents.flatMap((p) => ['-p', p])], { input: message });
  }

  read(ref: string, file: string): string | null {
    try {
      return execFileSync('git', ['cat-file', 'blob', `${ref}:${file}`], { cwd: this.dir, stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 50_000_000 }).toString('utf8');
    } catch {
      return null;
    }
  }
  files(ref: string): string[] {
    return this.git(['ls-tree', '-r', '--name-only', ref]).split('\n').filter(Boolean);
  }
  /** The files a branch changes compared with where it left the base. */
  changed(branch: string, base = 'main'): string[] {
    return this.git(['diff', '--name-only', `${base}...${branch}`]).split('\n').filter(Boolean);
  }
  log(branch: string, base = 'main'): string[] {
    return this.git(['log', '--format=%s', `${base}..${branch}`]).split('\n').filter(Boolean);
  }
  mergeable(p: Pull): boolean {
    return this.mergedTree(this.head(p.base), p.headSha ?? this.head(p.head)) !== null;
  }
  private mergedTree(a: string, b: string): string | null {
    try {
      return this.git(['merge-tree', '--write-tree', a, b]).split('\n')[0]!;
    } catch {
      return null; // conflicts
    }
  }
  pull(n: number): Pull {
    return this.pulls.find((p) => p.number === n)!;
  }
  get open(): Pull[] {
    return this.pulls.filter((p) => p.state === 'open');
  }

  readonly person = {
    /** a commit on a branch (what "Edit" and "Delete file" on github.com do) */
    edit: (branch: string, files: Record<string, string | null>, message = 'Edit'): string => {
      const sha = this.commit(files, message, [this.head(branch)]);
      this.git(['update-ref', `refs/heads/${branch}`, sha]);
      return sha;
    },
    merge: (n: number, how: 'squash' | 'merge' = 'squash'): void => {
      const p = this.pull(n);
      const head = this.head(p.head);
      const base = this.head(p.base);
      const tree = this.mergedTree(base, head);
      if (p.state !== 'open' || !tree) throw new Error(`#${n} cannot be merged`);
      const sha = this.git(['commit-tree', tree, '-p', base, ...(how === 'merge' ? ['-p', head] : [])], { input: `${p.title} (#${n})` });
      this.git(['update-ref', `refs/heads/${p.base}`, sha]);
      Object.assign(p, { state: 'closed', merged: true, merged_at: this.now().toISOString(), merge_commit_sha: sha, headSha: head });
    },
    close: (n: number): void => {
      const p = this.pull(n);
      Object.assign(p, { state: 'closed', headSha: this.head(p.head) });
    },
  };

  private pullJson(p: Pull) {
    const head = p.headSha ?? this.head(p.head);
    return { number: p.number, html_url: `https://github.com/${this.repo}/pull/${p.number}`, state: p.state, merged: p.merged, merged_at: p.merged_at, merge_commit_sha: p.merge_commit_sha, title: p.title, body: p.body, created_at: '2026-12-01T00:00:00Z', user: { login: 'rankpilot[bot]', type: 'Bot' }, head: { ref: p.head, sha: head, repo: { full_name: this.repo } }, base: { ref: p.base }, mergeable: p.state === 'open' ? this.mergeable(p) : null, mergeable_state: 'clean' };
  }

  readonly fetch = async (input: string | URL | Request, init: RequestInit = {}): Promise<Response> => {
    const url = String(input);
    if (!url.startsWith(API)) throw new Error(`unexpected request to ${url}`);
    const method = init.method ?? 'GET';
    const at = url.slice(API.length);
    const body = init.body ? JSON.parse(String(init.body)) : null;
    this.calls.push({ method, path: at, body });
    return this.before?.(method, at, body) ?? this.answer(method, at, body);
  };

  private answer(method: string, at: string, body: any): Response {
    const ok = (j: unknown, status = 200) => new Response(JSON.stringify(j), { status });
    const no = (status: number, message: string) => ok({ message }, status);
    if (/^\/app\/installations\/\d+\/access_tokens$/.test(at)) return ok({ token: 't', expires_at: new Date(Date.now() + 3_600_000).toISOString() }, 201);
    if (at.startsWith('/installation/repositories')) return ok({ repositories: [{ full_name: this.repo, default_branch: 'main', private: true }] });
    const root = `/repos/${this.repo}`;
    if (!at.startsWith(root)) return no(404, 'Not Found');
    const [route, query] = at.slice(root.length).split('?') as [string, string | undefined];
    const q = new URLSearchParams(query);
    const key = `${method} ${route}`;
    let m: RegExpMatchArray | null;
    if (key === 'GET ') return ok({ default_branch: 'main' });
    if ((m = key.match(/^GET \/git\/ref\/heads\/(.+)$/))) {
      const s = this.sha(`refs/heads/${decodeURIComponent(m[1]!)}`);
      return s ? ok({ object: { sha: s } }) : no(404, 'Not Found');
    }
    if ((m = key.match(/^GET \/git\/commits\/(\w+)$/))) return ok({ sha: m[1], tree: { sha: this.git(['rev-parse', `${m[1]}^{tree}`]) } });
    if (key === 'POST /git/blobs') return ok({ sha: this.blob(body.content) }, 201);
    if (key === 'POST /git/trees') return ok({ sha: this.tree(body.base_tree, body.tree.map((e: { path: string; sha?: string | null; content?: string }) => ({ path: e.path, sha: e.content === undefined ? (e.sha ?? null) : this.blob(e.content) }))) }, 201);
    if (key === 'POST /git/commits') return ok({ sha: this.git(['commit-tree', body.tree, ...body.parents.flatMap((p: string) => ['-p', p])], { input: body.message }) }, 201);
    if (key === 'POST /git/refs') {
      if (this.sha(body.ref)) return no(422, 'Reference already exists');
      this.git(['update-ref', body.ref, body.sha]);
      return ok({}, 201);
    }
    if ((m = key.match(/^PATCH \/git\/refs\/heads\/(.+)$/))) {
      const ref = `refs/heads/${decodeURIComponent(m[1]!)}`;
      const now = this.sha(ref);
      if (!now) return no(422, 'Reference does not exist');
      const forward = (() => {
        try {
          this.git(['merge-base', '--is-ancestor', now, body.sha]);
          return true;
        } catch {
          return false;
        }
      })();
      if (!forward && !body.force) return no(422, 'Update is not a fast forward');
      this.git(['update-ref', ref, body.sha]);
      return ok({});
    }
    if ((m = key.match(/^GET \/git\/trees\/(.+)$/))) {
      const lines = this.git(['ls-tree', '-r', '-l', decodeURIComponent(m[1]!)]).split('\n').filter(Boolean);
      return ok({ truncated: false, tree: lines.map((l) => ({ path: l.split('\t')[1]!, type: 'blob', size: Number(l.split('\t')[0]!.split(/\s+/)[3]) })) });
    }
    if ((m = key.match(/^GET \/contents\/(.+)$/))) {
      const content = this.read(q.get('ref') ?? 'main', decodeURIComponent(m[1]!));
      return content === null ? no(404, 'Not Found') : ok({ type: 'file', encoding: 'base64', content: Buffer.from(content).toString('base64') });
    }
    if ((m = key.match(/^GET \/compare\/(.+)\.\.\.(.+)$/))) {
      const [a, b] = [decodeURIComponent(m[1]!), decodeURIComponent(m[2]!)];
      const from = this.git(['merge-base', a, b]);
      const status: Record<string, string> = { A: 'added', D: 'removed', M: 'modified' };
      return ok({ merge_base_commit: { sha: from }, files: this.git(['diff', '--no-renames', '--name-status', from, b]).split('\n').filter(Boolean).map((l) => ({ status: status[l.split('\t')[0]!] ?? 'modified', filename: l.split('\t')[1]! })) });
    }
    if (key === 'POST /pulls') {
      const number = 100 + this.pulls.length + 1;
      this.pulls.push({ number, state: 'open', merged: false, merged_at: null, merge_commit_sha: null, head: body.head, base: body.base, title: body.title, body: body.body, headSha: null });
      return ok(this.pullJson(this.pull(number)), 201);
    }
    if (key === 'GET /pulls') {
      const head = q.get('head')?.split(':').slice(1).join(':');
      const state = q.get('state') ?? 'open';
      return ok(this.pulls.filter((p) => (!head || p.head === head) && (state === 'all' || p.state === state)).map((p) => this.pullJson(p)));
    }
    if ((m = key.match(/^(GET|PATCH|PUT) \/pulls\/(\d+)(\/files|\/merge)?$/))) {
      const p = this.pull(Number(m[2]));
      if (!p) return no(404, 'Not Found');
      if (m[3] === '/files') return ok(this.git(['diff', '--name-only', `${p.merged ? this.git(['rev-parse', `${p.merge_commit_sha}^`]) : this.head(p.base)}...${p.headSha ?? this.head(p.head)}`]).split('\n').filter(Boolean).map((filename) => ({ filename })));
      if (m[3] === '/merge') {
        this.person.merge(p.number);
        return ok({ merged: true, sha: p.merge_commit_sha });
      }
      if (m[1] === 'PATCH') Object.assign(p, { title: body.title ?? p.title, body: body.body ?? p.body });
      return ok(this.pullJson(p));
    }
    if (key === 'GET /deployments') return ok(this.production.has(q.get('sha') ?? '') ? [{ id: [...this.production.keys()].indexOf(q.get('sha')!) + 1, environment: 'Production' }] : []);
    if ((m = key.match(/^GET \/deployments\/(\d+)\/statuses$/))) return ok([{ state: [...this.production.values()][Number(m[1]) - 1] }]);
    if (/^GET \/commits\/\w+\/status$/.test(key)) return ok({ statuses: this.statuses });
    if (/^GET \/commits\/\w+\/check-runs$/.test(key)) return ok({ check_runs: [] });
    return no(404, `Not Found: ${key}`);
  }
}
