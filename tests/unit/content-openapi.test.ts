import { describe, expect, it } from 'vitest';
import { contentRouter } from '../../src/modules/content-generation/routes';
import { validationRouter } from '../../src/modules/seo-validator/routes';
import { auditRouter } from '../../src/modules/seo-auditor/routes';
import { openApiSpec } from '../../src/modules/scraper/routes/openapi';

const paths = openApiSpec.paths as Record<string, Record<string, unknown>>;

function routesOf(router: unknown, prefix: string): string[] {
  const out: string[] = [];
  for (const layer of (router as any).stack) {
    if (!layer.route) continue;
    // a router mounted with '/' (the audits collection) is the same URL with or without the trailing slash
    const path = (prefix + layer.route.path.replace(/:([A-Za-z]+)/g, '{$1}')).replace(/(.)\/$/, '$1');
    for (const method of Object.keys(layer.route.methods)) out.push(`${method} ${path}`);
  }
  return out;
}

// Keeps the Swagger document in step with the Express routers: every Module 3 and Module 4 route must be documented.
describe.each([
  ['content (Module 3)', contentRouter, '/api/v1/content', 30],
  ['validation (Module 4)', validationRouter, '/api/v1/validation', 10],
  ['SEO auditor (Agent 1)', auditRouter, '/api/v1/seo-audits', 5],
] as const)('%s routes are documented in OpenAPI', (_name, router, prefix, min) => {
  const routed = routesOf(router, prefix);

  it('finds the routes', () => expect(routed.length).toBeGreaterThanOrEqual(min));

  it.each(routed)('%s', (entry) => {
    const [method, path] = entry.split(' ');
    expect(paths[path], `missing path ${path}`).toBeDefined();
    expect(paths[path][method], `missing ${method} on ${path}`).toBeDefined();
  });

  it('documents nothing that is not routed', () => {
    const documented = Object.entries(paths)
      .filter(([p]) => p.startsWith(prefix))
      .flatMap(([p, ops]) => Object.keys(ops).map((m) => `${m} ${p}`));
    expect(documented.filter((d) => !routed.includes(d))).toEqual([]);
  });
});
