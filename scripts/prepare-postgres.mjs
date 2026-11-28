#!/usr/bin/env node
/**
 * Generate the PostgreSQL schema from the canonical SQLite schema.
 *
 * Prisma requires a single literal provider per schema file, so production
 * derives its schema from the one that ships for local development instead of
 * maintaining two hand-edited copies that silently drift.
 *
 * Usage:
 *   node scripts/prepare-postgres.mjs          # write schema.postgres.prisma
 *   node scripts/prepare-postgres.mjs --check  # fail if it is out of date
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const source = path.join(root, 'packages/core/prisma/schema.prisma');
const target = path.join(root, 'packages/core/prisma/schema.postgres.prisma');

const canonical = readFileSync(source, 'utf8');
const generated = [
  '// GENERATED FILE - do not edit.',
  '// Produced by `npm run db:prepare:postgres` from schema.prisma.',
  '// The only difference is the datasource provider; keep it that way.',
  '',
  canonical.replace('provider = "sqlite"', 'provider = "postgresql"'),
].join('\n');

if (process.argv.includes('--check')) {
  let current = '';
  try {
    current = readFileSync(target, 'utf8');
  } catch {
    current = '';
  }
  if (current !== generated) {
    console.error('schema.postgres.prisma is out of date. Run `npm run db:prepare:postgres`.');
    process.exit(1);
  }
  console.log('PostgreSQL schema is in sync with schema.prisma.');
  process.exit(0);
}

writeFileSync(target, generated);
console.log('Wrote packages/core/prisma/schema.postgres.prisma');
