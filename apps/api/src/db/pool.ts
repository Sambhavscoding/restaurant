import { Pool, type PoolConfig } from "pg";
import type { ApiConfig } from "../config/env.js";

/**
 * Creates a small TLS-enabled PostgreSQL pool for Supabase's shared transaction pooler.
 * Does not rely on session-level state or LISTEN/NOTIFY.
 */
export function createDbPool(config: ApiConfig): Pool {
  if (!config.supabaseDbUrl) {
    throw new Error("SUPABASE_DB_URL is required to create the database pool.");
  }

  const poolConfig: PoolConfig = {
    connectionString: config.supabaseDbUrl,
    max: 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    ssl: {
      rejectUnauthorized: config.supabaseSslRejectUnauthorized,
    },
  };

  return new Pool(poolConfig);
}
