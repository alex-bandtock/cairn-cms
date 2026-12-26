import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Pool } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { createDb } from './index.js';
import { parseEnv } from '../config/env.js';

export const CAIRN_MIGRATION_LOCK_ID = 742019381;

export function resolveMigrationsFolder(): string {
  const currentDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates = [
    path.resolve(currentDir, '../../drizzle'),
    path.resolve(currentDir, '../drizzle'),
    path.resolve(process.cwd(), 'drizzle'),
  ];

  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'meta', '_journal.json'))) {
      return dir;
    }
  }

  throw new Error(
    `Could not locate Drizzle migrations folder. Checked: ${candidates.join(', ')}`,
  );
}

export async function runMigrations(
  pool: Pool,
  migrationsFolder = resolveMigrationsFolder(),
): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('SELECT pg_advisory_lock($1)', [
      CAIRN_MIGRATION_LOCK_ID,
    ]);
    const lockedDb = drizzle(client);
    await migrate(lockedDb, { migrationsFolder });
  } finally {
    try {
      await client.query('SELECT pg_advisory_unlock($1)', [
        CAIRN_MIGRATION_LOCK_ID,
      ]);
    } catch {
      // Best-effort unlock if connection already closed
    }
    client.release();
  }
}

const isDirectEntry =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) ===
    path.resolve(fileURLToPath(import.meta.url));

if (isDirectEntry) {
  const env = parseEnv(process.env);
  const { pool, close } = createDb(env.DATABASE_URL);
  runMigrations(pool)
    .then(() => {
      console.log('[cairn:db] Migrations completed successfully');
    })
    .catch((err) => {
      console.error('[cairn:db] Migration failed:', err);
      process.exitCode = 1;
    })
    .finally(() => close());
}
