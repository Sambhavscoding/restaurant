import { defineConfig } from "@playwright/test";
import { assertSafeE2eEnvironment, buildE2eAppApiDatabaseUrl } from "./e2e/helpers/guards.js";

const e2eAdminDbUrl = assertSafeE2eEnvironment();
const e2eAppDbUrl = buildE2eAppApiDatabaseUrl(e2eAdminDbUrl);

const E2E_API_PORT = 4010;
const E2E_WEB_PORT = 3010;

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: false,
  workers: 1,
  retries: 0,
  timeout: 30_000,
  globalSetup: "./e2e/global-setup.ts",
  use: {
    baseURL: `http://localhost:${E2E_WEB_PORT}`,
    trace: "on-first-retry",
  },
  webServer: [
    {
      command: "node apps/api/dist/server.js",
      url: `http://127.0.0.1:${E2E_API_PORT}/api/health`,
      reuseExistingServer: false,
      timeout: 30_000,
      env: {
        ...process.env,
        APP_ENV: "test",
        NODE_ENV: "test",
        PORT: String(E2E_API_PORT),
        FRONTEND_ORIGIN: `http://localhost:${E2E_WEB_PORT}`,
        PROTOTYPE_DATA_MODE: "dummy",
        PAYMENT_MODE: "test_only",
        AI_PROVIDER: "dummy",
        ENABLE_E2E_OTP_CAPTURE: "true",
        SUPABASE_DB_URL: e2eAppDbUrl,
        SUPABASE_DIRECT_URL: e2eAdminDbUrl,
        SUPABASE_SSL_REJECT_UNAUTHORIZED: "false",
        OTP_HMAC_SECRET: "e2e-otp-hmac-secret-not-for-production",
        PHONE_HMAC_SECRET: "e2e-phone-hmac-secret-not-for-production",
      },
    },
    {
      command: `npx next dev apps/web -p ${E2E_WEB_PORT}`,
      url: `http://localhost:${E2E_WEB_PORT}/join`,
      reuseExistingServer: false,
      timeout: 60_000,
      env: {
        ...process.env,
        API_REWRITE_TARGET: `http://127.0.0.1:${E2E_API_PORT}`,
        NEXT_PUBLIC_WS_URL: `ws://127.0.0.1:${E2E_API_PORT}`,
        NEXT_PUBLIC_PROTOTYPE_DATA_MODE: "dummy",
        NEXT_PUBLIC_PAYMENT_MODE: "test_only",
      },
    },
  ],
});
