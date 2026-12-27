import { Pool, type PoolConfig } from "pg";
import type { ApiConfig } from "../config/env.js";

export function resolvePgSslOption(
  connectionString: string,
  rejectUnauthorized: boolean
): false | { rejectUnauthorized: boolean } {
  if (
    connectionString.includes("sslmode=disable") ||
    /@(localhost|127\.0\.0\.1)(:|\/)/i.test(connectionString)
  ) {
    return false;
  }
  return { rejectUnauthorized };
}

function sanitizePoolErrorMessage(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return raw
    .replace(/postgres(?:ql)?:\/\/\S+/gi, "[redacted-db-url]")
    .replace(/(password|passwd|pwd)=[^\s&;]+/gi, "$1=[redacted]")
    .slice(0, 300);
}

/**
 * Attaches an error handler for idle pool clients so unexpected disconnects
 * are logged without leaking connection details and never crash the process.
 */
export function attachPoolErrorHandler(
  pool: Pick<Pool, "on">,
  logger: (message: string) => void = (msg) => console.error(msg)
): void {
  pool.on("error", (err) => {
    logger(`[db-pool] Unexpected idle client error: ${sanitizePoolErrorMessage(err)}`);
  });
}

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
    ssl: resolvePgSslOption(
      config.supabaseDbUrl,
      config.supabaseSslRejectUnauthorized
    ),
  };

  const pool = new Pool(poolConfig);
  attachPoolErrorHandler(pool);
  return pool;
}
