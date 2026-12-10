import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { createMemoryDb } from './memoryDb.ts';
import * as schema from './schema.ts';

declare global {
  var _postgresPool: Pool | undefined;
}

const hasSqlConfig = Boolean(process.env.SQL_HOST && process.env.SQL_DB_NAME);

export const createPool = () => {
  if (!hasSqlConfig) {
    return null as unknown as Pool;
  }
  if (!global._postgresPool) {
    global._postgresPool = new Pool({
      host: process.env.SQL_HOST,
      user: process.env.SQL_USER,
      password: process.env.SQL_PASSWORD,
      database: process.env.SQL_DB_NAME,
      max: 10,
      connectionTimeoutMillis: 15000,
    });

    global._postgresPool.on('error', (err) => {
      console.error('Unexpected error on idle SQL pool client:', err);
    });
  }
  return global._postgresPool;
};

let db: NodePgDatabase<typeof schema>;

if (hasSqlConfig) {
  try {
    const pool = createPool();
    db = drizzle(pool, { schema });
  } catch {
    console.warn('[AI Studio] Database connection failed — using in-memory fallback');
    db = createMemoryDb() as unknown as NodePgDatabase<typeof schema>;
  }
} else {
  console.warn('[AI Studio] SQL_HOST not configured — using in-memory database fallback');
  db = createMemoryDb() as unknown as NodePgDatabase<typeof schema>;
}

export { db };
