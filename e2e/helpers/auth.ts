import crypto from "node:crypto";
import type { Browser, BrowserContext } from "@playwright/test";
import { API_PATHS } from "@restaurant/shared";
import { createE2eAdminClient, E2E_FIXTURE } from "./seed-e2e.js";

const STAFF_SESSION_COOKIE_NAME = "ro_staff_session";

export type E2eRole = "diner" | "admin" | "waiter" | "kitchen";

/**
 * Creates an isolated BrowserContext per role so cookies are never shared across roles.
 * For staff roles, seeds a staff_sessions row in the local E2E database and sets the
 * session cookie directly on the context.
 */
export function randomTestIp(): string {
  const bytes = crypto.randomBytes(3);
  return `10.${bytes[0]}.${bytes[1]}.${(bytes[2]! % 253) + 1}`;
}

export async function createRoleContext(
  browser: Browser,
  role: E2eRole,
  baseURL = "http://localhost:3010"
): Promise<BrowserContext> {
  const context = await browser.newContext({
    baseURL,
    extraHTTPHeaders: { "X-Forwarded-For": randomTestIp() },
  });
  if (role === "diner") {
    return context;
  }

  const staff = E2E_FIXTURE.staff[role];
  const token = crypto.randomBytes(32).toString("base64url");
  const tokenHash = crypto.createHash("sha256").update(token, "utf8").digest("hex");
  const expiresAt = new Date(Date.now() + 8 * 60 * 60 * 1000);

  const admin = await createE2eAdminClient();
  try {
    await admin.query(
      `INSERT INTO staff_sessions (restaurant_id, staff_id, token_hash, expires_at)
       VALUES ($1, $2, $3, $4)`,
      [E2E_FIXTURE.restaurantId, staff.id, tokenHash, expiresAt]
    );
  } finally {
    await admin.end();
  }

  const parsedBase = new URL(baseURL);
  await context.addCookies([
    {
      name: STAFF_SESSION_COOKIE_NAME,
      value: token,
      domain: parsedBase.hostname,
      path: "/",
      httpOnly: true,
      sameSite: "Lax",
    },
  ]);

  return context;
}

/**
 * Joins a table as the controlling guest via API so subsequent specs do not
 * repeat the /join UI flow.
 */
export async function joinTableAsController(
  context: BrowserContext,
  options: {
    qrToken?: string;
    joinCode?: string;
    phone?: string;
  } = {}
): Promise<void> {
  const res = await context.request.post(API_PATHS.GUEST_JOIN, {
    headers: { "X-Requested-With": "fetch" },
    data: {
      qrToken: options.qrToken ?? E2E_FIXTURE.tables.t1.qrToken,
      code: options.joinCode ?? E2E_FIXTURE.tables.t1.joinCode,
      phone: options.phone ?? "+91 98765 43210",
    },
  });
  if (!res.ok()) {
    throw new Error(`Failed to join table via helper: ${res.status()} ${await res.text()}`);
  }
}
