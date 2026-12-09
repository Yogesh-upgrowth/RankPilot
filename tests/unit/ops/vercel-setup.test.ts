import { describe, expect, it } from 'vitest';
import { checkDataForSeo, describeStep, findDuplicates, isGithubLogin, mergeLogins, planSetup, vercelApi, type EnvVar, type Project } from '../../../scripts/ops/vercel-setup';

const env = (key: string, type: string, target = ['production', 'preview']): EnvVar => ({ id: `id-${key}`, key, type, target });

describe('Vercel setup plan', () => {
  const envs = [
    env('MONGODB_URI', 'encrypted'),
    env('GROQ_API_KEY', 'encrypted'),
    env('GOOGLE_CLIENT_SECRET', 'encrypted'),
    env('GITHUB_APP_CLIENT_SECRET', 'encrypted'),
    env('GITHUB_APP_PRIVATE_KEY', 'encrypted'),
    env('CRON_SECRET', 'sensitive', ['production']),
    env('SESSION_SECRET', 'sensitive', ['production']),
    env('GROQ_MODEL', 'encrypted'),
    env('PUBLIC_BASE_URL', 'encrypted', ['production']),
  ];

  it('re-saves only readable secrets as Sensitive, never ordinary settings or ones already Sensitive', () => {
    const steps = planSetup({ envs, website: null, duplicates: [], replaceGroqKey: false });
    expect(steps.map((s) => (s.kind === 'make_sensitive' ? s.key : s.kind))).toEqual(['MONGODB_URI', 'GROQ_API_KEY', 'GOOGLE_CLIENT_SECRET', 'GITHUB_APP_CLIENT_SECRET', 'GITHUB_APP_PRIVATE_KEY']);
  });
  it('replaces the Groq key instead of re-saving the old one, and sets up the preview bypass when previews are protected', () => {
    const dups = [{ id: 'p1', name: 'rank-pilot', teamId: 't1', scope: 'the team "a"' }, { id: 'p2', name: 'rank-pilot-x', teamId: null, scope: 'your own account' }];
    const steps = planSetup({ envs, website: { name: 'homz-realtor', protectedPreviews: true, bypassCount: 0 }, duplicates: dups, replaceGroqKey: true });
    const kinds = steps.map((s) => s.kind);
    expect(kinds.filter((k) => k === 'make_sensitive')).toHaveLength(4);
    expect(kinds.slice(-4)).toEqual(['replace_groq', 'preview_bypass', 'delete_duplicate', 'delete_duplicate']);
    expect(describeStep(steps.at(-3)!)).toMatch(/Create a Protection Bypass for Automation on "homz-realtor"/);
    expect(describeStep(steps.at(-1)!)).toMatch(/Delete the duplicate project "rank-pilot-x" in your own account/);
  });
  it('saves the repository id for the heartbeat only when Vercel does not expose it, and only once', () => {
    const hb = (exposesSystemEnvs: boolean) => ({ exposesSystemEnvs, repoId: '42', branch: 'main' });
    const base = { envs: [] as EnvVar[], website: null, duplicates: [], replaceGroqKey: false };
    expect(planSetup({ ...base, heartbeat: hb(true) })).toEqual([]);
    expect(planSetup({ ...base, heartbeat: hb(false) })).toEqual([{ kind: 'heartbeat_repo', repoId: '42', branch: 'main' }]);
    expect(planSetup({ ...base, envs: [env('TICK_OIDC_REPOSITORY_ID', 'encrypted')], heartbeat: hb(false) })).toEqual([]);
    expect(planSetup({ ...base, heartbeat: { exposesSystemEnvs: false, repoId: null, branch: 'main' } })).toEqual([]);
  });
  it("also re-saves any variable Vercel itself flags as a readable secret", () => {
    const flagged = { ...env('THIRD_PARTY_TOKEN', 'encrypted'), securityIssues: ['readable-secret'] };
    expect(planSetup({ envs: [flagged, env('PUBLIC_BASE_URL', 'encrypted')], website: null, duplicates: [], replaceGroqKey: false })).toEqual([
      { kind: 'make_sensitive', key: 'THIRD_PARTY_TOKEN', id: 'id-THIRD_PARTY_TOKEN', target: ['production', 'preview'] },
    ]);
  });
  it('saves DataForSEO credentials as Sensitive instead of re-saving the old ones', async () => {
    const withDfs = [env('DATAFORSEO_PASSWORD', 'encrypted'), env('DATAFORSEO_USERNAME', 'encrypted')];
    expect(planSetup({ envs: withDfs, website: null, duplicates: [], replaceGroqKey: false, saveDataForSeo: true })).toEqual([{ kind: 'dataforseo' }]);
    expect(planSetup({ envs: withDfs, website: null, duplicates: [], replaceGroqKey: false }).map((s) => (s.kind === 'make_sensitive' ? s.key : s.kind))).toEqual(['DATAFORSEO_PASSWORD']);
    expect(describeStep({ kind: 'dataforseo' })).toMatch(/DATAFORSEO_USERNAME and DATAFORSEO_PASSWORD \(Sensitive\)/);
    const answer = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
    expect(await checkDataForSeo('a', 'b', answer(200, { status_code: 20000 }))).toBe(true);
    expect(await checkDataForSeo('a', 'b', answer(401, {}))).toBe(false);
    expect(await checkDataForSeo('a', 'b', answer(200, { status_code: 40100 }))).toBe(false);
    expect(await checkDataForSeo('a', 'b', (async () => { throw new Error('offline'); }) as unknown as typeof fetch)).toBeNull();
  });
  it('adds sign-in logins without dropping anyone already allowed', () => {
    expect(planSetup({ envs: [], website: null, duplicates: [], replaceGroqKey: false, allowLogins: ['New-Mate'] })).toEqual([{ kind: 'allow_logins', logins: ['New-Mate'] }]);
    expect(mergeLogins('Owner, other', ['new-mate', 'OWNER'])).toBe('Owner,other,new-mate');
    expect(mergeLogins('', ['a'])).toBe('a');
    expect(['MD-INTEKHAB-ALAM', 'a', 'a-b-c'].every(isGithubLogin)).toBe(true);
    expect(['-a', 'a-', 'a--b', 'a b', 'a,b', 'x'.repeat(40), ''].some(isGithubLogin)).toBe(false);
  });
  it('drops the development target (Sensitive variables cannot have it) and skips what is already done', () => {
    const steps = planSetup({ envs: [env('MONGODB_URI', 'encrypted', ['production', 'preview', 'development']), env('SITE_PREVIEW_BYPASS_SECRET', 'sensitive', ['production'])], website: { name: 'w', protectedPreviews: true, bypassCount: 1 }, duplicates: [], replaceGroqKey: false });
    expect(steps).toEqual([{ kind: 'make_sensitive', key: 'MONGODB_URI', id: 'id-MONGODB_URI', target: ['production', 'preview'] }]);
    expect(planSetup({ envs: [env('MONGODB_URI', 'sensitive')], website: { name: 'w', protectedPreviews: false, bypassCount: 0 }, duplicates: [], replaceGroqKey: false })).toEqual([]);
  });
});

