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
 *   3b. Optionally saves DataForSEO API credentials (DATAFORSEO_USERNAME and DATAFORSEO_PASSWORD, both Sensitive; checked
 *      against DataForSEO first): keyword volumes from its free credit, and Google results for the competitor analysis
 *      when no free search service (Serper, SerpAPI) is set up.
 *   4. Optionally adds GitHub logins to ADMIN_GITHUB_LOGINS (the people allowed to sign in to RankPilot; not a secret).
 *      If the project does not expose Vercel's system variables, saves its repository id and production branch
 *      (TICK_OIDC_REPOSITORY_ID, TICK_OIDC_BRANCH; not secrets) so RankPilot can recognise its own heartbeat.
 *   5. Finds every other Vercel project that deploys this same repository, in every Vercel account and team the token
 *      can see, and offers to delete each one that has no custom domain (you type its name to confirm each).
 *   6. Optionally redeploys production so the new values take effect (merging a pull request does the same).
 *
 * Needs a Vercel access token (vercel.com/account/tokens, scoped to the team that owns the projects): pass it as
 * VERCEL_TOKEN or type it when asked (hidden). No value is ever printed, written to disk or sent anywhere but Vercel
 * (and Groq or DataForSEO, to check a new key). Flags: --dry-run (show the plan only).
 * Project names can be changed with RANKPILOT_PROJECT, WEBSITE_PROJECT and VERCEL_TEAM_ID.
 */
import readline from 'node:readline';

export const SECRET_KEYS = [
  'MONGODB_URI', 'GROQ_API_KEY', 'GOOGLE_CLIENT_SECRET', 'GITHUB_APP_CLIENT_SECRET', 'GITHUB_APP_PRIVATE_KEY', 'SESSION_SECRET',
  'GSC_ENCRYPTION_KEY', 'CRON_SECRET', 'API_KEYS', 'SITE_PREVIEW_BYPASS_SECRET', 'SITE_FETCH_TOKEN', 'DATAFORSEO_PASSWORD', 'FIRECRAWL_API_KEY',
  'OPENAI_API_KEY', 'ANTHROPIC_API_KEY', 'REDIS_URL', 'GEMINI_API_KEY', 'OPENROUTER_API_KEY', 'OLLAMA_API_KEY', 'OLLAMA_BASE_URL',
  'SERPER_API_KEY', 'SERPAPI_API_KEY', 'SEARXNG_URL', 'BRAVE_SEARCH_API_KEY', 'BING_WEBMASTER_API_KEY', 'PAGESPEED_API_KEY',
  'GOOGLE_ADS_REFRESH_TOKEN', 'APIFY_TOKEN',
] as const;

export interface EnvVar {
  id: string;
  key: string;
  type: string;
  target: string[];
  gitBranch?: string;
  /** Vercel's own findings, e.g. "readable-secret" */
  securityIssues?: string[];
}

export interface PlanInput {
  envs: EnvVar[];
  /** the website project: whether its previews are protected, and the automation bypasses it already has */
  website: { name: string; protectedPreviews: boolean; bypassCount: number } | null;
  /** other projects that deploy the same repository and have no custom domain, in any scope the token can see */
  duplicates: Duplicate[];
  replaceGroqKey: boolean;
  /** DataForSEO API credentials were typed (saved as DATAFORSEO_USERNAME and DATAFORSEO_PASSWORD) */
  saveDataForSeo?: boolean;
  /** GitHub logins to add to ADMIN_GITHUB_LOGINS (the people allowed to sign in) */
  allowLogins?: string[];
  /** RankPilot's own repository, for the heartbeat check; it only needs saving when Vercel does not expose it */
  heartbeat?: { exposesSystemEnvs: boolean; repoId: string | null; branch: string } | null;
}

export interface Duplicate {
  id: string;
  name: string;
  teamId: string | null;
  /** the Vercel account or team it is in, for the person reading the plan */
  scope: string;
}

export type Step =
  | { kind: 'make_sensitive'; key: string; id: string; target: string[]; gitBranch?: string }
  | { kind: 'replace_groq' }
  | { kind: 'dataforseo' }
  | { kind: 'preview_bypass'; website: string; reuse: boolean }
  | { kind: 'heartbeat_repo'; repoId: string; branch: string }
  | { kind: 'allow_logins'; logins: string[] }
  | { kind: 'delete_duplicate'; project: Duplicate };

