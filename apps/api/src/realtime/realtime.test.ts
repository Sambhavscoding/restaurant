import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket } from "ws";
import {
  MAX_WS_TICKETS_PER_ACTOR_PER_MIN,
  WsTicketError,
  WsTicketsService,
  hashWsTicket,
} from "../modules/ws-tickets/ws-tickets.service.js";
import { RealtimeHub, WS_CLOSE_CODES, WS_MAX_PAYLOAD_BYTES } from "./realtime-hub.js";

const REST_A = "11111111-1111-4111-8111-111111111111";
const REST_B = "22222222-2222-4222-8222-222222222222";
const STAFF_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const STAFF_SESSION_A = "aaaa1111-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const TABLE_SESSION_A = "bbbb1111-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const TABLE_SESSION_B = "bbbb2222-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const TABLE_A1 = "cccc1111-cccc-4ccc-8ccc-cccccccccccc";
const TABLE_A2 = "cccc2222-cccc-4ccc-8ccc-cccccccccccc";
const ORIGIN = "http://localhost:3000";

interface StoredTicket {
  restaurant_id: string;
  token_hash: string;
  actor_type: "staff" | "guest";
  role: "admin" | "waiter" | "kitchen" | "guest";
  staff_id: string | null;
  staff_session_id: string | null;
  table_session_id: string | null;
  table_id: string | null;
  expires_at: Date;
  used_at: Date | null;
}

function createInMemoryTicketPool() {
  const tickets = new Map<string, StoredTicket>();
  const activeStaffSessions = new Set<string>([STAFF_SESSION_A]);
  const activeGuestSessions = new Set<string>([TABLE_SESSION_A, TABLE_SESSION_B]);

  const client = {
    query: async (sql: string, params?: unknown[]) => {
      if (sql.includes("INSERT INTO ws_tickets")) {
        const [
          restaurant_id,
          token_hash,
          actor_type,
          role,
          staff_id,
          staff_session_id,
          table_session_id,
          table_id,
          expires_at,
        ] = params as [
          string,
          string,
          "staff" | "guest",
          "admin" | "waiter" | "kitchen" | "guest",
          string | null,
          string | null,
          string | null,
          string | null,
          Date,
        ];
        tickets.set(token_hash, {
          restaurant_id,
          token_hash,
          actor_type,
          role,
          staff_id,
          staff_session_id,
          table_session_id,
          table_id,
          expires_at,
          used_at: null,
        });
        return { rows: [] };
      }
      return { rows: [] };
    },
    release: () => {},
  };

  const pool = {
    connect: async () => client,
    query: async (sql: string, params?: unknown[]) => {
      if (sql.includes("app.consume_ws_ticket")) {
        const tokenHash = String(params?.[0] ?? "");
        const row = tickets.get(tokenHash);
        if (!row || row.used_at !== null || row.expires_at.getTime() <= Date.now()) {
          return { rows: [] };
        }
        // Atomic single-use mark
        row.used_at = new Date();
        if (row.actor_type === "staff") {
          if (!row.staff_session_id || !activeStaffSessions.has(row.staff_session_id)) {
            return { rows: [] };
          }
          return {
            rows: [
              {
                actor_type: row.actor_type,
                restaurant_id: row.restaurant_id,
                role: row.role,
                staff_id: row.staff_id,
                staff_session_id: row.staff_session_id,
                table_session_id: null,
                table_id: null,
                session_expires_at: new Date(Date.now() + 3600_000),
              },
            ],
          };
        }
        if (!row.table_session_id || !activeGuestSessions.has(row.table_session_id)) {
          return { rows: [] };
        }
        return {
          rows: [
            {
              actor_type: row.actor_type,
              restaurant_id: row.restaurant_id,
              role: "guest",
              staff_id: null,
              staff_session_id: null,
              table_session_id: row.table_session_id,
              table_id: row.table_id,
              session_expires_at: null,
            },
          ],
        };
      }

      if (sql.includes("app.check_active_ws_sessions")) {
        const staffIds = (params?.[0] as string[]) ?? [];
        const guestIds = (params?.[1] as string[]) ?? [];
        return {
          rows: [
            ...staffIds.map((id) => ({
              session_kind: "staff",
              session_id: id,
              is_active: activeStaffSessions.has(id),
            })),
            ...guestIds.map((id) => ({
              session_kind: "guest",
              session_id: id,
              is_active: activeGuestSessions.has(id),
            })),
          ],
        };
      }

      if (sql.includes("app.cleanup_expired_ws_tickets")) {
        return { rows: [{ cleanup_expired_ws_tickets: 0 }] };
      }

      return { rows: [] };
    },
  };

  return {
    pool,
    tickets,
    activeStaffSessions,
    activeGuestSessions,
  };
}

