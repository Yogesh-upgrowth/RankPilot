import { CONTENT_TYPES } from '../types';

const TAG = ['Google SEO & AIO Auditor (Agent 1)'];
const oidSchema = { type: 'string', pattern: '^[a-f0-9]{24}$' };
const idParam = { name: 'id', in: 'path', required: true, schema: oidSchema };
const secured = [{ apiKey: [] }, { bearer: [] }];
const err = { $ref: '#/components/responses/Error' };
const op = (summary: string, extra: Record<string, unknown> = {}) => ({ tags: TAG, summary, security: secured, responses: { 200: { description: 'OK' }, 400: err, 401: err, 404: err, 429: err }, ...extra });
const A = '/api/v1/seo-audits';

export const auditPaths = {
  [A]: {
    post: op('Audit one public web page against Google\'s documented SEO and AI-feature guidance', {
      description:
        'Only `url` is required. The page is fetched (rendered in a headless browser only if it needs JavaScript), extracted, and judged by rules from a version-controlled knowledge base built from official Google Search Central documentation. ' +
        'Deterministic code decides every measurable check; an LLM is used only for editorial checks and only when `options.aiAssist` is true. Checks that cannot be verified are reported as `not_verifiable`, never as passed. ' +
        'The audit runs asynchronously: this returns 202 with the audit id; poll GET /{id} for real stage progress, then read GET /{id}/report. ' +
        'Scores are RankPilot\'s internal assessment, not Google ranking scores, and do not predict ranking positions. Audits are read-only: nothing is changed on the audited site.',
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              required: ['url'],
              properties: {
                url: { type: 'string', example: 'https://example.com/blog/seo-guide', description: 'Public http(s) URL. Localhost, private addresses and cloud-metadata addresses are refused.' },
                targetKeyword: { type: 'string', description: 'Optional. Without it, search-intent checks are not applicable and are not scored.' },
                targetAudience: { type: 'string', description: 'Optional. Used only by the AI-assisted audience-fit check.' },
                contentType: { type: 'string', enum: [...CONTENT_TYPES], description: 'Optional. Article types enable author/date/source checks.' },
                options: {
                  type: 'object',
                  properties: {
                    aiAssist: { type: 'boolean', default: false, description: 'Editorial checks by a language model (costs tokens). Never replaces deterministic checks and can never fail a rule.' },
                    linkCheck: { type: 'boolean', description: 'Check where the page\'s links lead (bounded, SSRF-protected). Default follows AUDIT_LINK_CHECK_ENABLED.' },
                    pageSpeed: { type: 'boolean', description: 'Core Web Vitals from PageSpeed Insights. Default follows AUDIT_PSI_ENABLED.' },
                  },
                },
              },
            },
          },
        },
      },
      responses: { 202: { description: 'Audit accepted' }, 400: err, 401: err, 403: err, 429: err },
    }),
    get: op('List audits (history)', {
      parameters: [
        { name: 'page', in: 'query', schema: { type: 'integer', default: 1, minimum: 1 } },
        { name: 'limit', in: 'query', schema: { type: 'integer', default: 20, minimum: 1, maximum: 100 } },
        { name: 'url', in: 'query', description: 'Filter by (part of) the submitted URL', schema: { type: 'string' } },
        { name: 'status', in: 'query', schema: { type: 'string', enum: ['queued', 'running', 'completed', 'failed'] } },
      ],
    }),
  },
  [`${A}/site`]: {
    post: op('Audit a sample of pages of one site (default 5), or a list of up to 10 URLs', {
      description:
        'Give ONE `url`: pages of that site are chosen from its sitemap (robots.txt Sitemap lines, /sitemap.xml, sitemap indexes), falling back to the starting page\'s links, and the starting page is always included. ' +
        'The sample is spread across the site\'s sections and is deterministic. `pages` sets how many (1-10, default 5). Or give `urls` (at most 10): they are audited as given. ' +
        'Each page is an ordinary audit. The site summary shows the mean SEO/AIO score of the pages that were scored (a page that could not be read is left out, not counted as 0), the lowest and highest page, issues that repeat across pages, and duplicate titles/descriptions/headings. ' +
        'Poll GET /site/{id}. A sample is not the whole site.',
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                url: { type: 'string', example: 'https://example.com/' },
                urls: { type: 'array', maxItems: 10, items: { type: 'string' }, description: 'Alternative to url. Audited as given; at most 10.' },
                pages: { type: 'integer', minimum: 1, maximum: 10, default: 5, description: 'Only with url.' },
                targetKeyword: { type: 'string' },
                targetAudience: { type: 'string' },
                contentType: { type: 'string', enum: [...CONTENT_TYPES] },
                options: { type: 'object', properties: { aiAssist: { type: 'boolean' }, linkCheck: { type: 'boolean' }, pageSpeed: { type: 'boolean' } } },
              },
            },
          },
        },
      },
      responses: { 202: { description: 'Site audit accepted' }, 400: err, 401: err, 403: err, 429: err },
    }),
  },
  [`${A}/site/{id}`]: { get: op('Site audit status: per-page progress, how pages were chosen, and the combined summary when finished', { parameters: [idParam] }) },
  [`${A}/sites`]: {
    get: op('List site audits (history)', { parameters: [{ name: 'page', in: 'query', schema: { type: 'integer', default: 1 } }, { name: 'limit', in: 'query', schema: { type: 'integer', default: 20, maximum: 100 } }] }),
  },
  [`${A}/knowledge-base`]: { get: op('The knowledge base audits are judged against', { description: 'Version, every rule with its classification, severity, validation method, what Google says, limitations and its official source URL.' }) },
  [`${A}/providers`]: { get: op('Which AI provider, PageSpeed and link-check settings audits will use (no secrets)') },
  [`${A}/{id}`]: { get: op('Audit status, real stage progress and summary scores', { parameters: [idParam, { name: 'includeReport', in: 'query', schema: { type: 'boolean', default: false } }] }) },
  [`${A}/{id}/report`]: {
    get: op('The complete structured audit report (SeoAuditReport v1.0), or a Markdown rendering', {
      description: 'The JSON report is self-contained: overview, scores with methodology, coverage, findings with evidence and official sources, per-rule results, an extracted-page snapshot, recommendations and limitations. A future Agent 2 can consume it without re-running the audit.',
      parameters: [idParam, { name: 'format', in: 'query', schema: { type: 'string', enum: ['json', 'markdown'], default: 'json' } }],
      responses: { 200: { description: 'The report' }, 400: err, 401: err, 404: err, 409: err, 429: err },
    }),
  },
};
