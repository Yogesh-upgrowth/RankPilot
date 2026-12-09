import { CATEGORIES, PRIORITIES, SETTABLE_STATUSES, STATUSES } from '../types';

const TAG = ['SEO Improvement Strategist (Agent 2)'];
const oid = { type: 'string', pattern: '^[a-f0-9]{24}$' };
const idParam = { name: 'id', in: 'path', required: true, schema: oid };
const secured = [{ apiKey: [] }, { bearer: [] }];
const err = { $ref: '#/components/responses/Error' };
const op = (summary: string, extra: Record<string, unknown> = {}) => ({ tags: TAG, summary, security: secured, responses: { 200: { description: 'OK' }, 400: err, 401: err, 404: err, 429: err }, ...extra });
const P = '/api/v1/seo-improvement-plans';

export const strategistPaths = {
  [P]: {
    post: op('Generate an improvement plan from a completed Agent 1 audit', {
      description:
        'Provide exactly one of `auditId` (a page audit) or `siteAuditId` (a site-sample audit). The stored audit report is read; nothing is fetched or re-audited and the audit is never modified. ' +
        'Returns 201 with the new plan, or 200 with `reused: true` if a plan for this audit (with the same `gscSnapshotId` and `competitorBenchmarkId`, or neither) already exists (send `regenerate: true` to add a new one; history is kept). ' +
        'With `competitorBenchmarkId` (a finished competitor analysis of the same audit, from POST /api/v1/competitor-benchmarks), recommendations backed by the pages that rank are added, each naming them in `evidence.competitors`; 400 BENCHMARK_MISMATCH if it belongs to another audit, 409 BENCHMARK_NOT_READY while it runs. ' +
        'Every recommendation is tied to audit evidence or quoted page text, starts as `pending`, and proposes a change only: nothing on any website is edited. ' +
        'The AI content-gap stage (`options.useAi`) is off by default and its output is checked against the page; mock output is never used.',
      requestBody: {
        required: true,
        content: {
          'application/json': {
            schema: {
              type: 'object',
              properties: {
                auditId: oid,
                siteAuditId: oid,
                regenerate: { type: 'boolean', default: false },
                gscSnapshotId: { ...oid, description: 'A stored Search Console snapshot: adds impressions, clicks and position to recommendations.' },
                competitorBenchmarkId: { ...oid, description: 'A finished competitor analysis of the same audit.' },
                userContext: { type: 'object', properties: { targetKeyword: { type: 'string' }, targetAudience: { type: 'string' }, contentType: { type: 'string' }, businessDescription: { type: 'string' }, contentGoals: { type: 'array', items: { type: 'string' } } } },
                options: { type: 'object', properties: { useAi: { type: 'boolean', default: false }, research: { type: 'boolean', default: false, description: 'Needs a configured research provider; otherwise recommendations stay marked as requiring research.' } } },
              },
            },
          },
        },
      },
      responses: { 200: { description: 'An existing plan for this audit' }, 201: { description: 'Plan created' }, 400: err, 404: err, 409: err },
    }),
    get: op('List improvement plans (newest first, without reports)', { parameters: [{ name: 'page', in: 'query', schema: { type: 'integer', default: 1 } }, { name: 'limit', in: 'query', schema: { type: 'integer', default: 20, maximum: 100 } }, { name: 'url', in: 'query', schema: { type: 'string' } }] }),
  },
  [`${P}/providers`]: { get: op('Which AI and research providers the plan stages would use (no secrets)') },
  [`${P}/audit/{auditId}`]: { get: op('Every plan made for one audit, newest first', { parameters: [{ name: 'auditId', in: 'path', required: true, schema: oid }] }) },
  [`${P}/{id}`]: {
    get: op('A plan, with recommendations optionally filtered', {
      parameters: [idParam, { name: 'priority', in: 'query', schema: { type: 'string', enum: [...PRIORITIES] } }, { name: 'category', in: 'query', schema: { type: 'string', enum: [...CATEGORIES] } }, { name: 'status', in: 'query', schema: { type: 'string', enum: [...STATUSES] } }, { name: 'pageUrl', in: 'query', schema: { type: 'string' } }],
    }),
  },
  [`${P}/{id}/report`]: { get: op('The plan as JSON or Markdown (sections A to K)', { parameters: [idParam, { name: 'format', in: 'query', schema: { type: 'string', enum: ['json', 'markdown'], default: 'json' } }] }) },
  [`${P}/{id}/recommendations/{recommendationId}`]: {
    patch: op('Approve, reject or reset one recommendation', {
      description: `Only the decision is stored (${SETTABLE_STATUSES.join(', ')}). \`implemented\` and \`verified\` are reserved for the future implementation module. Approving does not change any website.`,
      parameters: [idParam, { name: 'recommendationId', in: 'path', required: true, schema: { type: 'string', example: 'REC-001' } }],
      requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['status'], properties: { status: { type: 'string', enum: [...SETTABLE_STATUSES] }, note: { type: 'string', maxLength: 500 } } } } } },
    }),
  },
};
