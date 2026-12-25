import crypto from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { z } from 'zod';
import { config } from '../../../config';
import { AppError, ValidationError } from '../../../shared/errors';
import { GithubUserDoc, type LeanDoc } from '../models';
import { ghRequest, githubConfigured, requireGithub } from '../services/githubApi';
import { publishHandoff, publishPage } from '../services/publishService';
import { assertRepo, listFiles, listRepos, openPullRequest, readFile } from '../services/repoService';
import { findPreviewTag, repoSettings, saveRepoSettings } from '../services/repoSettings';
import { clearCookie, readCookie, sessionUserId, SESSION_COOKIE, setCookie, signValue, startSession, STATE_COOKIE, verifyValue } from '../services/session';
import { accessMode, isAdminLogin } from '../../../shared/security/access';

const GITHUB_WEB = 'https://github.com';
const callbackUrl = () => `${config.github.publicBaseUrl}/api/v1/github/callback`;
const safeUser = (u: LeanDoc) => ({ id: String(u._id), login: u.login, avatarUrl: u.avatarUrl ?? null, installations: u.installations ?? [] });

declare module 'express-serve-static-core' {
  interface Request { githubUser?: LeanDoc }
}

/** Loads the signed-in user from the session cookie. Everything that touches a repo sits behind this. */
export async function requireUser(req: Request, _res: Response, next: NextFunction) {
  try {
    requireGithub();
    const id = sessionUserId(req);
    const user = id && /^[a-f\d]{24}$/i.test(id) ? ((await GithubUserDoc.findById(id).lean()) as LeanDoc | null) : null;
    if (!user) throw new AppError(401, 'NOT_SIGNED_IN', 'Sign in with GitHub first.');
    req.githubUser = user;
    next();
  } catch (e) {
    next(e);
  }
}

export const status = async (req: Request, res: Response) => {
  const configured = githubConfigured();
  const id = configured ? sessionUserId(req) : null;
  const user = id && /^[a-f\d]{24}$/i.test(id) ? ((await GithubUserDoc.findById(id).lean()) as LeanDoc | null) : null;
  res.json({
    configured,
    user: user ? { ...safeUser(user), allowed: accessMode() === 'open' || isAdminLogin(user.login) } : null,
    // where a user chooses which repositories RankPilot may use (the same screen as other GitHub integrations)
    installUrl: configured ? `${GITHUB_WEB}/apps/${config.github.slug}/installations/new` : null,
    loginUrl: configured ? '/api/v1/github/login' : null,
  });
};

export const login = async (_req: Request, res: Response) => {
  const g = requireGithub();
  const state = crypto.randomBytes(24).toString('base64url');
  setCookie(res, STATE_COOKIE, signValue({ state, exp: Date.now() + 10 * 60_000 }), 600);
  res.redirect(`${GITHUB_WEB}/login/oauth/authorize?${new URLSearchParams({ client_id: g.clientId!, redirect_uri: callbackUrl(), state })}`);
};

/** GitHub sends the browser here after sign-in and after installing the app on some repositories. */
export const callback = async (req: Request, res: Response) => {
  const g = requireGithub();
  const { code, state } = req.query as { code?: string; state?: string };
  const saved = verifyValue<{ state?: string }>(readCookie(req, STATE_COOKIE));
  clearCookie(res, STATE_COOKIE);
  if (!code || typeof code !== 'string') throw new ValidationError('GitHub did not send a sign-in code.');
  // The code is only used together with the state this browser was given by /login. Coming back from "install the app" has no
  // such state, so that case simply starts a normal sign-in (which also refreshes the list of installations).
  if (!(saved?.state && state === saved.state)) return res.redirect('/api/v1/github/login');

  const tokenRes = await fetch(`${GITHUB_WEB}/login/oauth/access_token`, {
    method: 'POST',
    headers: { Accept: 'application/json', 'Content-Type': 'application/json', 'User-Agent': 'RankPilot' },
    body: JSON.stringify({ client_id: g.clientId, client_secret: g.clientSecret, code, redirect_uri: callbackUrl() }),
    signal: AbortSignal.timeout(20_000),
  }).catch(() => null);
  const tok = (await tokenRes?.json().catch(() => null)) as { access_token?: string } | null;
  if (!tok?.access_token) throw new AppError(400, 'GITHUB_CODE_REJECTED', 'GitHub did not accept the sign-in code. Start again.');

  const me = await ghRequest<{ id: number; login: string; avatar_url?: string }>(tok.access_token, 'GET', '/user');
  // Only the people listed in ADMIN_GITHUB_LOGINS may use this RankPilot: anyone else gets no session and nothing is stored.
  if (config.auth.adminLogins.length && !isAdminLogin(me.login)) return res.redirect('/analyze/?github=denied');
  const inst = await ghRequest<{ installations: { id: number; account?: { login?: string }; repository_selection?: string; app_id?: number }[] }>(tok.access_token, 'GET', '/user/installations?per_page=100');
  const installations = inst.installations.filter((i) => !i.app_id || String(i.app_id) === String(g.appId)).map((i) => ({ id: i.id, account: i.account?.login ?? '', repositorySelection: i.repository_selection ?? 'selected' }));
  const user = (await GithubUserDoc.findOneAndUpdate({ githubId: me.id }, { $set: { login: me.login, avatarUrl: me.avatar_url ?? null, installations, lastLoginAt: new Date() } }, { upsert: true, new: true }).lean()) as LeanDoc;
  startSession(res, String(user._id), me.login);
  res.redirect(`/analyze/?github=${installations.length ? 'connected' : 'install'}`);
};

export const logout = async (_req: Request, res: Response) => {
  clearCookie(res, SESSION_COOKIE);
  res.json({ ok: true });
};