function waitForMessage(ws: WebSocket): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const onMsg = (data: Buffer | string) => {
      cleanup();
      resolve(JSON.parse(data.toString()) as Record<string, unknown>);
    };
    const onClose = (code: number) => {
      cleanup();
      reject(new Error(`WebSocket closed (${code}) before message`));
    };
    const cleanup = () => {
      ws.off("message", onMsg);
      ws.off("close", onClose);
    };
    ws.on("message", onMsg);
    ws.on("close", onClose);
  });
}

function waitForClose(ws: WebSocket): Promise<{ code: number; reason: string }> {
  return new Promise((resolve) => {
    ws.once("close", (code, reason) => {
      resolve({ code, reason: reason.toString() });
    });
  });
}

test("WsTicketsService: atomic single-use consume, expiry, reuse, revoked session, and rate limits", async () => {
  const { pool, tickets, activeStaffSessions } = createInMemoryTicketPool();
  const service = new WsTicketsService(pool as never);

  const issued = await service.issueTicket({
    actorType: "staff",
    restaurantId: REST_A,
    role: "waiter",
    staffId: STAFF_A,
    staffSessionId: STAFF_SESSION_A,
    ip: "127.0.0.1",
  });

  // Two simultaneous consumes -> exactly one wins
  const [c1, c2] = await Promise.all([
    service.consumeTicket(issued.ticket),
    service.consumeTicket(issued.ticket),
  ]);
  assert.equal([c1, c2].filter(Boolean).length, 1);

  // Reused ticket fails
  const reused = await service.consumeTicket(issued.ticket);
  assert.equal(reused, null);

  // Expired ticket fails
  const issuedExp = await service.issueTicket({
    actorType: "staff",
    restaurantId: REST_A,
    role: "waiter",
    staffId: STAFF_A,
    staffSessionId: STAFF_SESSION_A,
    ip: "127.0.0.1",
  });
  const storedExp = tickets.get(hashWsTicket(issuedExp.ticket))!;
  storedExp.expires_at = new Date(Date.now() - 1000);
  assert.equal(await service.consumeTicket(issuedExp.ticket), null);

  // Revoked session fails
  const issuedRevoked = await service.issueTicket({
    actorType: "staff",
    restaurantId: REST_A,
    role: "waiter",
    staffId: STAFF_A,
    staffSessionId: STAFF_SESSION_A,
    ip: "127.0.0.1",
  });
  activeStaffSessions.delete(STAFF_SESSION_A);
  assert.equal(await service.consumeTicket(issuedRevoked.ticket), null);

  // Per-actor rate limit (20/min)
  const freshService = new WsTicketsService(pool as never);
  for (let i = 0; i < MAX_WS_TICKETS_PER_ACTOR_PER_MIN; i += 1) {
    await freshService.issueTicket({
      actorType: "guest",
      restaurantId: REST_A,
      tableSessionId: TABLE_SESSION_A,
      tableId: TABLE_A1,
      ip: "10.0.0.1",
    });
  }
  await assert.rejects(
    () =>
      freshService.issueTicket({
        actorType: "guest",
        restaurantId: REST_A,
        tableSessionId: TABLE_SESSION_A,
        tableId: TABLE_A1,
        ip: "10.0.0.1",
      }),
    (err: unknown) => err instanceof WsTicketError && err.statusCode === 429
  );
});

