import path from 'node:path';
import { defineConfig } from 'vitest/config';

const testDb = `file:${path.resolve(process.cwd(), 'packages/core/prisma/test-api.db').replace(/\\/g, '/')}`;

export default defineConfig({
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts'],
    // A dedicated database so the developer file is never used by tests.
    // TEST_DATABASE_URL switches the suite to PostgreSQL (see global-setup.ts).
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: process.env.TEST_DATABASE_URL ?? testDb,
      SESSION_SECRET: 'integration-test-secret-0123456789abcdef0123456789',
      DEV_EXPOSE_TOKENS: 'true',
      BILLING_DEV_MODE: 'true',
      ENABLE_OVERPASS: 'false',
      LOG_LEVEL: 'silent',
      WEB_ORIGIN: 'http://127.0.0.1:5173',
      APP_URL: 'http://127.0.0.1:5173',
      API_URL: 'http://127.0.0.1:8787',
    },
    globalSetup: ['./apps/api/test/global-setup.ts'],
    // One database, one writer: run files sequentially.
    fileParallelism: false,
    pool: 'forks',
    testTimeout: 30_000,
    hookTimeout: 60_000,
  },
});
