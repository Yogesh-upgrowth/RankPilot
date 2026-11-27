const idParam = (name: string) => ({ name, in: 'path', required: true, schema: { type: 'string', pattern: '^[a-f0-9]{24}$' } });
const pageQ = [
  { name: 'page', in: 'query', schema: { type: 'integer', default: 1 } },
  { name: 'limit', in: 'query', schema: { type: 'integer', default: 20, maximum: 100 } },
];
const q = (name: string, schema: Record<string, unknown>) => ({ name, in: 'query', schema });
const secured = [{ apiKey: [] }, { bearer: [] }];
const err = { $ref: '#/components/responses/Error' };
const ok = (d = 'OK') => ({ 200: { description: d }, 400: err, 401: err, 404: err, 429: err });
const accepted = { 202: { description: 'Job accepted (deduplicated:true when an identical run is already active)' }, 400: err, 401: err, 404: err, 429: err, 503: err };

const intents = ['informational', 'navigational', 'commercial', 'transactional', 'local', 'uncertain'];
const gapTypes = ['missing_keyword', 'under_optimized_page', 'missing_subtopic', 'missing_question', 'new_content', 'cannibalization'];

export const researchPaths = {
  '/api/v1/research': {
    post: {
      tags: ['SEO Research (Module 2)'],
      summary: 'Start a full SEO research job for a crawl project',
      description: 'Only projectId is required. Without seedKeywords, keywords are derived from the crawled pages. Uses the provider selected by SEO_RESEARCH_PROVIDER (default: synthetic mock data).',
      security: secured,
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['projectId'],
              properties: {
                projectId: { type: 'string' },
                target: { type: 'object', properties: { country: { type: 'string', example: 'US' }, language: { type: 'string', example: 'en' }, location: { type: 'string', example: 'United States' } } },
                seedKeywords: { type: 'array', maxItems: 50, items: { type: 'string' } },
                competitors: { type: 'array', maxItems: 10, items: { type: 'string', example: 'competitor-one.com' } },
                businessDescription: { type: 'string' },
                industry: { type: 'string' },
                settings: {
                  type: 'object',
                  properties: {
                    maxKeywords: { type: 'integer', default: 200 },
                    maxSerpRequests: { type: 'integer', default: 20 },
                    serpDepth: { type: 'integer', default: 10 },
                    includeCompetitors: { type: 'boolean', default: true },
                    includeContentGaps: { type: 'boolean', default: true },
                    includeKeywordClustering: { type: 'boolean', default: true },
                    includeSiteKeywords: { type: 'boolean', default: true },
                    fetchCompetitorPages: { type: 'boolean', default: false },
                    useSearchConsole: { type: 'boolean', default: false },
                    clusterSimilarityThreshold: { type: 'number', default: 0.5 },
                    mappingMinScore: { type: 'number', default: 0.35 },
                    mappingStrongScore: { type: 'number', default: 0.7 },
                  },
                },
              },
            },
          },
        },
      },
      responses: accepted,
    },
  },
  '/api/v1/research/providers': { get: { tags: ['SEO Research (Module 2)'], summary: 'Which research providers are selected/configured (no secrets)', security: secured, responses: ok() } },
  '/api/v1/research/jobs/{jobId}': { get: { tags: ['SEO Research (Module 2)'], summary: 'Research job status, progress, per-step state, failures, provider usage and cost', security: secured, parameters: [idParam('jobId')], responses: ok() } },
  '/api/v1/research/{researchId}': { get: { tags: ['SEO Research (Module 2)'], summary: 'Research report (summary, top opportunities, clusters, gaps, mappings, sources, limitations)', security: secured, parameters: [idParam('researchId')], responses: ok() } },
  '/api/v1/research/{researchId}/output': { get: { tags: ['SEO Research (Module 2)'], summary: 'Full versioned SeoResearchOutput contract for downstream agents', security: secured, parameters: [idParam('researchId'), q('maxKeywords', { type: 'integer', default: 1000 })], responses: ok() } },
  '/api/v1/research/{researchId}/keywords': {
    get: {
      tags: ['SEO Research (Module 2)'],
      summary: 'Keywords (paginated, searchable, filterable, sortable)',
      security: secured,
      parameters: [idParam('researchId'), ...pageQ, q('search', { type: 'string' }), q('intent', { type: 'string', enum: intents }), q('priority', { type: 'string', enum: ['high', 'medium', 'low'] }), q('clusterId', { type: 'string' }), q('hasMetrics', { type: 'string', enum: ['true', 'false'] }), q('sort', { type: 'string', enum: ['opportunity', 'volume', 'difficulty', 'keyword'], default: 'opportunity' }), q('order', { type: 'string', enum: ['asc', 'desc'], default: 'desc' })],
      responses: ok(),
    },
  },
  '/api/v1/research/{researchId}/keywords/{keywordId}': { get: { tags: ['SEO Research (Module 2)'], summary: 'Keyword detail with score breakdown, cluster, best page and opportunities', security: secured, parameters: [idParam('researchId'), idParam('keywordId')], responses: ok() } },
  '/api/v1/research/{researchId}/clusters': { get: { tags: ['SEO Research (Module 2)'], summary: 'Keyword clusters', security: secured, parameters: [idParam('researchId'), ...pageQ, q('intent', { type: 'string', enum: intents })], responses: ok() } },
  '/api/v1/research/{researchId}/competitors': { get: { tags: ['SEO Research (Module 2)'], summary: 'Competitor analysis and keyword comparison table', security: secured, parameters: [idParam('researchId'), ...pageQ], responses: ok() } },
  '/api/v1/research/{researchId}/content-gaps': { get: { tags: ['SEO Research (Module 2)'], summary: 'Content gaps (missing keyword, under-optimised page, missing subtopic/question, new content, cannibalisation)', security: secured, parameters: [idParam('researchId'), ...pageQ, q('type', { type: 'string', enum: gapTypes }), q('priority', { type: 'string', enum: ['high', 'medium', 'low'] })], responses: ok() } },
  '/api/v1/research/{researchId}/opportunities': { get: { tags: ['SEO Research (Module 2)'], summary: 'Ranked content opportunities with explainable scores', security: secured, parameters: [idParam('researchId'), ...pageQ, q('type', { type: 'string', enum: gapTypes }), q('priority', { type: 'string', enum: ['high', 'medium', 'low'] }), q('status', { type: 'string', enum: ['open', 'dismissed', 'done'] })], responses: ok() } },
  '/api/v1/research/{researchId}/page-mapping': { get: { tags: ['SEO Research (Module 2)'], summary: 'Existing page to keyword mapping', security: secured, parameters: [idParam('researchId'), ...pageQ, q('search', { type: 'string' })], responses: ok() } },
  '/api/v1/research/{researchId}/keywords/refresh': { post: { tags: ['SEO Research (Module 2)'], summary: 'Re-fetch keyword metrics (bypasses cache) and re-score', security: secured, parameters: [idParam('researchId')], responses: accepted } },
  '/api/v1/research/{researchId}/competitors/refresh': { post: { tags: ['SEO Research (Module 2)'], summary: 'Re-fetch competitor/SERP data (bypasses cache)', security: secured, parameters: [idParam('researchId')], responses: accepted } },
};

export const researchSecuritySchemes = {
  apiKey: { type: 'apiKey', in: 'header', name: 'x-api-key', description: 'Required only when API_KEYS is configured on the server' },
  bearer: { type: 'http', scheme: 'bearer' },
};
