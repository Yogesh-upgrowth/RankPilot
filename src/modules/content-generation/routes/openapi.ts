const TAG = ['AI Content Generation (Module 3)'];
const idParam = (name: string) => ({ name, in: 'path', required: true, schema: { type: 'string', pattern: '^[a-f0-9]{24}$' } });
const scopeQ = { name: 'projectId', in: 'query', required: false, description: 'Optional project scope check', schema: { type: 'string', pattern: '^[a-f0-9]{24}$' } };
const projectQ = { ...scopeQ, required: true, description: 'Project the resource belongs to' };
const secured = [{ apiKey: [] }, { bearer: [] }];
const err = { $ref: '#/components/responses/Error' };
const ok = (d = 'OK') => ({ 200: { description: d }, 400: err, 401: err, 404: err, 429: err });
const accepted = { 202: { description: 'Job accepted. Poll GET /api/v1/content/jobs/{jobId}.' }, 400: err, 401: err, 404: err, 409: err, 429: err, 503: err };
const changed = { 200: { description: 'Updated' }, 400: err, 401: err, 404: err, 409: err, 429: err };

const body = (required: string[], properties: Record<string, unknown>, description?: string) => ({
  required: required.length > 0,
  content: { 'application/json': { schema: { type: 'object', required, properties, description } } },
});
const oid = { type: 'string', pattern: '^[a-f0-9]{24}$' };
const notes = body(['notes'], { notes: { type: 'string', maxLength: 2000 } });

const op = (summary: string, extra: Record<string, unknown> = {}) => ({ tags: TAG, summary, security: secured, responses: ok(), ...extra });

const brandVoiceProps = {
  name: { type: 'string' },
  brandName: { type: 'string' },
  businessDescription: { type: 'string' },
  targetAudience: { type: 'string' },
  industry: { type: 'string' },
  tone: { type: 'string', description: 'One of the supported tones (see validators)' },
  writingStyle: { type: 'string' },
  preferredVocabulary: { type: 'array', items: { type: 'string' } },
  wordsToAvoid: { type: 'array', items: { type: 'string' } },
  formattingPreferences: { type: 'string' },
  readingLevel: { type: 'string' },
  pointOfView: { type: 'string' },
  ctaStyle: { type: 'string' },
  guidelines: { type: 'string' },
  sampleContent: { type: 'string' },
};

const C = '/api/v1/content';
const contentId = idParam('contentId');

