const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1"]);

export function resolveE2eDatabaseUrl(env: NodeJS.ProcessEnv = process.env): string {
  const url = (env.E2E_DATABASE_URL ?? env.TEST_DATABASE_URL ?? "").trim();
  if (!url) {
    throw new Error(
      "E2E_DATABASE_URL or TEST_DATABASE_URL is required (must point to local Docker Postgres, e.g. postgres://postgres:test_password@localhost:5433/restaurant_test)."
    );
  }
  return url;
}

/**
 * Hard safety guard for E2E tests:
 * - Refuses production environments
 * - Refuses any non-dummy AI_PROVIDER or non-test_only PAYMENT_MODE
 * - Refuses any non-local database host or Supabase host
 */
export function assertSafeE2eEnvironment(env: NodeJS.ProcessEnv = process.env): string {
  const nodeEnv = (env.NODE_ENV ?? "").trim().toLowerCase();
  const appEnv = (env.APP_ENV ?? "").trim().toLowerCase();
  if (nodeEnv === "production" || appEnv === "production") {
    throw new Error("Refusing to run E2E suite in production environment.");
  }

  const aiProvider = (env.AI_PROVIDER ?? "dummy").trim().toLowerCase();
  if (aiProvider !== "dummy") {
    throw new Error(
      `Refusing to run default E2E suite with AI_PROVIDER="${aiProvider}". Must be "dummy".`
    );
  }

  const paymentMode = (env.PAYMENT_MODE ?? "test_only").trim().toLowerCase();
  if (paymentMode !== "test_only") {
    throw new Error(
      `Refusing to run E2E suite with PAYMENT_MODE="${paymentMode}". Must be "test_only".`
    );
  }

  const dbUrl = resolveE2eDatabaseUrl(env);
  const parsed = new URL(dbUrl);
  const host = parsed.hostname.toLowerCase();
  if (!LOCAL_HOSTS.has(host) || host.includes("supabase")) {
    throw new Error(
      `Refusing E2E database host "${host}". Only local Docker Postgres (localhost / 127.0.0.1) is allowed.`
    );
  }

  const dbName = parsed.pathname.replace(/^\//, "").toLowerCase();
  if (!dbName.includes("test") && !dbName.includes("e2e")) {
    throw new Error(
      `Refusing E2E database "${dbName}": database name must contain "test" or "e2e".`
    );
  }

  const liveUrl = (env.SUPABASE_DB_URL ?? "").trim();
  if (liveUrl) {
    const liveParsed = new URL(liveUrl);
    if (
      liveParsed.hostname.toLowerCase() === host &&
      liveParsed.port === parsed.port &&
      liveParsed.pathname === parsed.pathname
    ) {
      throw new Error("Refusing E2E database: matches SUPABASE_DB_URL.");
    }
  }

  return dbUrl;
}

/**
 * Derives the restricted non-superuser app_api_user connection string for the API server
 * from the local Docker Postgres admin URL.
 */
export function buildE2eAppApiDatabaseUrl(adminUrl: string): string {
  const parsed = new URL(adminUrl);
  parsed.username = "test_api_login";
  parsed.password = "test_api_login_pw";
  return parsed.toString();
}