export const ownsInstallation = (u: LeanDoc, id: number) => (u.installations ?? []).some((i: { id: number }) => i.id === id);

/** Every repository the user gave RankPilot access to, across their installations. */
export const repos = async (req: Request, res: Response) => {
  const out: { installationId: number; account: string; fullName: string; defaultBranch: string; private: boolean }[] = [];
  for (const i of req.githubUser!.installations ?? []) {
    for (const r of await listRepos(i.id)) out.push({ installationId: i.id, account: i.account, ...r });
  }
  res.json({ repos: out });
};

export const pullRequestBody = z.object({
  installationId: z.number().int().positive(),
  repo: z.string().min(3).max(201),
  base: z.string().min(1).max(100).optional(),
  branch: z.string().regex(/^rankpilot\/[A-Za-z0-9._\-/]{1,80}$/, 'Branch must start with rankpilot/'),
  title: z.string().trim().min(3).max(200),
  body: z.string().trim().max(20_000).default(''),
  files: z.array(z.object({ path: z.string().min(1).max(300), content: z.string().max(600_000) })).min(1).max(20),
});

export const createPullRequest = async (req: Request, res: Response) => {
  const b = req.body as z.infer<typeof pullRequestBody>;
  if (!ownsInstallation(req.githubUser!, b.installationId)) throw new AppError(403, 'NOT_YOUR_INSTALLATION', 'That GitHub installation is not connected to your account.');
  assertRepo(b.repo);
  // the repo must be one the installation can actually reach (this also stops a crafted owner/name outside the user's choice)
  const reachable = (await listRepos(b.installationId)).some((r) => r.fullName.toLowerCase() === b.repo.toLowerCase());
  if (!reachable) throw new AppError(403, 'REPO_NOT_GRANTED', 'RankPilot has not been given access to that repository. Add it on GitHub, then try again.');
  res.status(201).json(await openPullRequest(b));
};

export const publishBody = z.object({
  handoffId: z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id'),
  pageUrl: z.string().url().max(2000),
  installationId: z.number().int().positive(),
  repo: z.string().min(3).max(201),
  base: z.string().min(1).max(100).optional(),
  /** a pull request is only opened when this is explicitly false */
  dryRun: z.boolean().default(true),
});

export const publishHandoffBody = z.object({
  handoffId: z.string().regex(/^[a-f\d]{24}$/i, 'Invalid id'),
  installationId: z.number().int().positive(),
  repo: z.string().min(3).max(201),
  base: z.string().min(1).max(100).optional(),
  /** a pull request is only opened when this is explicitly false */
  dryRun: z.boolean().default(true),
});

/** One pull request for every accepted change in a hand-off pack (all pages): a preview by default, a pull request on request. */
export const publishAll = async (req: Request, res: Response) => {
  const b = req.body as z.infer<typeof publishHandoffBody>;
  if (!ownsInstallation(req.githubUser!, b.installationId)) throw new AppError(403, 'NOT_YOUR_INSTALLATION', 'That GitHub installation is not connected to your account.');
  assertRepo(b.repo);
  // the person pressing the button has the pack in front of them
  res.status(b.dryRun ? 200 : 201).json(await publishHandoff({ ...b, userId: String(req.githubUser!._id), readBy: req.githubUser!.login }));
};

/** Turns one page of a hand-off pack into code edits in the user's repo: a preview by default, a pull request on request. */
export const publish = async (req: Request, res: Response) => {
  const b = req.body as z.infer<typeof publishBody>;
  if (!ownsInstallation(req.githubUser!, b.installationId)) throw new AppError(403, 'NOT_YOUR_INSTALLATION', 'That GitHub installation is not connected to your account.');
  assertRepo(b.repo);
  res.status(b.dryRun ? 200 : 201).json(await publishPage({ ...b, userId: String(req.githubUser!._id), readBy: req.githubUser!.login }));
};

export const repoSettingsQuery = z.object({ installationId: z.coerce.number().int().positive(), repo: z.string().min(3).max(201) });
export const repoSettingsBody = z.object({ installationId: z.number().int().positive(), repo: z.string().min(3).max(201), previewsPerDay: z.number().int().min(0).max(5) });

/** Choices for one repository, and whether its own build rule needs asking before it builds a preview. */
export const getRepoSettings = async (req: Request, res: Response) => {
  const q = req.query as unknown as z.infer<typeof repoSettingsQuery>;
  if (!ownsInstallation(req.githubUser!, q.installationId)) throw new AppError(403, 'NOT_YOUR_INSTALLATION', 'That GitHub installation is not connected to your account.');
  assertRepo(q.repo);
  const base = (await listRepos(q.installationId)).find((r) => r.fullName.toLowerCase() === q.repo.toLowerCase())?.defaultBranch;
  if (!base) throw new AppError(403, 'REPO_NOT_GRANTED', 'RankPilot has not been given access to that repository. Add it on GitHub, then try again.');
  const { paths } = await listFiles(q.installationId, q.repo, base);
  const tag = await findPreviewTag(paths, (p) => readFile(q.installationId, q.repo, p, base));
  const s = await repoSettings(q.repo);
  res.json({ ...s, previewTag: s.previewTag ?? tag, asksForPreviews: Boolean(s.previewTag ?? tag) });
};

export const putRepoSettings = async (req: Request, res: Response) => {
  const b = req.body as z.infer<typeof repoSettingsBody>;
  if (!ownsInstallation(req.githubUser!, b.installationId)) throw new AppError(403, 'NOT_YOUR_INSTALLATION', 'That GitHub installation is not connected to your account.');
  assertRepo(b.repo);
  res.json(await saveRepoSettings(b.repo, { previewsPerDay: b.previewsPerDay }));
};