export const contentPaths = {
  [`${C}/providers`]: { get: op('List configured AI providers and models (no secrets)') },
  [`${C}/jobs/{jobId}`]: { get: op('Content job status and progress', { parameters: [idParam('jobId'), scopeQ] }) },
  [`${C}/jobs/{jobId}/cancel`]: { post: op('Cancel a queued or running content job', { parameters: [idParam('jobId')] }) },

  [`${C}/strategies`]: {
    post: op('Generate a content strategy from a research run (proposals only)', {
      requestBody: body(['projectId', 'researchId'], { projectId: oid, researchId: oid, maxTopics: { type: 'integer', minimum: 1, maximum: 50, default: 10 }, contentTypes: { type: 'array', items: { type: 'string' } }, targetAudience: { type: 'string' }, brandVoiceId: { ...oid, nullable: true } }),
      responses: accepted,
    }),
  },
  [`${C}/strategies/{strategyId}`]: {
    get: op('Get a strategy', { parameters: [idParam('strategyId'), scopeQ] }),
    patch: op('Edit a strategy (topics, priorities, status)', { parameters: [idParam('strategyId'), scopeQ], requestBody: body([], {}), responses: changed }),
  },

  [`${C}/briefs`]: {
    post: op('Generate a content brief from research data', {
      requestBody: body(['projectId', 'researchId'], { projectId: oid, researchId: oid, strategyId: { ...oid, nullable: true }, topicId: { type: 'string' }, contentType: { type: 'string' }, primaryKeyword: { type: 'string' }, secondaryKeywords: { type: 'array', items: { type: 'string' } }, searchIntent: { type: 'string' }, targetAudience: { type: 'string' }, targetCountry: { type: 'string', minLength: 2, maxLength: 2 }, language: { type: 'string' }, competitorUrls: { type: 'array', items: { type: 'string' } }, brandVoiceId: { ...oid, nullable: true }, existingPageId: { ...oid, nullable: true }, facts: { type: 'array', items: { type: 'string' }, description: 'Verified facts the writer may use. Nothing outside these may be stated as fact.' }, note: { type: 'string' } }),
      responses: accepted,
    }),
  },
  [`${C}/briefs/{briefId}`]: {
    get: op('Get a brief', { parameters: [idParam('briefId'), scopeQ] }),
    patch: op('Edit a brief', { parameters: [idParam('briefId'), scopeQ], requestBody: body([], {}), responses: changed }),
  },
  [`${C}/briefs/{briefId}/approve`]: { post: op('Approve a brief', { parameters: [idParam('briefId'), scopeQ], responses: changed }) },
  [`${C}/briefs/{briefId}/request-revision`]: { post: op('Request changes to a brief', { parameters: [idParam('briefId'), scopeQ], requestBody: notes, responses: changed }) },
  [`${C}/briefs/{briefId}/regenerate`]: { post: op('Regenerate a brief', { parameters: [idParam('briefId'), scopeQ], responses: accepted }) },
  [`${C}/briefs/{briefId}/outline`]: {
    post: op('Generate an outline (or regenerate one section with sectionId)', { parameters: [idParam('briefId'), scopeQ], requestBody: body([], { sectionId: { type: 'string', nullable: true }, note: { type: 'string' } }), responses: accepted }),
    patch: op('Edit the outline', { parameters: [idParam('briefId'), scopeQ], requestBody: body([], {}), responses: changed }),
  },
  [`${C}/briefs/{briefId}/outline/approve`]: { post: op('Approve the outline', { parameters: [idParam('briefId'), scopeQ], responses: changed }) },

  [`${C}/generate`]: {
    post: op('Generate content from an approved brief and outline', {
      description: 'Output is a proposal stored in RankPilot; nothing is published or written to a live site. dryRun:true returns the prompt/cost plan without calling the provider.',
      requestBody: body(['briefId'], { projectId: oid, briefId: oid, allowUnapprovedOutline: { type: 'boolean', default: false }, dryRun: { type: 'boolean', default: false }, instruction: { type: 'string' }, force: { type: 'boolean', default: false } }),
      responses: accepted,
    }),
  },

  [`${C}/brand-voices`]: {
    post: op('Create a brand voice profile', { requestBody: body(['projectId', 'name', 'brandName', 'tone'], { projectId: oid, ...brandVoiceProps }), responses: { 201: { description: 'Created' }, 400: err, 401: err, 404: err, 429: err } }),
    get: op('List brand voice profiles for a project', { parameters: [projectQ] }),
  },
  [`${C}/brand-voices/{brandVoiceId}`]: {
    get: op('Get a brand voice profile', { parameters: [idParam('brandVoiceId'), projectQ] }),
    patch: op('Update a brand voice profile', { parameters: [idParam('brandVoiceId'), projectQ], requestBody: body([], brandVoiceProps, 'At least one field required'), responses: changed }),
    delete: op('Delete a brand voice profile', { parameters: [idParam('brandVoiceId'), projectQ] }),
  },

  [`${C}/refresh/analyze`]: {
    post: op('Analyze existing pages for refresh opportunities and propose updates', {
      requestBody: body(['projectId', 'researchId'], { projectId: oid, researchId: oid, pageIds: { type: 'array', maxItems: 100, items: oid }, maxPages: { type: 'integer', minimum: 1, maximum: 100, default: 10 }, includeProposals: { type: 'boolean', default: true }, brandVoiceId: { ...oid, nullable: true } }),
      responses: accepted,
    }),
  },
  [`${C}/refresh/{refreshId}`]: { get: op('Get a refresh analysis', { parameters: [idParam('refreshId'), scopeQ] }) },

  [`${C}/{contentId}`]: {
    get: op('Get generated content', { parameters: [contentId, scopeQ] }),
    patch: op('Edit content (creates a new version)', { parameters: [contentId, scopeQ], requestBody: body([], {}), responses: changed }),
  },
  [`${C}/{contentId}/contract`]: { get: op('GeneratedSeoContent contract (schema 1.0) consumed by Module 4', { parameters: [contentId, scopeQ] }) },
  [`${C}/{contentId}/regenerate`]: { post: op('Regenerate the whole document', { parameters: [contentId, scopeQ], requestBody: body([], { instruction: { type: 'string' }, confirmOverwriteApproved: { type: 'boolean' } }), responses: accepted }) },
  [`${C}/{contentId}/sections/{sectionId}/regenerate`]: { post: op('Regenerate one section', { parameters: [contentId, { name: 'sectionId', in: 'path', required: true, schema: { type: 'string' } }, scopeQ], requestBody: body([], {}), responses: accepted }) },
  [`${C}/{contentId}/quality-check`]: { post: op('Run the quality checks (optionally with an AI review)', { parameters: [contentId, scopeQ], requestBody: body([], { aiReview: { type: 'boolean', default: false } }), responses: changed }) },
  [`${C}/{contentId}/quality-report`]: { get: op('Latest quality report', { parameters: [contentId, scopeQ] }) },
  [`${C}/{contentId}/approve`]: { post: op('Approve content (blocked on failing quality unless overrideQuality)', { parameters: [contentId, scopeQ], requestBody: body([], { notes: { type: 'string' }, overrideQuality: { type: 'boolean', default: false } }), responses: changed }) },
  [`${C}/{contentId}/reject`]: { post: op('Reject content', { parameters: [contentId, scopeQ], requestBody: notes, responses: changed }) },
  [`${C}/{contentId}/request-revision`]: { post: op('Request revision', { parameters: [contentId, scopeQ], requestBody: notes, responses: changed }) },
  [`${C}/{contentId}/archive`]: { post: op('Archive content', { parameters: [contentId, scopeQ], responses: changed }) },
  [`${C}/{contentId}/versions`]: { get: op('List versions', { parameters: [contentId, scopeQ] }) },
  [`${C}/{contentId}/versions/compare`]: {
    get: op('Compare two versions', { parameters: [contentId, { name: 'from', in: 'query', required: true, schema: oid }, { name: 'to', in: 'query', required: true, schema: oid }, scopeQ] }),
  },
  [`${C}/{contentId}/versions/{versionId}`]: { get: op('Get one version', { parameters: [contentId, idParam('versionId'), scopeQ] }) },
  [`${C}/{contentId}/versions/{versionId}/restore`]: { post: op('Restore a version as a new version', { parameters: [contentId, idParam('versionId'), scopeQ], requestBody: body([], { confirmOverwriteApproved: { type: 'boolean' } }), responses: changed }) },
};
