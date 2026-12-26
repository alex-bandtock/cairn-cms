import { Client, Pool } from 'pg';
import { runMigrations } from '../../src/db/migrate.js';

export const DEFAULT_TEST_DB_URL =
  'postgresql://cairn:cairn@127.0.0.1:5432/cairn_test';

export default async function globalSetup() {
  const testDbUrl = process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_DB_URL;
  const parsed = new URL(testDbUrl);
  const dbName = parsed.pathname.replace(/^\//, '');

  if (!/test/i.test(dbName) || !/^[a-z0-9_]+$/i.test(dbName)) {
    throw new Error(
      `Refusing to run Vitest globalSetup against non-test database name "${dbName}"`,
    );
  }

  const adminUrl = new URL(testDbUrl);
  adminUrl.pathname = '/postgres';

  const adminClient = new Client({ connectionString: adminUrl.toString() });
  await adminClient.connect();
  try {
    const exists = await adminClient.query(
      'SELECT 1 FROM pg_database WHERE datname = $1',
      [dbName],
    );
    if (exists.rowCount === 0) {
      await adminClient.query(`CREATE DATABASE "${dbName}"`);
    }
  } finally {
    await adminClient.end();
  }

  const pool = new Pool({ connectionString: testDbUrl });
  try {
    await runMigrations(pool);
  } finally {
    await pool.end();
  }
}
