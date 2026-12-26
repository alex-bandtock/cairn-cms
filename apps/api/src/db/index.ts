import { Pool, type PoolConfig } from 'pg';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import * as schema from './schema.js';

export type CairnDb = NodePgDatabase<typeof schema>;

function normalizeDatabaseUrlForParsing(databaseUrl: string): string {
  const hasUnixSocketHost = /[?&]host=(?:\/|%2f)/i.test(databaseUrl);
  if (!hasUnixSocketHost) {
    return databaseUrl;
  }
  if (/^postgres(?:ql)?:\/\/[^/?#]*@(?=[/:])/i.test(databaseUrl)) {
    return databaseUrl.replace(
      /^(postgres(?:ql)?:\/\/[^/?#]*@)(?=[/:])/i,
      '$1localhost',
    );
  }
  if (/^postgres(?:ql)?:\/\/(?=\/|:\d+(?:\/|[?#]|$))/i.test(databaseUrl)) {
    return databaseUrl.replace(
      /^(postgres(?:ql)?:\/\/)(?=\/|:\d+(?:\/|[?#]|$))/i,
      '$1localhost',
    );
  }
  return databaseUrl;
}

export function buildPoolConfig(databaseUrl: string): PoolConfig {
  const parsed = new URL(normalizeDatabaseUrlForParsing(databaseUrl));
  const socketHost = parsed.searchParams.get('host');

  // Explicit Cloud SQL Unix socket support:
  // e.g. postgresql://cairn:pass@localhost/cairn?host=/cloudsql/proj:europe-west2:inst
  // or   postgresql://cairn:pass@/cairn?host=/cloudsql/proj:europe-west2:inst
  if (socketHost && socketHost.startsWith('/')) {
    return {
      host: socketHost,
      port: parsed.port ? Number(parsed.port) : 5432,
      user: decodeURIComponent(parsed.username),
      password: decodeURIComponent(parsed.password),
      database: decodeURIComponent(parsed.pathname.replace(/^\//, '')),
      max: 10,
      idleTimeoutMillis: 30_000,
      connectionTimeoutMillis: 10_000,
    };
  }

  const sslMode = parsed.searchParams.get('sslmode');
  const ssl =
    sslMode && ['require', 'verify-ca', 'verify-full'].includes(sslMode)
      ? { rejectUnauthorized: sslMode !== 'require' }
      : undefined;

  return {
    connectionString: databaseUrl,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    ...(ssl ? { ssl } : {}),
  };
}

export function createDb(databaseUrl: string) {
  const pool = new Pool(buildPoolConfig(databaseUrl));
  const db = drizzle(pool, { schema });

  async function checkHealth(timeoutMs = 3000): Promise<boolean> {
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        pool.query('SELECT 1'),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => reject(new Error('DB healthcheck timeout')),
            timeoutMs,
          );
        }),
      ]);
      return true;
    } catch {
      return false;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function close(): Promise<void> {
    await pool.end();
  }

  return { pool, db, checkHealth, close };
}
