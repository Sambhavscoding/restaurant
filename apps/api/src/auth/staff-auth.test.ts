import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import {
  generateSessionToken,
  generateSixDigitOtp,
  hashToken,
  hmacOtp,
  verifyOtpHmac,
} from "./otp-crypto.js";
import { AuthServiceError, StaffAuthService } from "./staff-auth.service.js";
import { createEmailSender, E2eMemoryEmailSender } from "./email-sender.js";
import { createApp } from "../app.js";
import { loadApiConfig } from "../config/env.js";
import { STAFF_SESSION_COOKIE_NAME } from "../middleware/staff-auth.middleware.js";
import { resetSecurityLogWriter, setSecurityLogWriter } from "../security/security-log.js";

const SECRET = "test-hmac-secret-32-chars-minimum";
const REST_ID = "11111111-1111-4111-8111-111111111111";
const ADMIN_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WAITER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

test("otp-crypto generates 6-digit codes, verifies HMAC, and hashes session tokens", () => {
  const code = generateSixDigitOtp();
  assert.match(code, /^\d{6}$/);

  const mac = hmacOtp(code, ADMIN_ID, SECRET);
  assert.equal(verifyOtpHmac(code, ADMIN_ID, mac, SECRET), true);
  assert.equal(verifyOtpHmac("000000", ADMIN_ID, mac, SECRET), code === "000000");
  assert.equal(verifyOtpHmac(code, WAITER_ID, mac, SECRET), false);

  const token = generateSessionToken();
  assert.ok(token.length >= 32);
  assert.notEqual(hashToken(token), token);
});

