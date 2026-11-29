/**
 * One-time Vercel setup for RankPilot, in one command:  npm run setup:vercel
 *
 * What it does (it shows the plan and asks before changing anything):
 *   1. Re-saves every secret of the RankPilot project as "Sensitive" (write-only: Vercel never shows it again and
 *      flags it no more as a readable secret). Values are read from Vercel and written back to Vercel, in memory.
 *   2. Optionally replaces GROQ_API_KEY with a new key from your own Groq account (typed hidden, checked against Groq),
 *      and records the day in GROQ_KEY_SET_AT (not a secret) so the status page can tell the key was replaced.
 *   3. Creates the website project's "Protection Bypass for Automation" (or reuses one) and saves it in RankPilot as
 *      SITE_PREVIEW_BYPASS_SECRET (Sensitive), so the closed loop can open protected previews before it merges.
 *   4. If the project does not expose Vercel's system variables, saves its repository id and production branch
 *      (TICK_OIDC_REPOSITORY_ID, TICK_OIDC_BRANCH; not secrets) so RankPilot can recognise its own heartbeat.
 *   5. Offers to delete the duplicate project (only when it deploys the same repository; you type its name to confirm).
 *   6. Optionally redeploys production so the new values take effect (merging a pull request does the same).
 *
 * Needs a Vercel access token (vercel.com/account/tokens, scoped to the team that owns the projects): pass it as
 * VERCEL_TOKEN or type it when asked (hidden). No value is ever printed, written to disk or sent anywhere but Vercel
 * (and Groq, to check a new Groq key). Flags: --dry-run (show the plan only).
 * Project names can be changed with RANKPILOT_PROJECT, WEBSITE_PROJECT, DUPLICATE_PROJECT and VERCEL_TEAM_ID.
 */
import readline from 'node:readline';

export const SECRET_KEYS = [
  'MONGODB_URI', 'GROQ_API_KEY', 'GOOGLE_CLIENT_SECRET', 'GITHUB_APP_CLIENT_SECRET', 'GITHUB_APP_PRIVATE_KEY', 'SESSION_SECRET',
  'GSC_ENCRYPTION_KEY', 'CRON_SECRET', 'API_KEYS', 'SITE_PREVIEW_BYPASS_SECRET', 'DATAFORSEO_PASSWORD', 'FIRECRAWL_API_KEY',
  'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'REDIS_URL',
] as const;

export interface EnvVar {
  id: string;
  key: string;
  type: string;
  target: string[];
}

export interface PlanInput {
  envs: EnvVar[];
  /** the website project: whether its previews are protected, and the automation bypasses it already has */
  website: { name: string; protectedPreviews: boolean; bypassCount: number } | null;
  /** a second project that deploys the same repository, if any */
  duplicate: { name: string } | null;
  replaceGroqKey: boolean;
  /** RankPilot's own repository, for the heartbeat check; it only needs saving when Vercel does not expose it */
  heartbeat?: { exposesSystemEnvs: boolean; repoId: string | null; branch: string } | null;
}

export type Step =
  | { kind: 'make_sensitive'; key: string; id: string; target: string[] }
  | { kind: 'replace_groq' }
  | { kind: 'preview_bypass'; website: string; reuse: boolean }
  | { kind: 'heartbeat_repo'; repoId: string; branch: string }
  | { kind: 'delete_duplicate'; name: string };

/** The changes to make, from what the projects look like now. Pure: unit-tested. */
export function planSetup(i: PlanInput): Step[] {
  const steps: Step[] = [];
  for (const e of i.envs) {
    if (!(SECRET_KEYS as readonly string[]).includes(e.key) || e.type === 'sensitive') continue;
    if (e.key === 'GROQ_API_KEY' && i.replaceGroqKey) continue; // replaced below, as Sensitive
    const target = e.target.filter((t) => t === 'production' || t === 'preview');
    if (target.length) steps.push({ kind: 'make_sensitive', key: e.key, id: e.id, target });
  }
  if (i.replaceGroqKey) steps.push({ kind: 'replace_groq' });
  const hasBypass = i.envs.some((e) => e.key === 'SITE_PREVIEW_BYPASS_SECRET');
  if (i.website?.protectedPreviews && !hasBypass) steps.push({ kind: 'preview_bypass', website: i.website.name, reuse: i.website.bypassCount > 0 });
  const h = i.heartbeat;
  if (h && !h.exposesSystemEnvs && h.repoId && !i.envs.some((e) => e.key === 'TICK_OIDC_REPOSITORY_ID')) steps.push({ kind: 'heartbeat_repo', repoId: h.repoId, branch: h.branch });
  if (i.duplicate) steps.push({ kind: 'delete_duplicate', name: i.duplicate.name });
  return steps;
}