/** The changes to make, from what the projects look like now. Pure: unit-tested. */
export function planSetup(i: PlanInput): Step[] {
  const steps: Step[] = [];
  for (const e of i.envs) {
    // a known secret, or one Vercel itself flags as a readable secret
    const secret = (SECRET_KEYS as readonly string[]).includes(e.key) || Boolean(e.securityIssues?.includes('readable-secret'));
    if (!secret || e.type === 'sensitive') continue;
    if (e.key === 'GROQ_API_KEY' && i.replaceGroqKey) continue; // replaced below, as Sensitive
    if ((e.key === 'DATAFORSEO_PASSWORD' || e.key === 'DATAFORSEO_USERNAME') && i.saveDataForSeo) continue; // replaced below
    const target = e.target.filter((t) => t === 'production' || t === 'preview');
    if (target.length) steps.push({ kind: 'make_sensitive', key: e.key, id: e.id, target, ...(e.gitBranch ? { gitBranch: e.gitBranch } : {}) });
  }
  if (i.replaceGroqKey) steps.push({ kind: 'replace_groq' });
  if (i.saveDataForSeo) steps.push({ kind: 'dataforseo' });
  const hasBypass = i.envs.some((e) => e.key === 'SITE_PREVIEW_BYPASS_SECRET');
  if (i.website?.protectedPreviews && !hasBypass) steps.push({ kind: 'preview_bypass', website: i.website.name, reuse: i.website.bypassCount > 0 });
  if (i.allowLogins?.length) steps.push({ kind: 'allow_logins', logins: i.allowLogins });
  const h = i.heartbeat;
  if (h && !h.exposesSystemEnvs && h.repoId && !i.envs.some((e) => e.key === 'TICK_OIDC_REPOSITORY_ID')) steps.push({ kind: 'heartbeat_repo', repoId: h.repoId, branch: h.branch });
  for (const d of i.duplicates) steps.push({ kind: 'delete_duplicate', project: d });
  return steps;
}