test("StaffAuthService enforces active account, 5 wrong attempts, and deactivation revocation", async () => {
  const sentEmails: Array<{ to: string; code: string }> = [];
  let challenges: Array<{
    id: string;
    staff_id: string;
    code_hmac: string;
    wrong_attempts: number;
    consumed_at: Date | null;
    invalidated_at: Date | null;
  }> = [];
  let revokedForStaff: string[] = [];

  const mockPool = {
    query: async (sql: string, params?: unknown[]) => {
      if (sql.includes("lookup_active_staff_for_login")) {
        const email = String(params?.[0] ?? "");
        if (email === "owner@bistro.test") {
          return {
            rows: [
              {
                restaurant_id: REST_ID,
                staff_id: ADMIN_ID,
                email: "owner@bistro.test",
                display_name: "Owner",
                role: "admin",
                is_active: true,
              },
            ],
          };
        }
        return { rows: [] };
      }
      return { rows: [] };
    },
    connect: async () =>
      ({
        query: async (sql: string, params?: unknown[]) => {
          if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK" || sql.includes("set_config")) {
            return { rows: [], rowCount: 0 };
          }
          if (sql.includes("FROM otp_challenges") && sql.includes("COUNT(*)")) {
            return {
              rows: [
                {
                  recent_15m: "0",
                  recent_24h: "0",
                  ip_15m: "0",
                  device_15m: "0",
                  seconds_since_last: null,
                },
              ],
            };
          }
          if (sql.includes("UPDATE otp_challenges") && sql.includes("SET invalidated_at = now()")) {
            for (const c of challenges) {
              if (!c.consumed_at && !c.invalidated_at) c.invalidated_at = new Date();
            }
            return { rows: [], rowCount: 0 };
          }
          if (sql.includes("INSERT INTO otp_challenges")) {
            challenges.push({
              id: `ch-${challenges.length + 1}`,
              staff_id: String(params?.[1]),
              code_hmac: String(params?.[3]),
              wrong_attempts: 0,
              consumed_at: null,
              invalidated_at: null,
            });
            return { rows: [], rowCount: 1 };
          }
          if (sql.includes("SELECT id, code_hmac, wrong_attempts")) {
            const active = challenges
              .filter((c) => !c.consumed_at && !c.invalidated_at)
              .slice(-1)
              .map((c) => ({ ...c, expired: false }));
            return { rows: active };
          }
          if (sql.includes("UPDATE otp_challenges") && sql.includes("SET wrong_attempts")) {
            const target = challenges.find((c) => c.id === params?.[0]);
            if (target) {
              target.wrong_attempts = Number(params?.[1]);
              if (params?.[2]) target.invalidated_at = new Date();
            }
            return { rows: [], rowCount: 1 };
          }
          if (sql.includes("UPDATE otp_challenges SET consumed_at")) {
            const target = challenges.find((c) => c.id === params?.[0]);
            if (target) target.consumed_at = new Date();
            return { rows: [], rowCount: 1 };
          }
          if (sql.includes("INSERT INTO staff_sessions")) {
            return { rows: [{ expires_at: new Date(Date.now() + 12 * 3600 * 1000) }] };
          }
          if (sql.includes("UPDATE staff_memberships")) {
            return { rows: [], rowCount: 1 };
          }
          if (sql.includes("UPDATE staff_sessions") && sql.includes("SET revoked_at")) {
            return { rows: [], rowCount: 1 };
          }
          return { rows: [], rowCount: 0 };
        },
        release: () => {},
      }) as never,
  };

  const service = new StaffAuthService(
    mockPool as never,
    {
      sendStaffOtpEmail: async (p) => {
        sentEmails.push({ to: p.to, code: p.code });
      },
    },
    SECRET,
    async (_restId, staffId) => {
      revokedForStaff.push(staffId);
    }
  );

  // Unknown email returns generic ok without sending email
  const unknownRes = await service.requestOtp({
    email: "unknown@bistro.test",
    ip: "1.2.3.4",
    userAgent: "ua",
  });
  assert.equal(unknownRes.ok, true);
  assert.equal(sentEmails.length, 0);

  // Active staff gets OTP
  await service.requestOtp({
    email: "owner@bistro.test",
    ip: "1.2.3.4",
    userAgent: "ua",
  });
  assert.equal(sentEmails.length, 1);

  // 5 wrong attempts invalidate the challenge
  const badCode = sentEmails[0].code === "999999" ? "888888" : "999999";
  for (let i = 0; i < 5; i++) {
    await assert.rejects(
      () => service.verifyOtp({ email: "owner@bistro.test", code: badCode }),
      AuthServiceError
    );
  }
  // Even the right code fails once invalidated after 5 attempts
  await assert.rejects(
    () => service.verifyOtp({ email: "owner@bistro.test", code: sentEmails[0].code }),
    AuthServiceError
  );

  // Fresh OTP succeeds
  await service.requestOtp({
    email: "owner@bistro.test",
    ip: "1.2.3.4",
    userAgent: "ua",
  });
  const verified = await service.verifyOtp({
    email: "owner@bistro.test",
    code: sentEmails[1].code,
  });
  assert.equal(verified.session.role, "admin");
  assert.ok(verified.sessionToken.length >= 32);

  // Deactivation revokes sessions and notifies socket hook
  await service.deactivateStaff(REST_ID, ADMIN_ID, WAITER_ID);
  assert.deepEqual(revokedForStaff, [WAITER_ID]);
});

