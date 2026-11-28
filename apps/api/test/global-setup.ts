import { execFileSync } from 'node:child_process';
import path from 'node:path';

/**
 * Prepare a throwaway database for the API integration suite.
 * The developer database is never touched: this file is separate and reset.
 *
 * - Default: a throwaway SQLite file, created with `db push`.
 * - `TEST_DATABASE_URL=postgresql://…`: a dedicated PostgreSQL database, reset by
 *   replaying the real migration files (`migrate reset`), so the suite also
 *   proves the PostgreSQL migrations apply.
 */
export async function setup() {
  const root = process.cwd();
  // vitest.config.ts resolves the suite's DATABASE_URL from TEST_DATABASE_URL.
  const url = process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? '';
  const isPostgres = url.startsWith('postgresql:') || url.startsWith('postgres:');
  // Invoke Prisma's CLI entrypoint directly: spawning npx.cmd fails on Windows
  // without a shell, and shell: true would mangle the path (it contains a space).
  const prismaCli = path.join(root, 'node_modules/prisma/build/index.js');

  if (isPostgres) {
    execFileSync(
      process.execPath,
      [prismaCli, 'migrate', 'reset', '--force', '--skip-generate', '--skip-seed', '--schema', 'packages/core/prisma/schema.postgres.prisma'],
      { cwd: root, env: { ...process.env, DATABASE_URL: url }, stdio: 'pipe' },
    );
    return;
  }

  const dbFile = path.join(root, 'packages/core/prisma/test-api.db');
  const sqliteUrl = `file:${dbFile.replace(/\\/g, '/')}`;
  execFileSync(
    process.execPath,
    [prismaCli, 'db', 'push', '--schema', 'packages/core/prisma/schema.prisma', '--skip-generate', '--force-reset'],
    { cwd: root, env: { ...process.env, DATABASE_URL: sqliteUrl }, stdio: 'pipe' },
  );
}

export async function teardown() {
  // The SQLite file is removed by the next setup() with --force-reset; leave it for inspection.
}
