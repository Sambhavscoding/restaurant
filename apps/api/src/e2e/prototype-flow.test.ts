import test from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { WebSocket } from "ws";
import { createApp } from "../app.js";
import { loadApiConfig } from "../config/env.js";
import { STAFF_SESSION_COOKIE_NAME } from "../middleware/staff-auth.middleware.js";
import { GUEST_SESSION_COOKIE_NAME } from "../middleware/guest-auth.middleware.js";
import { WsTicketsService, hashWsTicket } from "../modules/ws-tickets/ws-tickets.service.js";
import { RealtimeHub } from "../realtime/realtime-hub.js";

const REST_ID = "11111111-1111-4111-8111-111111111111";
const ADMIN_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TABLE_SESSION_ID = "22222222-2222-4222-8222-222222222222";
const TABLE_ID = "44444444-4444-4444-8444-444444444441";

test("Integrated prototype smoke flow: health, prototype status, WS ticket auth, AI chat, reports, and privacy notice", async () => {
  const tickets = new Map<string, { actor_type: "staff" | "guest"; role: string; expires_at: Date; used_at: Date | null }>();

  const client = {
    query: async (sql: string, params?: unknown[]) => {
      if (sql.includes("INSERT INTO ws_tickets")) {
        const [, tokenHash, actorType, role, , , , , expiresAt] = params as [
          string,
          string,
          "staff" | "guest",
          string,
          unknown,
          unknown,
          unknown,
          unknown,
          Date,
        ];
        tickets.set(tokenHash, { actor_type: actorType, role, expires_at: expiresAt, used_at: null });
        return { rows: [] };
      }
      if (sql.includes("FROM recovery_states")) return { rows: [] };
      if (sql.includes("FROM bills") && sql.includes("GROUP BY paid_method")) return { rows: [] };
      if (sql.includes("FROM payment_attempts") && sql.includes("GROUP BY status")) return { rows: [] };
      if (sql.includes("GROUP BY loyalty_offer_outcome")) return { rows: [] };
      if (sql.includes("SELECT COUNT(*)::int AS cnt")) return { rows: [{ cnt: 0 }] };
      if (sql.includes("AVG(rating_score)")) return { rows: [{ cnt: 0, avg_score: null }] };
      return { rows: [] };
    },
    release: () => {},
  };

  const mockPool = {
    connect: async () => client,
    query: async (sql: string, params?: unknown[]) => {
      if (sql.includes("lookup_staff_session_by_token_hash")) {
        return {
          rows: [
            {
              session_id: "33333333-3333-4333-8333-333333333331",
              restaurant_id: REST_ID,
              staff_id: ADMIN_ID,
              email: "admin@bistro.test",
              display_name: "Demo Owner",
              role: "admin",
              is_active: true,
              expires_at: new Date(Date.now() + 3600_000),
              revoked_at: null,
            },
          ],
        };
      }
      if (sql.includes("lookup_guest_session_by_token_hash")) {
        return {
          rows: [
            {
              restaurant_id: REST_ID,
              table_session_id: TABLE_SESSION_ID,
              table_id: TABLE_ID,
              table_number: "T1",
              session_status: "active",
              primary_diner_id: "dddd1111-dddd-4ddd-8ddd-dddddddddddd",
              controller_revoked_at: null,
            },
          ],
        };
      }
      if (sql.includes("app.consume_ws_ticket")) {
        const hash = String(params?.[0] ?? "");
        const row = tickets.get(hash);
        if (!row || row.used_at || row.expires_at.getTime() <= Date.now()) return { rows: [] };
        row.used_at = new Date();
        return {
          rows: [
            {
              actor_type: row.actor_type,
              restaurant_id: REST_ID,
              role: row.role,
              staff_id: ADMIN_ID,
              staff_session_id: "33333333-3333-4333-8333-333333333331",
              table_session_id: null,
              table_id: null,
              session_expires_at: new Date(Date.now() + 3600_000),
            },
          ],
        };
      }
      return { rows: [] };
    },
  };

  const config = loadApiConfig({
    NODE_ENV: "test",
    PROTOTYPE_DATA_MODE: "dummy",
    PAYMENT_MODE: "test_only",
  });
  const hub = new RealtimeHub(new WsTicketsService(mockPool as never), {
    allowedOrigin: config.frontendOrigin,
    heartbeatIntervalMs: 0,
    recheckIntervalMs: 0,
  });
  const app = createApp(config, { pool: mockPool as never, ...hub.getAppHooks() });
  const server = app.listen(0, "127.0.0.1");
  hub.attach(server);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const port = (server.address() as AddressInfo).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  try {
    // 1. Prototype status & privacy notice
    const statusRes = await fetch(`${baseUrl}/api/prototype/status`);
    assert.equal(statusRes.status, 200);
    const statusBody = (await statusRes.json()) as { dataMode: string; paymentMode: string };
    assert.equal(statusBody.dataMode, "dummy");
    assert.equal(statusBody.paymentMode, "test_only");

    const privRes = await fetch(`${baseUrl}/api/privacy/notice`);
    assert.equal(privRes.status, 200);

    // 2. Staff WS ticket + first-message WS auth
    const ticketRes = await fetch(`${baseUrl}/api/ws-tickets`, {
      method: "POST",
      headers: {
        Cookie: `${STAFF_SESSION_COOKIE_NAME}=staff-tok`,
        Origin: config.frontendOrigin,
        "X-Requested-With": "fetch",
      },
    });
    assert.equal(ticketRes.status, 201);
    const { ticket } = (await ticketRes.json()) as { ticket: string };
    assert.ok(tickets.has(hashWsTicket(ticket)));

    const ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { origin: config.frontendOrigin });
    await new Promise<void>((resolve) => ws.once("open", resolve));
    const authOkP = new Promise<Record<string, unknown>>((resolve) => {
      ws.once("message", (d) => resolve(JSON.parse(d.toString())));
    });
    ws.send(JSON.stringify({ type: "auth", ticket }));
    const authOk = await authOkP;
    assert.equal(authOk.type, "auth_ok");
    ws.close();

    // 3. Guest AI chat fallback (dummy adapter, empty menu -> uncertain fallback)
    const aiRes = await fetch(`${baseUrl}/api/ai/chat`, {
      method: "POST",
      headers: {
        Cookie: `${GUEST_SESSION_COOKIE_NAME}=guest-tok`,
        Origin: config.frontendOrigin,
        "Content-Type": "application/json",
        "X-Requested-With": "fetch",
      },
      body: JSON.stringify({ message: "Show menu", language: "hinglish", baseCartVersion: 0 }),
    });
    assert.equal(aiRes.status, 200);
    const aiBody = (await aiRes.json()) as { fallbackToTapMenu: boolean };
    assert.equal(aiBody.fallbackToTapMenu, true);

    // 4. Admin daily sales & observational pilot reports
    const [dailyRes, pilotRes] = await Promise.all([
      fetch(`${baseUrl}/api/admin/reports/daily`, {
        headers: { Cookie: `${STAFF_SESSION_COOKIE_NAME}=staff-tok` },
      }),
      fetch(`${baseUrl}/api/admin/reports/pilot`, {
        headers: { Cookie: `${STAFF_SESSION_COOKIE_NAME}=staff-tok` },
      }),
    ]);
    assert.equal(dailyRes.status, 200);
    assert.equal(pilotRes.status, 200);
  } finally {
    await hub.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
