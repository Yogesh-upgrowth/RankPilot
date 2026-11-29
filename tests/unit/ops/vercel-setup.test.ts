import { describe, expect, it } from 'vitest';
import { describeStep, planSetup, vercelApi, type EnvVar } from '../../../scripts/ops/vercel-setup';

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
    const steps = planSetup({ envs, website: null, duplicate: null, replaceGroqKey: false });
    expect(steps.map((s) => (s.kind === 'make_sensitive' ? s.key : s.kind))).toEqual(['MONGODB_URI', 'GROQ_API_KEY', 'GOOGLE_CLIENT_SECRET', 'GITHUB_APP_CLIENT_SECRET', 'GITHUB_APP_PRIVATE_KEY']);
  });
  it('replaces the Groq key instead of re-saving the old one, and sets up the preview bypass when previews are protected', () => {
    const steps = planSetup({ envs, website: { name: 'homz-realtor', protectedPreviews: true, bypassCount: 0 }, duplicate: { name: 'rank-pilot' }, replaceGroqKey: true });
    const kinds = steps.map((s) => s.kind);
    expect(kinds.filter((k) => k === 'make_sensitive')).toHaveLength(4);
    expect(kinds.slice(-3)).toEqual(['replace_groq', 'preview_bypass', 'delete_duplicate']);
    expect(describeStep(steps.at(-2)!)).toMatch(/Create a Protection Bypass for Automation on "homz-realtor"/);
  });
  it('saves the repository id for the heartbeat only when Vercel does not expose it, and only once', () => {
    const hb = (exposesSystemEnvs: boolean) => ({ exposesSystemEnvs, repoId: '42', branch: 'main' });
    const base = { envs: [] as EnvVar[], website: null, duplicate: null, replaceGroqKey: false };
    expect(planSetup({ ...base, heartbeat: hb(true) })).toEqual([]);
    expect(planSetup({ ...base, heartbeat: hb(false) })).toEqual([{ kind: 'heartbeat_repo', repoId: '42', branch: 'main' }]);
    expect(planSetup({ ...base, envs: [env('TICK_OIDC_REPOSITORY_ID', 'encrypted')], heartbeat: hb(false) })).toEqual([]);
    expect(planSetup({ ...base, heartbeat: { exposesSystemEnvs: false, repoId: null, branch: 'main' } })).toEqual([]);
  });
  it('drops the development target (Sensitive variables cannot have it) and skips what is already done', () => {
    const steps = planSetup({ envs: [env('MONGODB_URI', 'encrypted', ['production', 'preview', 'development']), env('SITE_PREVIEW_BYPASS_SECRET', 'sensitive', ['production'])], website: { name: 'w', protectedPreviews: true, bypassCount: 1 }, duplicate: null, replaceGroqKey: false });
    expect(steps).toEqual([{ kind: 'make_sensitive', key: 'MONGODB_URI', id: 'id-MONGODB_URI', target: ['production', 'preview'] }]);
    expect(planSetup({ envs: [env('MONGODB_URI', 'sensitive')], website: { name: 'w', protectedPreviews: false, bypassCount: 0 }, duplicate: null, replaceGroqKey: false })).toEqual([]);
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
