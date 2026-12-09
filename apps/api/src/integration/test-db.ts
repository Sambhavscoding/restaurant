import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Client, Pool } from "pg";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const MIGRATIONS_DIR = path.resolve(__dirname, "../../../../supabase/migrations");

const BLOCKED_HOST_SUFFIXES = [".supabase.co", ".supabase.com", ".pooler.supabase.com"];

/**
 * Safety guard: refuses to run integration tests unless the target URL
 * clearly points to a disposable test database and never to a live Supabase host.
 */
export function assertSafeTestDatabaseUrl(
  rawUrl: string | undefined,
  env: NodeJS.ProcessEnv = process.env
): string {
  const urlStr = rawUrl?.trim();
  if (!urlStr) {
    throw new Error("TEST_DATABASE_URL is required to run integration tests.");
  }

  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    throw new Error("TEST_DATABASE_URL is not a valid URL.");
  }

  const hostname = parsed.hostname.toLowerCase();
  for (const suffix of BLOCKED_HOST_SUFFIXES) {
    if (hostname === suffix.slice(1) || hostname.endsWith(suffix)) {
      throw new Error(
        `Refusing to run integration tests against live Supabase host "${hostname}".`
      );
    }
  }

  for (const liveEnvKey of ["SUPABASE_DB_URL", "SUPABASE_DIRECT_URL"] as const) {
    const liveVal = env[liveEnvKey]?.trim();
    if (!liveVal) continue;
    try {
      const liveHost = new URL(liveVal).hostname.toLowerCase();
      if (liveHost && liveHost === hostname) {
        throw new Error(
          `Refusing to run integration tests: TEST_DATABASE_URL host "${hostname}" matches ${liveEnvKey}.`
        );
      }
    } catch (err) {
      if (err instanceof Error && err.message.startsWith("Refusing to run")) {
        throw err;
      }
    }
  }

  const dbName = parsed.pathname.replace(/^\/+/, "").toLowerCase();
  const hasTestDbName = dbName.includes("test");
  const hasMarker = env.TEST_DB_MARKER === "true";

  if (!hasTestDbName && !hasMarker) {
    throw new Error(
      `Refusing to run integration tests: database name "${dbName || "(empty)"}" does not contain "test" and TEST_DB_MARKER is not "true".`
    );
  }

  return urlStr;
}

export async function createAdminClient(testDatabaseUrl: string): Promise<Client> {
  const safeUrl = assertSafeTestDatabaseUrl(testDatabaseUrl);
  const client = new Client({ connectionString: safeUrl });
  await client.connect();
  return client;
}

/**
 * Resets public and app schemas on the disposable test database and pre-creates
 * Supabase-compatible NOLOGIN roles (authenticated, service_role) referenced by 0017.
 */
export async function resetTestDatabase(client: Client): Promise<void> {
  await client.query(`
    DROP SCHEMA IF EXISTS app CASCADE;
    DROP SCHEMA IF EXISTS public CASCADE;
    CREATE SCHEMA public;
    GRANT ALL ON SCHEMA public TO CURRENT_USER;
    GRANT ALL ON SCHEMA public TO public;

    DO $$
    BEGIN
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
        CREATE ROLE authenticated NOLOGIN;
      END IF;
      IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'service_role') THEN
        CREATE ROLE service_role NOLOGIN;
      END IF;
    END
    $$;
  `);
}

export async function listMigrationFiles(): Promise<string[]> {
  const entries = await fs.readdir(MIGRATIONS_DIR);
  return entries.filter((f) => f.endsWith(".sql")).sort();
}

export async function applyMigrations(
  client: Client,
  options: { from?: number; upTo?: number } = {}
): Promise<string[]> {
  const allFiles = await listMigrationFiles();
  const from = options.from ?? 1;
  const upTo = options.upTo ?? Number.POSITIVE_INFINITY;

  const selected = allFiles.filter((file) => {
    const match = /^(\d+)_/.exec(file);
    if (!match) return false;
    const num = Number.parseInt(match[1], 10);
    return num >= from && num <= upTo;
  });

  for (const file of selected) {
    const sql = await fs.readFile(path.join(MIGRATIONS_DIR, file), "utf8");
    await client.query(sql);
  }

  return selected;
}

/**
 * Creates a non-superuser, NOBYPASSRLS login role `test_api_login` that inherits
 * `app_api_user` and returns a pg.Pool connected as that role.
 */
export async function createAppApiUserPool(testDatabaseUrl: string): Promise<Pool> {
  const safeUrl = assertSafeTestDatabaseUrl(testDatabaseUrl);
  const admin = await createAdminClient(safeUrl);
  const loginRole = "test_api_login";
  const loginPass = "test_api_login_pw";

  try {
    await admin.query(`
      DO $$
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${loginRole}') THEN
          CREATE ROLE ${loginRole} LOGIN PASSWORD '${loginPass}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
        END IF;
      END
      $$;
      GRANT app_api_user TO ${loginRole};
    `);
  } finally {
    await admin.end();
  }

  const parsed = new URL(safeUrl);
  parsed.username = loginRole;
  parsed.password = loginPass;
  return new Pool({ connectionString: parsed.toString() });
}