export function describeStep(s: Step): string {
  switch (s.kind) {
    case 'make_sensitive':
      return `Re-save ${s.key} as Sensitive (${s.target.join(' + ')})`;
    case 'replace_groq':
      return 'Replace GROQ_API_KEY with your new Groq key (Sensitive), and record today in GROQ_KEY_SET_AT';
    case 'preview_bypass':
      return `${s.reuse ? 'Use the existing' : 'Create a'} Protection Bypass for Automation on "${s.website}" and save it as SITE_PREVIEW_BYPASS_SECRET (Sensitive)`;
    case 'heartbeat_repo':
      return `Save the repository id (${s.repoId}) and production branch (${s.branch}) so the heartbeat is recognised`;
    case 'delete_duplicate':
      return `Delete the duplicate project "${s.name}" (you confirm by typing its name)`;
  }
}

// ------------------------------------------------------------------------------------------------------ Vercel API

export class VercelError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
  }
}

export function vercelApi(token: string, teamId: string | null, fetchImpl: typeof fetch = fetch) {
  const call = async <T>(method: string, path: string, body?: unknown): Promise<T> => {
    const sep = path.includes('?') ? '&' : '?';
    const url = `https://api.vercel.com${path}${teamId ? `${sep}teamId=${encodeURIComponent(teamId)}` : ''}`;
    const res = await fetchImpl(url, { method, headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
    const text = await res.text();
    const json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    // Vercel's error messages never contain variable values; ours never add them
    if (!res.ok) throw new VercelError(res.status, String((json.error as { message?: string } | undefined)?.message ?? `HTTP ${res.status}`));
    return json as T;
  };
  return {
    get: <T>(p: string) => call<T>('GET', p),
    post: <T>(p: string, b: unknown) => call<T>('POST', p, b),
    patch: <T>(p: string, b: unknown) => call<T>('PATCH', p, b),
    del: <T>(p: string) => call<T>('DELETE', p),
  };
}

type Api = ReturnType<typeof vercelApi>;

interface Project {
  id: string;
  name: string;
  link?: { type?: string; repo?: string; org?: string; repoId?: number | string; productionBranch?: string };
  autoExposeSystemEnvs?: boolean;
  ssoProtection?: { deploymentType?: string } | null;
  passwordProtection?: { deploymentType?: string } | null;
  protectionBypass?: Record<string, { scope?: string }>;
  targets?: { production?: { alias?: string[] } };
}

const enc = encodeURIComponent;

async function project(api: Api, name: string): Promise<Project | null> {
  try {
    return await api.get<Project>(`/v9/projects/${enc(name)}`);
  } catch (e) {
    if (e instanceof VercelError && e.status === 404) return null;
    throw e;
  }
}

async function upsertSensitive(api: Api, projectId: string, key: string, value: string, target: string[]): Promise<void> {
  await api.post(`/v10/projects/${enc(projectId)}/env?upsert=true`, { key, value, type: 'sensitive', target });
}

/** An ordinary setting (not a secret). */
async function upsertSetting(api: Api, projectId: string, key: string, value: string, target: string[]): Promise<void> {
  await api.post(`/v10/projects/${enc(projectId)}/env?upsert=true`, { key, value, type: 'encrypted', target });
}

async function makeSensitive(api: Api, projectId: string, s: Extract<Step, { kind: 'make_sensitive' }>): Promise<void> {
  const cur = await api.get<{ value?: string }>(`/v1/projects/${enc(projectId)}/env/${enc(s.id)}`);
  const value = cur.value ?? '';
  if (!value) throw new VercelError(0, `${s.key} has no readable value; set it again by hand as Sensitive`);
  try {
    await api.patch(`/v9/projects/${enc(projectId)}/env/${enc(s.id)}`, { type: 'sensitive', value, target: s.target });
  } catch {
    // if the type cannot change in place, override it with the same value. Never delete first: a failed re-add would
    // leave production without the variable. If both fail, the variable stays exactly as it was.
    await upsertSensitive(api, projectId, s.key, value, s.target);
  }
}

/** The website's automation bypass: an existing one, or a new one. Never printed. */
async function previewBypass(api: Api, website: Project): Promise<string> {
  const existing = Object.entries(website.protectionBypass ?? {}).find(([, v]) => v.scope === 'automation-bypass')?.[0];
  if (existing) return existing;
  const r = await api.patch<{ protectionBypass?: Record<string, { scope?: string }> }>(`/v1/projects/${enc(website.id)}/protection-bypass`, { generate: { note: 'RankPilot preview check (closed loop)' } });
  const created = Object.entries(r.protectionBypass ?? {}).find(([, v]) => v.scope === 'automation-bypass')?.[0];
  if (!created) throw new VercelError(0, 'Vercel did not return the new bypass secret');
  return created;
}

async function checkGroqKey(key: string, fetchImpl: typeof fetch = fetch): Promise<boolean | null> {
  try {
    const res = await fetchImpl('https://api.groq.com/openai/v1/models', { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) });
    return res.ok ? true : res.status === 401 || res.status === 403 ? false : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------------------------------------------ prompts

function ask(question: string, hidden = false): Promise<string> {
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  if (hidden) {
    const r = rl as unknown as { _writeToOutput: (s: string) => void; output: NodeJS.WritableStream };
    r._writeToOutput = (s: string) => {
      if (s.includes(question)) r.output.write(s);
      else if (s === '\r\n' || s === '\n') r.output.write(s);
      else r.output.write('*');
    };
  }
  return new Promise((resolve) => rl.question(question, (a) => { rl.close(); if (hidden) process.stdout.write('\n'); resolve(a.trim()); }));
}

// ------------------------------------------------------------------------------------------------------ main

async function findTeam(token: string): Promise<string | null> {
  if (process.env.VERCEL_TEAM_ID) return process.env.VERCEL_TEAM_ID;
  const name = process.env.RANKPILOT_PROJECT ?? 'rankpilot';
  if (await project(vercelApi(token, null), name).catch(() => null)) return null;
  const teams = await vercelApi(token, null).get<{ teams?: { id: string; slug: string }[] }>('/v2/teams').catch(() => ({ teams: [] }));
  for (const t of teams.teams ?? []) if (await project(vercelApi(token, t.id), name).catch(() => null)) return t.id;
  throw new VercelError(404, `No team this token can see has a project "${name}". Create the token in the team that owns RankPilot.`);
}

async function main(): Promise<void> {
  const dry = process.argv.includes('--dry-run');
  console.log('RankPilot: one-time Vercel setup. Nothing is changed until you confirm.\n');
  const token = process.env.VERCEL_TOKEN || (await ask('Vercel access token (vercel.com/account/tokens; hidden): ', true));
  if (!token) throw new Error('A Vercel token is needed.');
  const teamId = await findTeam(token);
  const api = vercelApi(token, teamId);
  const rp = await project(api, process.env.RANKPILOT_PROJECT ?? 'rankpilot');
  if (!rp) throw new Error('The RankPilot project was not found.');
  const web = await project(api, process.env.WEBSITE_PROJECT ?? 'homz-realtor');
  const dupName = process.env.DUPLICATE_PROJECT ?? 'rank-pilot';
  const dupProject = dupName && dupName !== rp.name ? await project(api, dupName) : null;
  // only a project that deploys the same repository, with no custom domain, is offered for deletion
  const sameRepo = dupProject && dupProject.link?.repo && dupProject.link.repo === rp.link?.repo && dupProject.link.org === rp.link?.org;
  const customDomain = (dupProject?.targets?.production?.alias ?? []).some((a) => !a.endsWith('.vercel.app'));
  const envs = (await api.get<{ envs: EnvVar[] }>(`/v10/projects/${enc(rp.id)}/env`)).envs ?? [];

  const groq = await ask('Paste a NEW Groq API key from your own Groq account (console.groq.com > API Keys), or press Enter to keep the current one (hidden): ', true);
  if (groq) {
    const ok = await checkGroqKey(groq);
    if (ok === false) throw new Error('Groq rejected that key. Nothing was changed.');
    console.log(ok ? 'Groq accepted the key.' : 'Groq could not be reached to check the key; it will be saved anyway.');
  }
  const steps = planSetup({
    envs,
    website: web ? { name: web.name, protectedPreviews: Boolean(web.ssoProtection || web.passwordProtection), bypassCount: Object.values(web.protectionBypass ?? {}).filter((v) => v.scope === 'automation-bypass').length } : null,
    duplicate: dupProject && sameRepo && !customDomain ? { name: dupProject.name } : null,
    replaceGroqKey: Boolean(groq),
    heartbeat: rp.link?.type === 'github' ? { exposesSystemEnvs: rp.autoExposeSystemEnvs !== false, repoId: rp.link.repoId != null ? String(rp.link.repoId) : null, branch: rp.link.productionBranch || 'main' } : null,
  });
  if (!web) console.log(`(The website project "${process.env.WEBSITE_PROJECT ?? 'homz-realtor'}" was not found, so the preview bypass is skipped.)`);
  if (!steps.length) {
    console.log('Nothing to do: every secret is already Sensitive, the preview bypass is set and the heartbeat is recognised.');
    return;
  }
  console.log('\nPlan:');
  steps.forEach((s, n) => console.log(`  ${n + 1}. ${describeStep(s)}`));
  if (dry) {
    console.log('\nDry run: nothing was changed.');
    return;
  }
  if ((await ask('\nApply these changes? Type yes to continue: ')).toLowerCase() !== 'yes') {
    console.log('Nothing was changed.');
    return;
  }
  let failures = 0;
  for (const s of steps) {
    try {
      if (s.kind === 'make_sensitive') await makeSensitive(api, rp.id, s);
      else if (s.kind === 'replace_groq') {
        await upsertSensitive(api, rp.id, 'GROQ_API_KEY', groq, ['production', 'preview']);
        await upsertSetting(api, rp.id, 'GROQ_KEY_SET_AT', new Date().toISOString().slice(0, 10), ['production', 'preview']);
      } else if (s.kind === 'heartbeat_repo') {
        await upsertSetting(api, rp.id, 'TICK_OIDC_REPOSITORY_ID', s.repoId, ['production', 'preview']);
        await upsertSetting(api, rp.id, 'TICK_OIDC_BRANCH', s.branch, ['production', 'preview']);
      }
      else if (s.kind === 'preview_bypass') await upsertSensitive(api, rp.id, 'SITE_PREVIEW_BYPASS_SECRET', await previewBypass(api, web!), ['production']);
      else if (s.kind === 'delete_duplicate') {
        if ((await ask(`Type ${s.name} to delete that project (Enter to keep it): `)) !== s.name) {
          console.log(`  kept "${s.name}"`);
          continue;
        }
        await api.del(`/v9/projects/${enc(dupProject!.id)}`);
      }
      console.log(`  done: ${describeStep(s)}`);
    } catch (e) {
      failures++;
      console.log(`  FAILED: ${describeStep(s)}: ${(e as Error).message}`);
    }
  }
  if ((await ask('\nRedeploy production now so the new values take effect? (merging a pull request also does it) [y/N]: ')).toLowerCase().startsWith('y')) {
    const list = await api.get<{ deployments?: { uid: string }[] }>(`/v6/deployments?projectId=${enc(rp.id)}&target=production&state=READY&limit=1`);
    const last = list.deployments?.[0];
    if (last) {
      const d = await api.post<{ url?: string }>('/v13/deployments?forceNew=1', { name: rp.name, deploymentId: last.uid, target: 'production' });
      console.log(`  redeploying: https://${d.url ?? '(see the Vercel dashboard)'}`);
    } else console.log('  no production deployment found to redeploy');
  }
  console.log(failures ? `\n${failures} step(s) failed; the rest were applied. Run it again to retry.` : '\nAll done. The Setup list in RankPilot (/analyze, System status) shows what is left.');
  if (groq) console.log('Last step for the key: delete the OLD key in Groq (console.groq.com > API Keys) once the redeploy is live.');
  if (failures) process.exitCode = 1;
}

if (process.argv[1] && /vercel-setup\.[cm]?[jt]s$/.test(process.argv[1])) {
  main().catch((e) => {
    console.error(`Stopped: ${(e as Error).message}`);
    process.exitCode = 1;
  });
}
