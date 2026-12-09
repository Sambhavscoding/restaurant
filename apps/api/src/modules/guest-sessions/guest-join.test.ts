import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { createApp } from "../../app.js";
import { loadApiConfig } from "../../config/env.js";
import { GUEST_SESSION_COOKIE_NAME } from "../../middleware/guest-auth.middleware.js";
import { hashPhoneForRestaurant, normalizePhoneNumber } from "./guest-crypto.js";
import { GuestJoinError, GuestJoinService } from "./guest-join.service.js";

const REST_A = "11111111-1111-4111-8111-111111111111";
const REST_B = "22222222-2222-4222-8222-222222222222";
const TABLE_1 = "10000000-0000-4000-8000-000000000001";
const TABLE_2 = "20000000-0000-4000-8000-000000000002";
const SESSION_1 = "50000000-0000-4000-8000-000000000001";

function createGuestJoinMockPool() {
  let tableId = TABLE_1;
  let tableNumber = "T1";
  const session = {
    id: SESSION_1,
    restaurant_id: REST_A,
    table_id: TABLE_1,
    join_code: "4829",
    status: "active" as "active" | "closed",
    primary_diner_id: null as string | null,
    controller_token_hash: null as string | null,
    controller_claimed_at: null as Date | null,
    controller_revoked_at: null as Date | null,
    control_claim_expires_at: null as Date | null,
    join_locked_at: null as Date | null,
    join_alert_acknowledged_at: null as Date | null,
    join_alert_acknowledged_by: null as string | null,
  };

  const diners: Array<{ id: string; phone_hash: string; phone_last4: string }> = [];
  const attempts: Array<{
    table_session_id: string;
    device_hash: string;
    ip_hash: string;
    attempted_at: Date;
  }> = [];
  let seq = 1;

  const client = {
    query: async (sql: string, params?: unknown[]) => {
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK" || sql.includes("set_config")) {
        return { rows: [] };
      }
      if (sql.includes("lookup_table_by_qr_token")) {
        if (params?.[0] === "qr-t1") {
          return {
            rows: [
              {
                restaurant_id: REST_A,
                restaurant_name: "Amara Bistro",
                restaurant_slug: "amara-bistro",
                table_id: TABLE_1,
                table_number: "T1",
                table_status: "Occupied",
                table_is_active: true,
                active_session_id: session.table_id === TABLE_1 ? session.id : null,
                has_controller:
                  session.controller_token_hash !== null && session.controller_revoked_at === null,
                control_claim_expires_at: session.control_claim_expires_at,
                join_locked_at: session.join_locked_at,
              },
            ],
          };
        }
        return { rows: [] };
      }
      if (sql.includes("lookup_guest_session_by_token_hash")) {
        if (session.controller_token_hash !== params?.[0]) return { rows: [] };
        return {
          rows: [
            {
              restaurant_id: session.restaurant_id,
              table_session_id: session.id,
              table_id: tableId,
              table_number: tableNumber,
              session_status: session.status,
              primary_diner_id: session.primary_diner_id,
              controller_revoked_at: session.controller_revoked_at,
            },
          ],
        };
      }
      if (sql.includes("FROM table_sessions") && sql.includes("FOR UPDATE")) {
        return { rows: [{ ...session }] };
      }
      if (sql.includes("DELETE FROM table_join_attempts")) {
        const sid = String(params?.[0]);
        const devHash = String(params?.[1]);
        for (let i = attempts.length - 1; i >= 0; i--) {
          if (attempts[i].table_session_id === sid && attempts[i].device_hash === devHash) {
            attempts.splice(i, 1);
          }
        }
        return { rows: [] };
      }
      if (sql.includes("SELECT") && sql.includes("FROM table_join_attempts")) {
        const sid = String(params?.[0]);
        const devHash = String(params?.[1]);
        const cutoff = params?.[2] as Date;
        const recent = attempts.filter(
          (a) => a.table_session_id === sid && a.attempted_at >= cutoff
        );
        return {
          rows: [
            {
              device_count: recent.filter((a) => a.device_hash === devHash).length,
              table_count: recent.length,
            },
          ],
        };
      }
      if (sql.includes("INSERT INTO table_join_attempts")) {
        attempts.push({
          table_session_id: String(params?.[1]),
          device_hash: String(params?.[2]),
          ip_hash: String(params?.[3]),
          attempted_at: new Date(),
        });
        return { rows: [] };
      }
      if (sql.includes("UPDATE table_sessions") && sql.includes("join_locked_at = now()")) {
        session.join_locked_at = new Date();
        session.join_alert_acknowledged_at = null;
        session.join_alert_acknowledged_by = null;
        return { rows: [] };
      }
      if (sql.includes("INSERT INTO primary_diners")) {
        const hash = String(params?.[1]);
        const last4 = String(params?.[2]);
        let existing = diners.find((d) => d.phone_hash === hash);
        if (!existing) {
          existing = { id: `diner-${seq++}`, phone_hash: hash, phone_last4: last4 };
          diners.push(existing);
        }
        return { rows: [{ id: existing.id }] };
      }
      if (sql.includes("UPDATE table_sessions") && sql.includes("controller_token_hash = $3")) {
        session.primary_diner_id = String(params?.[1]);
        session.controller_token_hash = String(params?.[2]);
        session.controller_claimed_at = new Date();
        session.controller_revoked_at = null;
        session.control_claim_expires_at = null;
        return { rows: [] };
      }
      return { rows: [] };
    },
    release: () => undefined,
  };

  return {
    session,
    attempts,
    moveToTable2: () => {
      tableId = TABLE_2;
      tableNumber = "T2";
      session.table_id = TABLE_2;
    },
    openTransferWindow: () => {
      session.controller_token_hash = null;
      session.controller_revoked_at = new Date();
      session.control_claim_expires_at = new Date(Date.now() + 10 * 60 * 1000);
    },
    pool: {
      connect: async () => client,
      query: client.query,
    },
  };
}

