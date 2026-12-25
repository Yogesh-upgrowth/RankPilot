import { Router } from 'express';
import { asyncHandler, rateLimit, validate } from '../../../shared/middleware';
import * as c from '../controllers';

export const githubRouter = Router();

// Browser redirects: they cannot carry an API key. They are safe because login only starts a GitHub sign-in and the
// callback accepts a code only together with the signed, one-time state cookie issued by /login.
githubRouter.get('/status', asyncHandler(c.status));
githubRouter.get('/login', rateLimit({ max: 30 }), asyncHandler(c.login));
githubRouter.get('/callback', rateLimit({ max: 30 }), asyncHandler(c.callback));
githubRouter.post('/logout', asyncHandler(c.logout));

githubRouter.use(rateLimit());
githubRouter.use(c.requireUser);
githubRouter.get('/repos', asyncHandler(c.repos));
githubRouter.post('/publish', validate(c.publishBody), asyncHandler(c.publish));
githubRouter.post('/publish-all', validate(c.publishHandoffBody), asyncHandler(c.publishAll));
githubRouter.get('/repo-settings', validate(c.repoSettingsQuery, 'query'), asyncHandler(c.getRepoSettings));
githubRouter.put('/repo-settings', validate(c.repoSettingsBody), asyncHandler(c.putRepoSettings));
githubRouter.post('/pull-requests', validate(c.pullRequestBody), asyncHandler(c.createPullRequest));
