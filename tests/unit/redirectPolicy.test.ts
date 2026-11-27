import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { config } from '../../src/config';
import { UnsafeUrlError } from '../../src/shared/errors';
import { startTestSite, type TestSite } from '../test-sites/server';

// Only the local fixture host is exempt from the policy; every other hop gets the real strict policy.
vi.mock('../../src/modules/scraper/utils/ssrf', async (orig) => {
  const actual = await orig<typeof import('../../src/modules/scraper/utils/ssrf')>();
  return {
    ...actual,
    assertSafeUrl: async (u: string | URL) => {
      const url = typeof u === 'string' ? new URL(u) : u;
      if (url.hostname === '127.0.0.1') return url;
      const prev = config.security.allowPrivateNetworks;
      config.security.allowPrivateNetworks = false;
      try {
        return await actual.assertSafeUrl(url);
      } finally {
        config.security.allowPrivateNetworks = prev;
      }
    },
  };
});

import { safeFetch } from '../../src/modules/scraper/utils/safeHttp';

describe('safeFetch re-validates redirect destinations', () => {
  let site: TestSite;
  beforeAll(async () => {
    site = await startTestSite();
  });
  afterAll(() => site.close());

  it('refuses a redirect to the cloud metadata address and never connects to it', async () => {
    const err = await safeFetch(`${site.baseUrl}/redirect-to-metadata`, { timeoutMs: 3000 }).catch((e) => e);
    expect(err).toBeInstanceOf(UnsafeUrlError);
    expect(err.message).toMatch(/Private IP not allowed/);
    expect(site.hits.get('/redirect-to-metadata')).toBe(1);
  });
});