test("phone normalization and restaurant-salted HMAC produce distinct hashes per restaurant", () => {
  const n1 = normalizePhoneNumber("98765 43210");
  const n2 = normalizePhoneNumber("+91-9876543210");
  assert.equal(n1.e164, "+919876543210");
  assert.equal(n1.last4, "3210");
  assert.equal(n2.e164, "+919876543210");

  const hA = hashPhoneForRestaurant(n1.e164, REST_A, "phone-secret");
  const hB = hashPhoneForRestaurant(n1.e164, REST_B, "phone-secret");
  assert.notEqual(hA, hB);
});

test("Single-controller join: two phones race (first wins, second blocked), handover updates primary diner, and 5/15 lockouts trigger", async () => {
  const mock = createGuestJoinMockPool();
  let lockAlerts = 0;
  const service = new GuestJoinService(mock.pool as never, "phone-secret", {
    onTableJoinLocked: () => {
      lockAlerts++;
    },
  });

  // 1. Two phones try to claim control at once -> first wins, second gets TABLE_ALREADY_CONTROLLED
  const firstJoin = await service.joinTable({
    qrToken: "qr-t1",
    code: "4829",
    phone: "9876543210",
    deviceId: "dev-1",
    ip: "10.0.0.1",
  });
  assert.equal(firstJoin.primaryDinerChanged, false);

  await assert.rejects(
    () =>
      service.joinTable({
        qrToken: "qr-t1",
        code: "4829",
        phone: "9876500000",
        deviceId: "dev-2",
        ip: "10.0.0.1",
      }),
    (err: unknown) =>
      err instanceof GuestJoinError &&
      err.code === "TABLE_ALREADY_CONTROLLED" &&
      err.message.includes("already being ordered by another guest")
  );

  // 2. Waiter opens 10-min transfer window -> second phone claims with different phone -> primaryDinerChanged = true
  mock.openTransferWindow();
  const handoverJoin = await service.joinTable({
    qrToken: "qr-t1",
    code: "4829",
    phone: "9876500000",
    deviceId: "dev-2",
    ip: "10.0.0.1",
  });
  assert.equal(handoverJoin.primaryDinerChanged, true);

  // 3. 5 wrong attempts on dev-3 -> DEVICE_LOCKED
  for (let i = 0; i < 5; i++) {
    await assert.rejects(
      () =>
        service.joinTable({
          qrToken: "qr-t1",
          code: "1111",
          phone: "9876511111",
          deviceId: "dev-3",
          ip: "10.0.0.2",
        }),
      (err: unknown) => err instanceof GuestJoinError && err.code === "WRONG_JOIN_CODE"
    );
  }
  await assert.rejects(
    () =>
      service.joinTable({
        qrToken: "qr-t1",
        code: "4829",
        phone: "9876511111",
        deviceId: "dev-3",
        ip: "10.0.0.2",
      }),
    (err: unknown) => err instanceof GuestJoinError && err.code === "DEVICE_LOCKED"
  );

  // 4. 10 more wrong attempts across other devices -> 15 total -> TABLE_JOIN_LOCKED + staff alert
  for (let i = 0; i < 10; i++) {
    await assert.rejects(
      () =>
        service.joinTable({
          qrToken: "qr-t1",
          code: "2222",
          phone: "9876511111",
          deviceId: `dev-extra-${Math.floor(i / 4)}`,
          ip: "10.0.0.3",
        }),
      (err: unknown) => err instanceof GuestJoinError && err.code === "WRONG_JOIN_CODE"
    );
  }
  assert.ok(mock.session.join_locked_at !== null);
  assert.equal(lockAlerts, 1);
});

