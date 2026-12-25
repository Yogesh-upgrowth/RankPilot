import path from 'node:path';
import express from 'express';
import helmet from 'helmet';
import pinoHttp from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import { config } from './config';
import { scraperRouter } from './modules/scraper/routes';
import { contentRouter } from './modules/content-generation/routes';
import { validationRouter } from './modules/seo-validator/routes';
import { researchRouter } from './modules/seo-research/routes';
import { auditRouter } from './modules/seo-auditor/routes';
import { strategistRouter } from './modules/seo-improvement-strategist/routes';
import { competitorBenchmarkRouter } from './modules/competitor-benchmark/routes';
import { gscRouter } from './modules/search-console/routes';
import { githubRouter } from './modules/github/routes';
import { draftRouter } from './modules/page-draft-generator/routes';
import { reauditRouter } from './modules/draft-reauditor/routes';
import { autopilotRouter } from './modules/autopilot/routes';
import { searchGapsRouter } from './modules/search-gaps/routes';
import { urlInventoryRouter } from './modules/url-inventory/routes';
import { impactRouter } from './modules/impact-tracker/routes';
import { handoffRouter } from './modules/handoff/routes';
import { loopRouter } from './modules/seo-loop/routes';
import { systemRouter } from './modules/system/routes';
import { approvalsRouter } from './modules/approvals/routes';
import { opportunitiesRouter } from './modules/opportunities/routes';
import { backlinksRouter, backlinksWorkflowRouter } from './modules/backlinks/routes';
import { qualityRouter } from './modules/content-intel/routes';
import { campaignsRouter } from './modules/campaigns/routes';
import { serpSnapshotsRouter } from './modules/serp-snapshots/routes';
import { trendsRouter } from './modules/trends/routes';
import { expertRouter } from './modules/expert/routes';
import { checksRouter } from './modules/verification/routes';
import { openApiSpec } from './modules/scraper/routes/openapi';
import { logger } from './shared/logger';
import { errorHandler, notFoundHandler } from './shared/middleware';
import { accessGate, requireAccess, type PublicRoute } from './shared/security/access';

/**
 * The only /api/v1 routes reachable without signing in. Each authenticates on its own terms or exposes nothing private:
 * the OAuth callbacks (one-time state), GitHub sign-in itself, the "am I signed in" probe, and the cron / continuation
 * endpoints (CRON_SECRET). Every other route, including any added later, is behind the access gate by default.
 */
export const PUBLIC_ROUTES: PublicRoute[] = [
  { method: 'GET', path: /^\/gsc\/callback\/?$/ },
  { method: 'GET', path: /^\/github\/(login|callback|status)\/?$/ },
  { method: 'POST', path: /^\/github\/logout\/?$/ },
  { method: 'GET', path: /^\/auth\/me\/?$/ },
  { method: 'GET', path: /^\/cron\/tick\/?$/ },
  { method: 'POST', path: /^\/cron\/tick\/?$/ },
  { method: 'POST', path: /^\/internal\/continue\/?$/ },
  // the monthly backlinks job: API key or its own GitHub Actions token, checked by the route itself
  { method: 'GET', path: /^\/backlinks\/workflow\/settings\/?$/ },
  { method: 'POST', path: /^\/backlinks\/workflow\/import\/commoncrawl\/?$/ },
];

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  // Behind Vercel's proxy: trust X-Forwarded-* so req.ip, req.protocol and Secure cookies are right.
  if (config.runtime.onVercel) app.set('trust proxy', true);
  app.use(pinoHttp({
    logger,
    autoLogging: { ignore: (req) => req.url === '/health' },
    // method, path and status only: no headers (credentials, cookies) and no query string (OAuth codes)
    serializers: {
      req: (req: { id?: unknown; method?: string; url?: string }) => ({ id: req.id, method: req.method, path: String(req.url ?? '').split('?')[0] }),
      res: (res: { statusCode?: number }) => ({ statusCode: res.statusCode }),
    },
  }));

  // API documentation is for operators: same access rule as the API itself.
  app.use('/docs', requireAccess, helmet({ contentSecurityPolicy: false }), swaggerUi.serve, swaggerUi.setup(openApiSpec));
  app.use(helmet());
  // No CORS: the UI is served from this origin, and no other website may call the API from a browser.
  app.use(express.json({ limit: '1mb' }));

  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  app.get('/openapi.json', requireAccess, (_req, res) => res.json(openApiSpec));

  // Private data: never stored by a browser or a shared cache.
  app.use('/api/v1', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  app.use('/api/v1', accessGate(PUBLIC_ROUTES));
  app.use('/api/v1', systemRouter);
  app.use('/api/v1/research', researchRouter);
  app.use('/api/v1/content', contentRouter);
  app.use('/api/v1/validation', validationRouter);
  app.use('/api/v1/seo-audits', auditRouter);
  app.use('/api/v1/seo-improvement-plans', strategistRouter);
  app.use('/api/v1/competitor-benchmarks', competitorBenchmarkRouter);
  app.use('/api/v1/gsc', gscRouter);
  app.use('/api/v1/github', githubRouter);
  app.use('/api/v1/page-drafts', draftRouter);
  app.use('/api/v1/draft-audits', reauditRouter);
  app.use('/api/v1/handoff', handoffRouter);
  app.use('/api/v1/impact', impactRouter);
  app.use('/api/v1/search-gaps', searchGapsRouter);
  app.use('/api/v1/url-inventory', urlInventoryRouter);
  app.use('/api/v1/autopilot', autopilotRouter);
  app.use('/api/v1/loops', loopRouter);
  app.use('/api/v1/approvals', approvalsRouter);
  app.use('/api/v1/opportunities', opportunitiesRouter);
  app.use('/api/v1/backlinks/workflow', backlinksWorkflowRouter);
  app.use('/api/v1/backlinks', backlinksRouter);
  app.use('/api/v1/quality', qualityRouter);
  app.use('/api/v1/checks', checksRouter);
  app.use('/api/v1/campaigns', campaignsRouter);
  app.use('/api/v1/serp-snapshots', serpSnapshotsRouter);
  app.use('/api/v1/trends', trendsRouter);
  app.use('/api/v1/expert', expertRouter);
  // Agent 1 UI: static, dependency-free files (the default helmet CSP applies: no inline scripts or styles).
  app.use('/audit', express.static(path.resolve(__dirname, '../public/seo-audit'), { index: 'index.html', maxAge: 0 }));
  // One-page flow: enter a URL, watch Agent 1 then Agent 2, read the recommendations.
  app.use('/analyze', express.static(path.resolve(__dirname, '../public/analyze'), { index: 'index.html', maxAge: 0 }));
  app.use('/api/v1', scraperRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