export function describeStep(s: Step): string {
  switch (s.kind) {
    case 'make_sensitive':
      return `Re-save ${s.key} as Sensitive (${s.target.join(' + ')})`;
    case 'replace_groq':
      return 'Replace GROQ_API_KEY with your new Groq key (Sensitive), and record today in GROQ_KEY_SET_AT';
    case 'dataforseo':
      return 'Save your DataForSEO API login and password as DATAFORSEO_USERNAME and DATAFORSEO_PASSWORD (Sensitive)';
    case 'preview_bypass':
      return `${s.reuse ? 'Use the existing' : 'Create a'} Protection Bypass for Automation on "${s.website}" and save it as SITE_PREVIEW_BYPASS_SECRET (Sensitive)`;
    case 'allow_logins':
      return `Allow ${s.logins.join(', ')} to sign in to RankPilot (added to ADMIN_GITHUB_LOGINS)`;
    case 'heartbeat_repo':
      return `Save the repository id (${s.repoId}) and production branch (${s.branch}) so the heartbeat is recognised`;
    case 'delete_duplicate':
      return `Delete the duplicate project "${s.project.name}" in ${s.project.scope} (it deploys this same repository; you confirm by typing its name)`;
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

export interface Project {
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

/**
 * Saves a variable: an existing one is edited in place (value, type and targets; Vercel allows changing the type),
 * a new one is created. If the edit is refused, it is overwritten instead. Nothing is ever deleted first.
 */
async function saveVar(api: Api, projectId: string, envs: EnvVar[], key: string, value: string, type: 'sensitive' | 'encrypted', target: string[]): Promise<void> {
  const cur = envs.find((e) => e.key === key && !e.gitBranch);
  if (cur) {
    try {
      await api.patch(`/v9/projects/${enc(projectId)}/env/${enc(cur.id)}`, { key, type, value, target });
      return;
    } catch {
      // fall through to the overwrite
    }
  }
  await api.post(`/v10/projects/${enc(projectId)}/env?upsert=true`, { key, value, type, target });
}

/** An ordinary setting (not a secret). */
const upsertSetting = (api: Api, projectId: string, key: string, value: string, target: string[], envs: EnvVar[] = []) => saveVar(api, projectId, envs, key, value, 'encrypted', target);

async function makeSensitive(api: Api, projectId: string, s: Extract<Step, { kind: 'make_sensitive' }>): Promise<void> {
  const cur = await api.get<{ value?: string }>(`/v1/projects/${enc(projectId)}/env/${enc(s.id)}`);
  const value = cur.value ?? '';
  if (!value) throw new VercelError(0, `${s.key} has no readable value; set it again by hand as Sensitive`);
  try {
    await api.patch(`/v9/projects/${enc(projectId)}/env/${enc(s.id)}`, { key: s.key, type: 'sensitive', value, target: s.target, ...(s.gitBranch ? { gitBranch: s.gitBranch } : {}) });
  } catch {
    // if the type cannot change in place, override it with the same value. Never delete first: a failed re-add would
    // leave production without the variable. If both fail, the variable stays exactly as it was.
    await upsertSensitive(api, projectId, s.key, value, s.target);
  }
}

/** A GitHub login: letters, digits and single hyphens, at most 39 characters. */
export const isGithubLogin = (s: string) => /^[a-z\d](?:[a-z\d]|-(?=[a-z\d])){0,38}$/i.test(s);

/** Adds logins to ADMIN_GITHUB_LOGINS, keeping everyone already on it (compared without case). */
export function mergeLogins(current: string, add: string[]): string {
  const list = current.split(',').map((x) => x.trim()).filter(Boolean);
  for (const l of add) if (!list.some((x) => x.toLowerCase() === l.toLowerCase())) list.push(l);
  return list.join(',');
}

async function allowLogins(api: Api, projectId: string, envs: EnvVar[], logins: string[]): Promise<void> {
  const cur = envs.find((e) => e.key === 'ADMIN_GITHUB_LOGINS');
  if (!cur) return upsertSetting(api, projectId, 'ADMIN_GITHUB_LOGINS', mergeLogins('', logins), ['production', 'preview'], envs);
  const value = (await api.get<{ value?: string }>(`/v1/projects/${enc(projectId)}/env/${enc(cur.id)}`)).value ?? '';
  await api.patch(`/v9/projects/${enc(projectId)}/env/${enc(cur.id)}`, { key: cur.key, type: cur.type === 'sensitive' ? 'sensitive' : 'encrypted', value: mergeLogins(value, logins), target: cur.target });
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

/**
 * Every other project that deploys the same repository, in each Vercel scope the token can see (its own account and
 * every team it belongs to). Those with a custom domain are reported, never offered for deletion.
 */
export async function findDuplicates(token: string, rp: Project, fetchImpl: typeof fetch = fetch): Promise<{ deletable: Duplicate[]; kept: string[]; scopes: number }> {
  const link = rp.link;
  if (link?.type !== 'github' || (link.repoId == null && !(link.org && link.repo))) return { deletable: [], kept: [], scopes: 0 };
  const filter = link.repoId != null ? `repoId=${enc(String(link.repoId))}` : `repoUrl=${enc(`https://github.com/${link.org}/${link.repo}`)}`;
  const teams = (await vercelApi(token, null, fetchImpl).get<{ teams?: { id: string; slug: string }[] }>('/v2/teams?limit=100').catch(() => ({ teams: [] }))).teams ?? [];
  const scopes: { id: string | null; slug: string }[] = [{ id: null, slug: 'your own account' }, ...teams.map((t) => ({ id: t.id, slug: `the team "${t.slug}"` }))];
  const seen = new Set([rp.id]);
  const deletable: Duplicate[] = [];
  const kept: string[] = [];
  let readable = 0;
  for (const sc of scopes) {
    const api = vercelApi(token, sc.id, fetchImpl);
    const list = await api.get<{ projects?: { id: string }[] }>(`/v10/projects?${filter}&limit=100`).catch(() => null);
    if (!list) continue;
    readable++;
    for (const { id } of list.projects ?? []) {
      if (seen.has(id)) continue;
      seen.add(id);
      const p = await project(api, id).catch(() => null);
      const same = p?.link && (link.repoId != null ? String(p.link.repoId) === String(link.repoId) : p.link.org === link.org && p.link.repo === link.repo);
      if (!p || !same) continue;
      const domains = (p.targets?.production?.alias ?? []).filter((a) => !a.endsWith('.vercel.app'));
      if (domains.length) kept.push(`"${p.name}" in ${sc.slug} (custom domain ${domains.join(', ')})`);
      else deletable.push({ id: p.id, name: p.name, teamId: sc.id, scope: sc.slug });
    }
  }
  return { deletable, kept, scopes: readable };
}

async function checkGroqKey(key: string, fetchImpl: typeof fetch = fetch): Promise<boolean | null> {
  try {
    const res = await fetchImpl('https://api.groq.com/openai/v1/models', { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(15_000) });
    return res.ok ? true : res.status === 401 || res.status === 403 ? false : null;
  } catch {
    return null;
  }
}

/** true = DataForSEO accepted the login (a free account call), false = it rejected it, null = it could not be reached. */
export async function checkDataForSeo(login: string, password: string, fetchImpl: typeof fetch = fetch): Promise<boolean | null> {
  try {
    const res = await fetchImpl('https://api.dataforseo.com/v3/appendix/user_data', { headers: { authorization: `Basic ${Buffer.from(`${login}:${password}`).toString('base64')}` }, signal: AbortSignal.timeout(15_000) });
    if (res.status === 401 || res.status === 403) return false;
    if (!res.ok) return null;
    const body = (await res.json().catch(() => null)) as { status_code?: number } | null;
    return body?.status_code === 20000 ? true : body?.status_code === 40100 ? false : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------------------------------------------ prompts

// One reader for the whole run, with a queue: answers typed, pasted or piped ahead wait for their question instead of
// being dropped. When the input ends, every remaining question gets an empty answer (which changes nothing).
let rl: readline.Interface | null = null;
let muted = false;
let ended = false;
const ahead: string[] = [];
const waiting: ((line: string) => void)[] = [];

function reader(): readline.Interface {
  if (rl) return rl;
  rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: Boolean(process.stdin.isTTY) });
  rl.setPrompt('');
  rl.on('line', (line) => (waiting.length ? waiting.shift()!(line) : ahead.push(line)));
  rl.on('close', () => {
    ended = true;
    while (waiting.length) waiting.shift()!('');
  });
  const r = rl as unknown as { _writeToOutput: (s: string) => void; output: NodeJS.WritableStream };
  const write = r._writeToOutput.bind(rl);
  // while a hidden answer is typed, echo a star per keystroke instead of the characters
  r._writeToOutput = (s: string) => (muted ? (s === '\r\n' || s === '\n' ? undefined : r.output.write('*')) : write(s));
  return rl;
}

function ask(question: string, hidden = false): Promise<string> {
  reader();
  process.stdout.write(question);
  muted = hidden;
  const answer = (line: string) => {
    if (hidden) {
      muted = false;
      process.stdout.write('\n');
    }
    return line.trim();
  };
  if (ahead.length) return Promise.resolve(answer(ahead.shift()!));
  if (ended) return Promise.resolve(answer(''));
  return new Promise((resolve) => waiting.push((line) => resolve(answer(line))));
}

// ------------------------------------------------------------------------------------------------------ main

async function findTeam(token: string): Promise<{ id: string | null; label: string }> {
  if (process.env.VERCEL_TEAM_ID) return { id: process.env.VERCEL_TEAM_ID, label: `the team ${process.env.VERCEL_TEAM_ID}` };
  const name = process.env.RANKPILOT_PROJECT ?? 'rankpilot';
  if (await project(vercelApi(token, null), name).catch(() => null)) return { id: null, label: 'your own account' };
  const teams = await vercelApi(token, null).get<{ teams?: { id: string; slug: string }[] }>('/v2/teams').catch(() => ({ teams: [] }));
  for (const t of teams.teams ?? []) if (await project(vercelApi(token, t.id), name).catch(() => null)) return { id: t.id, label: `the team "${t.slug}"` };
  throw new VercelError(404, `No team this token can see has a project "${name}". Create the token in the team that owns RankPilot.`);
}

async function main(): Promise<void> {
  const dry = process.argv.includes('--dry-run');
  console.log('RankPilot: one-time Vercel setup. Nothing is changed until you confirm.\n');
  const token = process.env.VERCEL_TOKEN || (await ask('Vercel access token (vercel.com/account/tokens; hidden): ', true));
  if (!token) throw new Error('A Vercel token is needed.');
  const team = await findTeam(token);
  const api = vercelApi(token, team.id);
  const rp = await project(api, process.env.RANKPILOT_PROJECT ?? 'rankpilot');
  if (!rp) throw new Error('The RankPilot project was not found.');
  // shown before anything changes, so a person can stop if this is not the live project (VERCEL_TEAM_ID picks another)
  console.log(`Project "${rp.name}" in ${team.label}${rp.targets?.production?.alias?.length ? `, production at ${rp.targets.production.alias.join(', ')}` : ''}.`);
  const web = await project(api, process.env.WEBSITE_PROJECT ?? 'homz-realtor');
  // only a project that deploys this same repository, with no custom domain, is offered for deletion
  const dups = await findDuplicates(token, rp);
  const envs = (await api.get<{ envs: EnvVar[] }>(`/v10/projects/${enc(rp.id)}/env`)).envs ?? [];

  const groq = await ask('Paste a NEW Groq API key from your own Groq account (console.groq.com > API Keys), or press Enter to keep the current one (hidden): ', true);
  if (groq) {
    const ok = await checkGroqKey(groq);
    if (ok === false) throw new Error('Groq rejected that key. Nothing was changed.');
    console.log(ok ? 'Groq accepted the key.' : 'Groq could not be reached to check the key; it will be saved anyway.');
  }
  const dfsLogin = await ask('DataForSEO API login (optional: with SERPER_API_KEY or SERPAPI_API_KEY set, the competitor analysis already gets Google results for free; DataForSEO is used for that only when no free service is set up or SEO_RESEARCH_PROVIDER=dataforseo). app.dataforseo.com > API Access, not your website password. Press Enter to skip: ');
  const dfsPassword = dfsLogin ? await ask('DataForSEO API password (hidden): ', true) : '';
  if (dfsLogin) {
    if (!dfsPassword) throw new Error('A DataForSEO login needs its API password. Nothing was changed.');
    const ok = await checkDataForSeo(dfsLogin, dfsPassword);
    if (ok === false) throw new Error('DataForSEO rejected that login. Nothing was changed.');
    console.log(ok ? 'DataForSEO accepted the login.' : 'DataForSEO could not be reached to check the login; it will be saved anyway.');
  }
  const loginsIn = (await ask('GitHub logins to allow into RankPilot, comma separated (e.g. a new teammate), or press Enter to skip: ')).split(',').map((x) => x.trim()).filter(Boolean);
  const badLogin = loginsIn.find((l) => !isGithubLogin(l));
  if (badLogin) throw new Error(`"${badLogin}" is not a GitHub login. Nothing was changed.`);
  const steps = planSetup({
    envs,
    website: web ? { name: web.name, protectedPreviews: Boolean(web.ssoProtection || web.passwordProtection), bypassCount: Object.values(web.protectionBypass ?? {}).filter((v) => v.scope === 'automation-bypass').length } : null,
    duplicates: dups.deletable,
    replaceGroqKey: Boolean(groq),
    saveDataForSeo: Boolean(dfsLogin && dfsPassword),
    allowLogins: loginsIn,
    heartbeat: rp.link?.type === 'github' ? { exposesSystemEnvs: rp.autoExposeSystemEnvs !== false, repoId: rp.link.repoId != null ? String(rp.link.repoId) : null, branch: rp.link.productionBranch || 'main' } : null,
  });
  if (!web) console.log(`(The website project "${process.env.WEBSITE_PROJECT ?? 'homz-realtor'}" was not found, so the preview bypass is skipped.)`);
  for (const k of dups.kept) console.log(`(Also deploys this repository, kept because it has a custom domain: ${k}.)`);
  console.log(`(Looked for other projects that deploy this repository in ${dups.scopes} Vercel account${dups.scopes === 1 ? '' : 's'} or team${dups.scopes === 1 ? '' : 's'} this token can read. Accounts it cannot read are not checked: the Vercel comment on each pull request lists every project that builds it.)`);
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
        await saveVar(api, rp.id, envs, 'GROQ_API_KEY', groq, 'sensitive', ['production', 'preview']);
        await upsertSetting(api, rp.id, 'GROQ_KEY_SET_AT', new Date().toISOString().slice(0, 10), ['production', 'preview'], envs);
      } else if (s.kind === 'dataforseo') {
        await saveVar(api, rp.id, envs, 'DATAFORSEO_USERNAME', dfsLogin, 'sensitive', ['production', 'preview']);
        await saveVar(api, rp.id, envs, 'DATAFORSEO_PASSWORD', dfsPassword, 'sensitive', ['production', 'preview']);
      } else if (s.kind === 'allow_logins') {
        await allowLogins(api, rp.id, envs, s.logins);
      } else if (s.kind === 'heartbeat_repo') {
        await upsertSetting(api, rp.id, 'TICK_OIDC_REPOSITORY_ID', s.repoId, ['production', 'preview'], envs);
        await upsertSetting(api, rp.id, 'TICK_OIDC_BRANCH', s.branch, ['production', 'preview'], envs);
      }
      else if (s.kind === 'preview_bypass') await saveVar(api, rp.id, envs, 'SITE_PREVIEW_BYPASS_SECRET', await previewBypass(api, web!), 'sensitive', ['production']);
      else if (s.kind === 'delete_duplicate') {
        if ((await ask(`Type ${s.project.name} to delete that project in ${s.project.scope} (Enter to keep it): `)) !== s.project.name) {
          console.log(`  kept "${s.project.name}"`);
          continue;
        }
        await vercelApi(token, s.project.teamId).del(`/v9/projects/${enc(s.project.id)}`);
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
  main()
    .catch((e) => {
      console.error(`Stopped: ${(e as Error).message}`);
      process.exitCode = 1;
    })
    .finally(() => rl?.close());
}