test("HTTP controller cookie stays valid across table move and shows transfer message when revoked", async () => {
  const mock = createGuestJoinMockPool();
  const config = loadApiConfig({
    APP_ENV: "test",
    OTP_HMAC_SECRET: "test-hmac-secret-32-chars-minimum",
    PHONE_HMAC_SECRET: "test-phone-secret-32-chars-minimum",
    FRONTEND_ORIGIN: "http://localhost:3000",
  });
  const app = createApp(config, { pool: mock.pool as never });
  const server = app.listen(0);
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    const joinRes = await fetch(`${baseUrl}/api/guest/join`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Origin: "http://localhost:3000",
      },
      body: JSON.stringify({
        qrToken: "qr-t1",
        code: "4829",
        phone: "9876543210",
      }),
    });
    assert.equal(joinRes.status, 201);
    const setCookies = joinRes.headers.getSetCookie();
    const guestCookie = setCookies.find((c) => c.startsWith(`${GUEST_SESSION_COOKIE_NAME}=`));
    assert.ok(guestCookie);
    assert.match(guestCookie, /HttpOnly/i);
    const cookieHeader = guestCookie.split(";")[0];

    // Move table -> same controller cookie reflects new tableNumber T2
    mock.moveToTable2();
    const meRes = await fetch(`${baseUrl}/api/guest/me`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(meRes.status, 200);
    const meData = (await meRes.json()) as { guestSession: { tableNumber: string } };
    assert.equal(meData.guestSession.tableNumber, "T2");

    // Controller cookie cannot access staff routes
    const staffRes = await fetch(`${baseUrl}/api/tables`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(staffRes.status, 401);

    // Revoking/transferring controller returns exact message
    mock.session.controller_revoked_at = new Date();
    const revokedRes = await fetch(`${baseUrl}/api/guest/me`, {
      headers: { Cookie: cookieHeader },
    });
    assert.equal(revokedRes.status, 401);
    const revokedBody = (await revokedRes.json()) as { error: { code: string; message: string } };
    assert.equal(revokedBody.error.code, "CONTROLLER_TRANSFERRED");
    assert.equal(revokedBody.error.message, "Control was transferred. Please ask the waiter.");
  } finally {
    server.close();
  }
});
