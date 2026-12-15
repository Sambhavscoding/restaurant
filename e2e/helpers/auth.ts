import crypto from "node:crypto";
import type { Browser, BrowserContext } from "@playwright/test";
import { STAFF_SESSION_COOKIE_NAME } from "@restaurant/shared";
import { createE2eAdminClient, E2E_FIXTURE } from "./seed-e2e.js";

export type E2eRole = "diner" | "admin" | "waiter" | "kitchen";

/**
 * Creates an isolated BrowserContext per role so cookies are never shared across roles.
 * For staff roles, seeds a staff_sessions row in the local E2E database and sets the
 * session cookie directly on the context.
 */
export async function createRoleContext(
  browser: Browser,
  role: E2eRole,
  baseURL = "http://localhost:3010"
): Promise<BrowserContext> {
  const context = await browser.newContext({ baseURL });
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
