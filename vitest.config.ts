import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    // Two integration files each start their own mongod; starting them concurrently intermittently crashes mongod
    // (fassert) on some machines, so test files run one at a time.
    fileParallelism: false,
    include: ['tests/**/*.test.ts'],
    testTimeout: 30000,
    hookTimeout: 120000,
    // Tests must never reach a real AI provider, whatever the developer's .env says (dotenv does not override these).
    env: { NODE_ENV: 'test', LOG_LEVEL: 'silent', ENABLE_PLAYWRIGHT_FALLBACK: 'false', CONTENT_AI_PROVIDER: 'mock', AUDIT_AI_PROVIDER: 'mock' },
  },
});
