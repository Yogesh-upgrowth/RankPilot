import path from 'node:path';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import pinoHttp from 'pino-http';
import swaggerUi from 'swagger-ui-express';
import { scraperRouter } from './modules/scraper/routes';
import { contentRouter } from './modules/content-generation/routes';
import { validationRouter } from './modules/seo-validator/routes';
import { researchRouter } from './modules/seo-research/routes';
import { auditRouter } from './modules/seo-auditor/routes';
import { strategistRouter } from './modules/seo-improvement-strategist/routes';
import { gscRouter } from './modules/search-console/routes';
import { githubRouter } from './modules/github/routes';
import { draftRouter } from './modules/page-draft-generator/routes';
import { reauditRouter } from './modules/draft-reauditor/routes';
import { autopilotRouter } from './modules/autopilot/routes';
import { searchGapsRouter } from './modules/search-gaps/routes';
import { urlInventoryRouter } from './modules/url-inventory/routes';
import { impactRouter } from './modules/impact-tracker/routes';
import { handoffRouter } from './modules/handoff/routes';
import { openApiSpec } from './modules/scraper/routes/openapi';
import { logger } from './shared/logger';
import { errorHandler, notFoundHandler } from './shared/middleware';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  // Swagger UI needs inline scripts/styles; relax CSP for /docs only
  app.use('/docs', helmet({ contentSecurityPolicy: false }), swaggerUi.serve, swaggerUi.setup(openApiSpec));
  app.use(helmet());
  app.use(cors());
  app.use(express.json({ limit: '1mb' }));
  app.use(pinoHttp({ logger, autoLogging: { ignore: (req) => req.url === '/health' } }));

  app.get('/health', (_req, res) => res.json({ status: 'ok' }));
  app.get('/openapi.json', (_req, res) => res.json(openApiSpec));
  app.use('/api/v1/research', researchRouter);
  app.use('/api/v1/content', contentRouter);
  app.use('/api/v1/validation', validationRouter);
  app.use('/api/v1/seo-audits', auditRouter);
  app.use('/api/v1/seo-improvement-plans', strategistRouter);
  app.use('/api/v1/gsc', gscRouter);
  app.use('/api/v1/github', githubRouter);
  app.use('/api/v1/page-drafts', draftRouter);
  app.use('/api/v1/draft-audits', reauditRouter);
  app.use('/api/v1/handoff', handoffRouter);
  app.use('/api/v1/impact', impactRouter);
  app.use('/api/v1/search-gaps', searchGapsRouter);
  app.use('/api/v1/url-inventory', urlInventoryRouter);
  app.use('/api/v1/autopilot', autopilotRouter);
  // Agent 1 UI: static, dependency-free files (the default helmet CSP applies: no inline scripts or styles).
  app.use('/audit', express.static(path.resolve(__dirname, '../public/seo-audit'), { index: 'index.html', maxAge: 0 }));
  // One-page flow: enter a URL, watch Agent 1 then Agent 2, read the recommendations.
  app.use('/analyze', express.static(path.resolve(__dirname, '../public/analyze'), { index: 'index.html', maxAge: 0 }));
  app.use('/api/v1', scraperRouter);

  app.use(notFoundHandler);
  app.use(errorHandler);
  return app;
}