test("RealtimeHub: origin check, 5s unauth timeout, URL ticket ignored, scoping, table move, and batched 5-min re-check", async () => {
  const { pool, activeStaffSessions, activeGuestSessions } = createInMemoryTicketPool();
  const ticketService = new WsTicketsService(pool as never);
  const hub = new RealtimeHub(ticketService, {
    allowedOrigin: ORIGIN,
    authTimeoutMs: 60,
    heartbeatIntervalMs: 0,
    recheckIntervalMs: 0,
  });

  const server = http.createServer();
  hub.attach(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const wsBase = `ws://127.0.0.1:${port}`;

  try {
    // 1. Wrong origin rejected on upgrade
    await assert.rejects(
      () =>
        new Promise<void>((resolve, reject) => {
          const badWs = new WebSocket(`${wsBase}/ws`, { origin: "https://evil.example" });
          badWs.once("open", () => {
            badWs.close();
            resolve();
          });
          badWs.once("error", reject);
        })
    );

    // 2. Unauthenticated socket closes after authTimeout and URL ticket is ignored
    const urlTicket = await ticketService.issueTicket({
      actorType: "staff",
      restaurantId: REST_A,
      role: "waiter",
      staffId: STAFF_A,
      staffSessionId: STAFF_SESSION_A,
      ip: "127.0.0.1",
    });
    const unauthWs = new WebSocket(`${wsBase}/ws?ticket=${encodeURIComponent(urlTicket.ticket)}`, {
      origin: ORIGIN,
    });
    const unauthClose = waitForClose(unauthWs);
    const unauthMsg = await waitForMessage(unauthWs);
    assert.equal(unauthMsg.type, "auth_error");
    assert.equal(unauthMsg.code, "AUTH_TIMEOUT");
    assert.equal((await unauthClose).code, WS_CLOSE_CODES.STAFF_UNAUTHORIZED);

    // Unused URL ticket should still be unused since URL param was ignored
    const consumedUnused = await ticketService.consumeTicket(urlTicket.ticket);
    assert.ok(consumedUnused);

    // 3. Connect authenticated staff (REST_A), guest A (REST_A, TABLE_SESSION_A), guest B (REST_B, TABLE_SESSION_B)
    const staffTicket = await ticketService.issueTicket({
      actorType: "staff",
      restaurantId: REST_A,
      role: "waiter",
      staffId: STAFF_A,
      staffSessionId: STAFF_SESSION_A,
      ip: "127.0.0.1",
    });
    const guestATicket = await ticketService.issueTicket({
      actorType: "guest",
      restaurantId: REST_A,
      tableSessionId: TABLE_SESSION_A,
      tableId: TABLE_A1,
      ip: "127.0.0.1",
    });
    const guestBTicket = await ticketService.issueTicket({
      actorType: "guest",
      restaurantId: REST_B,
      tableSessionId: TABLE_SESSION_B,
      tableId: TABLE_A1,
      ip: "127.0.0.1",
    });

    const connectAndAuth = async (ticket: string) => {
      const ws = new WebSocket(`${wsBase}/ws`, { origin: ORIGIN });
      await new Promise<void>((resolve) => ws.once("open", resolve));
      ws.send(JSON.stringify({ type: "auth", ticket }));
      const ok = await waitForMessage(ws);
      assert.equal(ok.type, "auth_ok");
      return ws;
    };

    const staffWs = await connectAndAuth(staffTicket.ticket);
    const guestAWs = await connectAndAuth(guestATicket.ticket);
    const guestBWs = await connectAndAuth(guestBTicket.ticket);

    const guestAEvents: Array<Record<string, unknown>> = [];
    const guestBEvents: Array<Record<string, unknown>> = [];
    const staffEvents: Array<Record<string, unknown>> = [];
    guestAWs.on("message", (d) => guestAEvents.push(JSON.parse(d.toString())));
    guestBWs.on("message", (d) => guestBEvents.push(JSON.parse(d.toString())));
    staffWs.on("message", (d) => staffEvents.push(JSON.parse(d.toString())));

    const hooks = hub.getAppHooks();

    // Staff-only event: guest should not receive table.join_locked
    await hooks.tableSessionEvents?.onTableJoinLocked?.({
      restaurantId: REST_A,
      tableId: TABLE_A1,
      tableNumber: "T1",
      tableSessionId: TABLE_SESSION_A,
    });
    await new Promise((r) => setTimeout(r, 25));
    assert.equal(staffEvents.length, 1);
    assert.equal(guestAEvents.length, 0);
    assert.equal(guestBEvents.length, 0);

    // Table move updates guest A scope without disconnecting
    await hooks.tableSessionEvents?.onTableMoved?.({
      restaurantId: REST_A,
      tableSessionId: TABLE_SESSION_A,
      fromTableId: TABLE_A1,
      toTableId: TABLE_A2,
      toTableNumber: "T2",
      newWaiterId: STAFF_A,
    });
    await new Promise((r) => setTimeout(r, 25));
    assert.deepEqual(hub.getGuestTableIds(TABLE_SESSION_A), [TABLE_A2]);
    assert.equal(guestAEvents.length, 1);
    assert.equal(guestBEvents.length, 0);
    assert.equal(guestAWs.readyState, WebSocket.OPEN);

    // 4. Batched 5-min re-check closes revoked sessions even when hook was skipped
    activeStaffSessions.delete(STAFF_SESSION_A);
    activeGuestSessions.delete(TABLE_SESSION_A);

    const staffCloseP = waitForClose(staffWs);
    const guestACloseP = waitForClose(guestAWs);
    await hub.runSessionRecheck();

    assert.equal((await staffCloseP).code, WS_CLOSE_CODES.STAFF_UNAUTHORIZED);
    assert.equal((await guestACloseP).code, WS_CLOSE_CODES.GUEST_CONTROL_REVOKED);
    assert.equal(guestBWs.readyState, WebSocket.OPEN);

    guestBWs.close();
  } finally {
    await hub.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test("SEC-04: RealtimeHub enforces maxPayload (4096), ignores duplicate auth frames, and caps concurrent upgrades per IP", async () => {
  const { pool } = createInMemoryTicketPool();
  const baseService = new WsTicketsService(pool as never);
  let consumeCalls = 0;
  const wrappedService = {
    consumeTicket: async (ticket: string) => {
      consumeCalls += 1;
      await new Promise((r) => setTimeout(r, 40));
      return baseService.consumeTicket(ticket);
    },
    checkActiveSessions: baseService.checkActiveSessions.bind(baseService),
    cleanupExpiredTickets: baseService.cleanupExpiredTickets.bind(baseService),
  };

  const hub = new RealtimeHub(wrappedService, {
    allowedOrigin: ORIGIN,
    authTimeoutMs: 500,
    heartbeatIntervalMs: 0,
    recheckIntervalMs: 0,
    maxConcurrentPerIp: 2,
  });

  const server = http.createServer();
  hub.attach(server);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = (server.address() as AddressInfo).port;
  const wsBase = `ws://127.0.0.1:${port}`;

  try {
    // 1. Oversized frame (> 4096 bytes) closes socket with 1009 (Message Too Big)
    const bigWs = new WebSocket(`${wsBase}/ws`, { origin: ORIGIN });
    await new Promise<void>((resolve) => bigWs.once("open", resolve));
    const bigCloseP = waitForClose(bigWs);
    bigWs.send("x".repeat(WS_MAX_PAYLOAD_BYTES + 1));
    const bigClose = await bigCloseP;
    assert.equal(bigClose.code, 1009);

    // 2. Duplicate auth frames sent rapidly before first consumeTicket resolves consume only 1 ticket
    const ticket = await baseService.issueTicket({
      actorType: "staff",
      restaurantId: REST_A,
      role: "waiter",
      staffId: STAFF_A,
      staffSessionId: STAFF_SESSION_A,
      ip: "127.0.0.1",
    });
    const dupWs = new WebSocket(`${wsBase}/ws`, { origin: ORIGIN });
    await new Promise<void>((resolve) => dupWs.once("open", resolve));
    dupWs.send(JSON.stringify({ type: "auth", ticket: ticket.ticket }));
    dupWs.send(JSON.stringify({ type: "auth", ticket: ticket.ticket }));
    dupWs.send(JSON.stringify({ type: "auth", ticket: "another-ticket-attempt-123456" }));
    const authOk = await waitForMessage(dupWs);
    assert.equal(authOk.type, "auth_ok");
    assert.equal(consumeCalls, 1);

    // 3. Per-IP concurrent upgrade cap rejects the 3rd simultaneous socket
    const secondWs = new WebSocket(`${wsBase}/ws`, { origin: ORIGIN });
    await new Promise<void>((resolve) => secondWs.once("open", resolve));
    await assert.rejects(
      () =>
        new Promise<void>((resolve, reject) => {
          const thirdWs = new WebSocket(`${wsBase}/ws`, { origin: ORIGIN });
          thirdWs.once("open", () => {
            thirdWs.close();
            resolve();
          });
          thirdWs.once("error", reject);
        })
    );

    secondWs.close();
    dupWs.close();
  } finally {
    await hub.close();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
