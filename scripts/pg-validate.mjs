#!/usr/bin/env node
/**
 * Validate the generated PostgreSQL schema without a live database.
 * Prisma rejects a `sqlite:` URL for a postgresql datasource, so this passes a
 * placeholder connection string purely for schema validation.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';

const root = process.cwd();
execFileSync(process.execPath, ['scripts/prepare-postgres.mjs'], { cwd: root, stdio: 'inherit' });
execFileSync(
  process.execPath,
  [path.join(root, 'node_modules/prisma/build/index.js'), 'validate', '--schema', 'packages/core/prisma/schema.postgres.prisma'],
  {
    cwd: root,
    stdio: 'inherit',
    env: {
      ...process.env,
      DATABASE_URL: process.env.DATABASE_URL_PG || 'postgresql://grid:grid@127.0.0.1:5432/grid?schema=public',
    },
  },
);
console.log(`Validated ${path.relative(root, path.join(root, 'packages/core/prisma/schema.postgres.prisma'))}`);
