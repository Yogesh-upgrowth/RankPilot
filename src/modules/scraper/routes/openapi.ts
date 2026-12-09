import { validationPaths } from '../../seo-validator/routes/openapi';
import { auditPaths } from '../../seo-auditor/routes/openapi';
import { strategistPaths } from '../../seo-improvement-strategist/routes/openapi';
import { competitorBenchmarkPaths } from '../../competitor-benchmark/routes/openapi';
import { contentPaths } from '../../content-generation/routes/openapi';
import { researchPaths, researchSecuritySchemes } from '../../seo-research/routes/openapi';
const idParam = (name: string) => ({ name, in: 'path', required: true, schema: { type: 'string', pattern: '^[a-f0-9]{24}$' } });

const crawlOptions = {
  type: 'object',
  description: 'All fields optional. Values are clamped to server-side limits (CRAWL_MAX_PAGES etc.).',
  properties: {
    maxPages: { type: 'integer', minimum: 1, maximum: 1000, default: 1000 },
    maxDepth: { type: 'integer', minimum: 0, default: 5 },
    concurrency: { type: 'integer', minimum: 1, maximum: 10, default: 3 },
    requestTimeoutMs: { type: 'integer', default: 15000 },
    retryAttempts: { type: 'integer', default: 2 },
    retryBaseDelayMs: { type: 'integer', default: 500 },
    minDelayMs: { type: 'integer', default: 250 },
    respectRobots: { type: 'boolean', default: true },
    includeSubdomains: { type: 'boolean', default: false },
    excludePatterns: { type: 'array', items: { type: 'string' }, description: 'Regex sources; matching URLs are skipped' },
  },
};

const body = (props: Record<string, unknown>, required: string[]) => ({
  required: true,
  content: { 'application/json': { schema: { type: 'object', required, properties: { ...props, options: { $ref: '#/components/schemas/CrawlOptions' } } } } },
});

const accepted = { 202: { description: 'Crawl accepted', content: { 'application/json': { schema: { $ref: '#/components/schemas/JobAccepted' } } } }, 400: { $ref: '#/components/responses/Error' }, 503: { $ref: '#/components/responses/Error' } };
const ok = (desc = 'OK') => ({ 200: { description: desc }, 400: { $ref: '#/components/responses/Error' }, 404: { $ref: '#/components/responses/Error' } });

export const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'RankPilot AI - Scraper, SEO Research, Content Generation, SEO Validation & Google SEO/AIO Auditor (Agent 1)',
    version: '0.1.0',
    description: 'Crawls websites, extracts normalized page data and produces deterministic on-page SEO audits. The score is a RankPilot heuristic, not a Google ranking score.',
  },
  servers: [{ url: '/' }],
  paths: {
    '/api/v1/crawl/url': { post: { summary: 'Crawl one URL (synchronous)', requestBody: body({ url: { type: 'string', format: 'uri' } }, ['url']), responses: { 201: { description: 'Page extracted and audited' }, 400: { $ref: '#/components/responses/Error' }, 502: { $ref: '#/components/responses/Error' } } } },
    '/api/v1/crawl/domain': { post: { summary: 'Start a domain crawl (sitemap discovery + internal links)', requestBody: body({ domain: { type: 'string', example: 'example.com' }, projectName: { type: 'string' } }, ['domain']), responses: accepted } },
    '/api/v1/crawl/sitemap': { post: { summary: 'Start a sitemap-based crawl', requestBody: body({ sitemapUrl: { type: 'string', format: 'uri' }, projectName: { type: 'string' }, followLinks: { type: 'boolean', default: false } }, ['sitemapUrl']), responses: accepted } },
    '/api/v1/crawl/urls': { post: { summary: 'Crawl an explicit list of URLs (max 1000)', requestBody: body({ urls: { type: 'array', maxItems: 1000, items: { type: 'string', format: 'uri' } }, projectName: { type: 'string' } }, ['urls']), responses: accepted } },
    '/api/v1/crawl/jobs/{jobId}': { get: { summary: 'Crawl job status and progress', parameters: [idParam('jobId')], responses: ok() } },
    '/api/v1/crawl/projects/{projectId}/pages': {
      get: {
        summary: 'List crawled pages (paginated)',
        parameters: [idParam('projectId'), { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } }, { name: 'limit', in: 'query', schema: { type: 'integer', default: 20, maximum: 100 } }, { name: 'status', in: 'query', schema: { type: 'string', enum: ['good', 'thin', 'failed'] } }],
        responses: ok(),
      },
    },
    '/api/v1/crawl/projects/{projectId}/report': { get: { summary: 'Overall project report', parameters: [idParam('projectId')], responses: ok() } },
    '/api/v1/pages/{pageId}': { get: { summary: 'Normalized extracted page data (ExtractedPage contract v1.0)', parameters: [idParam('pageId')], responses: ok() } },
    '/api/v1/pages/{pageId}/audit': {
      get: { summary: 'Latest SEO audit for a page', parameters: [idParam('pageId')], responses: ok() },
      post: { summary: 'Re-run SEO scoring for a page (no re-crawl)', parameters: [idParam('pageId')], responses: ok('New audit') },
    },
    ...researchPaths,
    ...contentPaths,
    ...validationPaths,
    ...auditPaths,
    ...strategistPaths,
    ...competitorBenchmarkPaths,
    '/health': { get: { summary: 'Liveness probe', responses: { 200: { description: 'OK' } } } },
  },
  components: {
    securitySchemes: researchSecuritySchemes,
    responses: { Error: { description: 'Error', content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } } } },
    schemas: {
      CrawlOptions: crawlOptions,
      Error: { type: 'object', properties: { error: { type: 'object', properties: { code: { type: 'string' }, message: { type: 'string' }, details: {} } } } },
      JobAccepted: { type: 'object', properties: { projectId: { type: 'string' }, jobId: { type: 'string' }, status: { type: 'string' }, statusUrl: { type: 'string' } } },
    },
  },
};