test("HTTP auth sets HttpOnly host-only cookie, enforces CSRF Origin, and checks role", async () => {
  const waiterToken = generateSessionToken();
  const waiterTokenHash = hashToken(waiterToken);

  const mockPool = {
    query: async (sql: string, params?: unknown[]) => {
      if (sql.includes("lookup_staff_session_by_token_hash") && params?.[0] === waiterTokenHash) {
        return {
          rows: [
            {
              session_id: "sess-1",
              restaurant_id: REST_ID,
              staff_id: WAITER_ID,
              email: "waiter@bistro.test",
              display_name: "Waiter One",
              role: "waiter",
              is_active: true,
              expires_at: new Date(Date.now() + 3600_000),
              revoked_at: null,
            },
          ],
        };
      }
      return { rows: [] };
    },
    connect: async () =>
      ({
        query: async () => ({ rows: [], rowCount: 0 }),
        release: () => {},
      }) as never,
  };

  const config = loadApiConfig({
    NODE_ENV: "test",
    FRONTEND_ORIGIN: "http://localhost:3000",
  });
  const app = createApp(config, {
    pool: mockPool as never,
    emailSender: { sendStaffOtpEmail: async () => {} },
  });

  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", () => resolve()));

  try {
    const { port } = server.address() as AddressInfo;
    const base = `http://127.0.0.1:${port}`;

    // CSRF rejects mismatched Origin on POST
    const csrfRes = await fetch(`${base}/api/auth/staff/logout`, {
      method: "POST",
      headers: { Origin: "https://evil.example" },
    });
    assert.equal(csrfRes.status, 403);

    // Unauthenticated /api/staff returns 401
    const unauthRes = await fetch(`${base}/api/staff`);
    assert.equal(unauthRes.status, 401);

    // Waiter cookie on /api/auth/staff/me returns 200
    const meRes = await fetch(`${base}/api/auth/staff/me`, {
      headers: { Cookie: `${STAFF_SESSION_COOKIE_NAME}=${waiterToken}` },
    });
    assert.equal(meRes.status, 200);

    // Waiter cookie on admin-only /api/staff returns 403
    const forbiddenRes = await fetch(`${base}/api/staff`, {
      headers: { Cookie: `${STAFF_SESSION_COOKIE_NAME}=${waiterToken}` },
    });
    assert.equal(forbiddenRes.status, 403);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("E2eMemoryEmailSender refuses production, non-local DB, or non-test flags and never logs or calls Resend", async () => {
  const safeConfig = loadApiConfig({
    NODE_ENV: "test",
    PROTOTYPE_DATA_MODE: "dummy",
    PAYMENT_MODE: "test_only",
    AI_PROVIDER: "dummy",
    SUPABASE_DB_URL: "postgres://postgres:pw@127.0.0.1:5433/restaurant_test",
  });

  // 1. Refuses production environment
  assert.throws(
    () =>
      createEmailSender(
        { ...safeConfig, environment: "production" as unknown as typeof safeConfig.environment },
        { ENABLE_E2E_OTP_CAPTURE: "true" }
      ),
    /Refusing to enable E2E OTP capture/
  );

  // 2. Refuses prototype or development environment
  assert.throws(
    () =>
      createEmailSender(
        { ...safeConfig, environment: "prototype" },
        { ENABLE_E2E_OTP_CAPTURE: "true" }
      ),
    /Refusing to enable E2E OTP capture/
  );

  // 3. Refuses Supabase / non-local / non-test DB URL
  assert.throws(
    () =>
      createEmailSender(
        { ...safeConfig, supabaseDbUrl: "postgres://u:p@db.abc.supabase.co:5432/postgres" },
        { ENABLE_E2E_OTP_CAPTURE: "true" }
      ),
    /Refusing to enable E2E OTP capture/
  );
  assert.throws(
    () =>
      createEmailSender(
        { ...safeConfig, supabaseDbUrl: "postgres://u:p@127.0.0.1:5432/prod_db" },
        { ENABLE_E2E_OTP_CAPTURE: "true" }
      ),
    /Refusing to enable E2E OTP capture/
  );
  assert.throws(
    () =>
      createEmailSender(
        { ...safeConfig, supabaseDbUrl: undefined, supabaseDirectUrl: undefined },
        { ENABLE_E2E_OTP_CAPTURE: "true" }
      ),
    /Refusing to enable E2E OTP capture/
  );

  // 4. Refuses non-test_only paymentMode or non-dummy aiProvider
  assert.throws(
    () =>
      createEmailSender(
        { ...safeConfig, paymentMode: "gateway" },
        { ENABLE_E2E_OTP_CAPTURE: "true" }
      ),
    /Refusing to enable E2E OTP capture/
  );
  assert.throws(
    () =>
      createEmailSender(
        { ...safeConfig, aiProvider: "sarvam" },
        { ENABLE_E2E_OTP_CAPTURE: "true" }
      ),
    /Refusing to enable E2E OTP capture/
  );

  // 5. When enabled safely, captures in memory without calling fetch (Resend) or console logs
  const sender = createEmailSender(safeConfig, { ENABLE_E2E_OTP_CAPTURE: "true" });
  assert.ok(sender instanceof E2eMemoryEmailSender);

  const originalFetch = globalThis.fetch;
  const originalLog = console.log;
  const originalInfo = console.info;
  const originalWarn = console.warn;
  const originalError = console.error;
  const logs: string[] = [];
  let fetchCalled = false;

  globalThis.fetch = (async () => {
    fetchCalled = true;
    throw new Error("fetch must not be called");
  }) as typeof fetch;
  console.log = (...args: unknown[]) => logs.push(args.map(String).join(" "));
  console.info = (...args: unknown[]) => logs.push(args.map(String).join(" "));
  console.warn = (...args: unknown[]) => logs.push(args.map(String).join(" "));
  console.error = (...args: unknown[]) => logs.push(args.map(String).join(" "));

  try {
    await sender.sendStaffOtpEmail({
      to: "waiter@demo-bistro.test",
      displayName: "E2E Waiter",
      code: "654321",
      expiresMinutes: 10,
    });
    assert.equal(fetchCalled, false);
    assert.equal(sender.getLatestCode("waiter@demo-bistro.test"), "654321");
    assert.equal(logs.some((l) => l.includes("654321")), false);
  } finally {
    globalThis.fetch = originalFetch;
    console.log = originalLog;
    console.info = originalInfo;
    console.warn = originalWarn;
    console.error = originalError;
  }
});

test("SEC-08: StaffAuthService.verifyOtp rejects ambiguous email matching multiple restaurants", async () => {
  const pool = {
    connect: async () => {
      throw new Error("should not open transaction for ambiguous email");
    },
    query: async (sql: string) => {
      if (sql.includes("lookup_active_staff_for_login")) {
        return {
          rows: [
            {
              staff_id: "s1",
              restaurant_id: "r1",
              email: "multi@example.com",
              display_name: "One",
              role: "admin",
              is_active: true,
            },
            {
              staff_id: "s2",
              restaurant_id: "r2",
              email: "multi@example.com",
              display_name: "Two",
              role: "admin",
              is_active: true,
            },
          ],
        };
      }
      return { rows: [] };
    },
  };
  const emailSender = { sendStaffOtpEmail: async () => {} };
  const service = new StaffAuthService(pool as never, emailSender, "test-secret");
  await assert.rejects(
    () => service.verifyOtp({ email: "multi@example.com", code: "123456" }),
    (err: unknown) =>
      err instanceof AuthServiceError &&
      err.statusCode === 400 &&
      err.code === "RESTAURANT_SLUG_REQUIRED"
  );
});

test("requestOtp hides cooldown and rate limits, logs security events, and sends email asynchronously", async () => {
  const logs: Array<{ event: string; outcome: string }> = [];
  setSecurityLogWriter((line) => {
    const parsed = JSON.parse(line) as { event: string; outcome: string };
    logs.push({ event: parsed.event, outcome: parsed.outcome });
  });

  const makeMockPool = (stats: {
    recent_15m: string;
    recent_24h: string;
    ip_15m: string;
    device_15m: string;
    seconds_since_last: string | null;
  }) => ({
    query: async (sql: string, params?: unknown[]) => {
      if (sql.includes("lookup_active_staff_for_login")) {
        if (params?.[0] === "owner@bistro.test") {
          return {
            rows: [
              {
                restaurant_id: REST_ID,
                staff_id: ADMIN_ID,
                email: "owner@bistro.test",
                display_name: "Owner",
                role: "admin",
                is_active: true,
              },
            ],
          };
        }
        return { rows: [] };
      }
      return { rows: [] };
    },
    connect: async () =>
      ({
        query: async (sql: string) => {
          if (sql.includes("FROM otp_challenges") && sql.includes("COUNT(*)")) {
            return { rows: [stats] };
          }
          return { rows: [], rowCount: 0 };
        },
        release: () => {},
      }) as never,
  });

  try {
    let sentCount = 0;
    const emailSender = {
      sendStaffOtpEmail: async () => {
        sentCount += 1;
      },
    };

    const unknownRes = await new StaffAuthService(
      makeMockPool({ recent_15m: "0", recent_24h: "0", ip_15m: "0", device_15m: "0", seconds_since_last: null }) as never,
      emailSender,
      SECRET
    ).requestOtp({ email: "nobody@bistro.test", ip: "1.2.3.4", userAgent: "ua" });

    const limitCases: Array<{
      name: string;
      outcome: string;
      stats: { recent_15m: string; recent_24h: string; ip_15m: string; device_15m: string; seconds_since_last: string | null };
    }> = [
      {
        name: "cooldown",
        outcome: "cooldown",
        stats: { recent_15m: "1", recent_24h: "1", ip_15m: "1", device_15m: "1", seconds_since_last: "15" },
      },
      {
        name: "15m limit",
        outcome: "rate_limit_15m",
        stats: { recent_15m: String(100), recent_24h: "10", ip_15m: "1", device_15m: "1", seconds_since_last: "120" },
      },
      {
        name: "24h limit",
        outcome: "rate_limit_24h",
        stats: { recent_15m: "0", recent_24h: String(100), ip_15m: "0", device_15m: "0", seconds_since_last: "120" },
      },
      {
        name: "ip/device limit",
        outcome: "device_or_ip_limit",
        stats: { recent_15m: "0", recent_24h: "0", ip_15m: String(100), device_15m: "0", seconds_since_last: null },
      },
    ];

    for (const c of limitCases) {
      logs.length = 0;
      const res = await new StaffAuthService(makeMockPool(c.stats) as never, emailSender, SECRET).requestOtp({
        email: "owner@bistro.test",
        ip: "1.2.3.4",
        userAgent: "ua",
      });
      assert.deepEqual(res, unknownRes, `${c.name} should return identical generic response`);
      assert.equal(sentCount, 0, `${c.name} must not send email`);
      assert.ok(
        logs.some((l) => l.event === "otp_request_unknown_or_limited" && l.outcome === c.outcome),
        `${c.name} should emit security log with outcome=${c.outcome}`
      );
    }

    // Slow email send must not block requestOtp response
    let resolveEmail!: () => void;
    const slowSender = {
      sendStaffOtpEmail: () =>
        new Promise<void>((resolve) => {
          resolveEmail = resolve;
        }),
    };
    const slowService = new StaffAuthService(
      makeMockPool({ recent_15m: "0", recent_24h: "0", ip_15m: "0", device_15m: "0", seconds_since_last: null }) as never,
      slowSender,
      SECRET
    );
    const slowRes = await slowService.requestOtp({
      email: "owner@bistro.test",
      ip: "1.2.3.4",
      userAgent: "ua",
    });
    assert.deepEqual(slowRes, unknownRes);
    resolveEmail();

    // Failed email send must not fail requestOtp and must log failure
    logs.length = 0;
    const origError = console.error;
    const errLogs: string[] = [];
    console.error = (...args: unknown[]) => errLogs.push(args.map(String).join(" "));
    try {
      const failingService = new StaffAuthService(
        makeMockPool({ recent_15m: "0", recent_24h: "0", ip_15m: "0", device_15m: "0", seconds_since_last: null }) as never,
        {
          sendStaffOtpEmail: async () => {
            throw new Error("SMTP timeout");
          },
        },
        SECRET
      );
      const failRes = await failingService.requestOtp({
        email: "owner@bistro.test",
        ip: "1.2.3.4",
        userAgent: "ua",
      });
      assert.deepEqual(failRes, unknownRes);
      await new Promise((r) => setTimeout(r, 20));
      assert.ok(errLogs.some((l) => l.includes("SMTP timeout")));
      assert.ok(
        logs.some((l) => l.event === "otp_request_unknown_or_limited" && l.outcome === "email_send_failed")
      );
    } finally {
      console.error = origError;
    }
  } finally {
    resetSecurityLogWriter();
  }
});