describe('Vercel API client', () => {
  it('scopes every call to the team and never puts values in its errors', async () => {
    const seen: string[] = [];
    const api = vercelApi('tok', 'team_1', (async (url: string, init?: RequestInit) => {
      seen.push(`${init?.method} ${url} ${(init?.headers as Record<string, string>).authorization}`);
      return new Response(JSON.stringify({ error: { message: 'Not allowed' } }), { status: 403 });
    }) as typeof fetch);
    await expect(api.patch('/v9/projects/p/env/e', { type: 'sensitive', value: 'super-secret-value' })).rejects.toThrow('Not allowed');
    expect(seen).toEqual(['PATCH https://api.vercel.com/v9/projects/p/env/e?teamId=team_1 Bearer tok']);
    await expect(api.patch('/v9/projects/p/env/e', { value: 'super-secret-value' })).rejects.not.toThrow(/super-secret-value/);
  });
});

describe('duplicate projects', () => {
  const live: Project = { id: 'live', name: 'rankpilot', link: { type: 'github', org: 'Acme', repo: 'RankPilot', repoId: 7 } };
  const projects: Record<string, Project> = {
    live,
    dupA: { id: 'dupA', name: 'rank-pilot', link: { type: 'github', org: 'Acme', repo: 'RankPilot', repoId: 7 }, targets: { production: { alias: ['rank-pilot-x.vercel.app'] } } },
    dupB: { id: 'dupB', name: 'rank-pilot-a4pf', link: { type: 'github', org: 'Acme', repo: 'RankPilot', repoId: 7 } },
    shop: { id: 'shop', name: 'rankpilot-www', link: { type: 'github', org: 'Acme', repo: 'RankPilot', repoId: 7 }, targets: { production: { alias: ['rankpilot.example.com'] } } },
    other: { id: 'other', name: 'other', link: { type: 'github', org: 'Acme', repo: 'Other', repoId: 8 } },
  };
  // scope -> the project ids its /v10/projects?repoId=7 answers (a scope the token cannot read answers 403)
  const byScope: Record<string, string[] | null> = { own: ['live', 'dupB'], t1: ['live', 'dupA', 'shop', 'other'], t2: null };
  const fakeFetch = (async (url: string) => {
    const u = new URL(url);
    const scope = u.searchParams.get('teamId') ?? 'own';
    if (u.pathname === '/v2/teams') return Response.json({ teams: [{ id: 't1', slug: 'team-one' }, { id: 't2', slug: 'locked' }] });
    if (u.pathname === '/v10/projects') {
      expect(u.searchParams.get('repoId')).toBe('7');
      const ids = byScope[scope];
      return ids ? Response.json({ projects: ids.map((id) => ({ id })) }) : Response.json({ error: { message: 'Not authorized' } }, { status: 403 });
    }
    const id = decodeURIComponent(u.pathname.split('/').pop()!);
    return projects[id] ? Response.json(projects[id]) : Response.json({ error: { message: 'Not found' } }, { status: 404 });
  }) as typeof fetch;

  it('finds every other project that deploys the same repository, in every scope the token can read', async () => {
    const r = await findDuplicates('tok', live, fakeFetch);
    expect(r.deletable).toEqual([
      { id: 'dupB', name: 'rank-pilot-a4pf', teamId: null, scope: 'your own account' },
      { id: 'dupA', name: 'rank-pilot', teamId: 't1', scope: 'the team "team-one"' },
    ]);
    // a project with a custom domain is reported, never offered for deletion; another repository is ignored
    expect(r.kept).toEqual(['"rankpilot-www" in the team "team-one" (custom domain rankpilot.example.com)']);
    expect(r.scopes).toBe(2);
  });
  it('offers nothing for a project that is not deployed from GitHub', async () => {
    expect(await findDuplicates('tok', { id: 'x', name: 'x' }, fakeFetch)).toEqual({ deletable: [], kept: [], scopes: 0 });
  });
});
