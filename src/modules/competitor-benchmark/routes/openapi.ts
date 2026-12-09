import { CONTENT_TYPES } from '../../seo-auditor/types';

const TAG = ['Competitor analysis'];
const oid = { type: 'string', pattern: '^[a-f0-9]{24}$' };
const secured = [{ apiKey: [] }, { bearer: [] }];
const err = { $ref: '#/components/responses/Error' };
const op = (summary: string, extra: Record<string, unknown> = {}) => ({ tags: TAG, summary, security: secured, responses: { 200: { description: 'OK' }, 400: err, 401: err, 404: err, 429: err }, ...extra });
const P = '/api/v1/competitor-benchmarks';

export const competitorBenchmarkPaths = {
  [P]: {
    post: op('Compare audited pages with the pages ranking on Google for their keyword', {
      description:
        'Provide exactly one of `auditId` (a page audit) or `siteAuditId` (a site-sample audit; each audited page is analysed, up to COMPETITOR_MAX_PAGES). ' +
        "Per page: the keyword (what you send, else the audit's target keyword, else the top Search Console query, else the title without the brand), " +
        'the top Google results for it in the market (default India, English) from DataForSEO when DATAFORSEO_USERNAME/PASSWORD are set, otherwise from the free search chain (SERP_CHAIN: Serper, SerpAPI, SearXNG; Brave is never used as Google), the top 5 competitor pages excluding your site, plus up to 5 `competitorUrls` you paste (single page only). ' +
        'Competitor pages are read only when robots.txt allows it; blocked pages are compared on their Google title and snippet only. Mock search data is never used. ' +
        'Runs in the background: returns 202 and the run, then poll GET /{id}. Returns 200 with `reused: true` for an identical request finished within COMPETITOR_REUSE_HOURS (send `refresh: true` to run again). ' +
        'With no Google results and no URLs the run is stored as `skipped` with the reason. Pass the id to POST /api/v1/seo-improvement-plans as `competitorBenchmarkId`.',
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                auditId: oid,
                siteAuditId: oid,
                keyword: { type: 'string', maxLength: 160 },
                keywords: { type: 'array', maxItems: 10, items: { type: 'object', required: ['url', 'keyword'], properties: { url: { type: 'string' }, keyword: { type: 'string' } } } },
                competitorUrls: { type: 'array', maxItems: 10, items: { type: 'string' } },
                contentType: { type: 'string', enum: [...CONTENT_TYPES] },
                market: { type: 'object', required: ['country', 'language'], properties: { country: { type: 'string', example: 'IN' }, language: { type: 'string', example: 'en' }, location: { type: 'string', example: 'Pune,Maharashtra,India' } } },
                gscSnapshotId: oid,
                refresh: { type: 'boolean', default: false },
              },
            },
          },
        },
      },
      responses: { 200: { description: 'An identical recent run (reused: true)' }, 202: { description: 'Started' }, 400: err, 404: err, 409: { description: 'The audit is not completed' } },
    }),
  },
  [`${P}/providers`]: { get: op('Whether Google results are available for the competitor step, and the defaults (no secrets)') },
  [`${P}/keyword-suggestion`]: {
    post: op('The keyword the form suggests for a URL', {
      description: "The page's top non-branded Search Console query from a stored snapshot, else its title without the brand, else its H1. Never invents one.",
      requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['url'], properties: { url: { type: 'string' }, gscSnapshotId: oid } } } } },
    }),
  },
  [`${P}/{id}`]: { get: op('A competitor analysis: status, progress and per-page results', { parameters: [{ name: 'id', in: 'path', required: true, schema: oid }] }) },
};
