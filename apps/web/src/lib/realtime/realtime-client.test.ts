import test from "node:test";
import assert from "node:assert/strict";
import type { RealtimeEventEnvelope } from "@restaurant/shared";
import {
  RealtimeClient,
  computeBackoffMs,
  type SnapshotResult,
  type WebSocketLike,
} from "./realtime-client.js";

class MockWebSocket implements WebSocketLike {
  readyState = 0; // CONNECTING
  onopen: ((ev: unknown) => void) | null = null;
  onmessage: ((ev: { data: unknown }) => void) | null = null;
  onclose: ((ev: { code: number; reason?: string }) => void) | null = null;
  onerror: ((ev: unknown) => void) | null = null;
  sent: string[] = [];
  closedWith: { code?: number; reason?: string } | null = null;

  open(): void {
    this.readyState = 1; // OPEN
    this.onopen?.({});
  }

  emitServerMessage(payload: unknown): void {
    this.onmessage?.({ data: JSON.stringify(payload) });
  }

  triggerClose(code: number, reason = ""): void {
    this.readyState = 3; // CLOSED
    this.onclose?.({ code, reason });
  }

  send(data: string): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closedWith = { code, reason };
    this.readyState = 3;
  }
}

async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 6; i += 1) {
    await Promise.resolve();
  }
}

function makeEvent(version: number, type: RealtimeEventEnvelope["type"] = "order.updated"): RealtimeEventEnvelope {
  return {
    type,
    restaurantId: "11111111-1111-4111-8111-111111111111",
    version,
    occurredAt: "2026-12-08T00:00:00.000Z",
    payload: { orderId: `ord-${version}` },
  };
}

test("computeBackoffMs applies exponential backoff with jitter capped at 30s", () => {
  assert.equal(computeBackoffMs(0, () => 1), 1000);
  assert.equal(computeBackoffMs(1, () => 1), 2000);
  assert.equal(computeBackoffMs(4, () => 1), 16000);
  assert.equal(computeBackoffMs(5, () => 1), 30000);
  assert.equal(computeBackoffMs(10, () => 1), 30000);
  assert.equal(computeBackoffMs(10, () => 0), 15000);
});

test("RealtimeClient buffers events during snapshot, ignores duplicates/stale versions, and recovers on server restart", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });

  const sockets: MockWebSocket[] = [];
  const receivedEvents: RealtimeEventEnvelope[] = [];
  let resolveSnapshot!: (val: SnapshotResult) => void;
  let snapshotCalls = 0;

  const client = new RealtimeClient({
    actorType: "guest",
    wsUrl: "ws://127.0.0.1:4000",
    random: () => 1,
    fetchImpl: (async () =>
      ({
        ok: true,
        status: 201,
        json: async () => ({
          ticket: `ticket-${sockets.length + 1}`,
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          actorType: "guest",
        }),
      }) as unknown as Response) as typeof fetch,
    createWebSocket: () => {
      const ws = new MockWebSocket();
      sockets.push(ws);
      return ws;
    },
    onFetchSnapshot: () => {
      snapshotCalls += 1;
      return new Promise<SnapshotResult>((resolve) => {
        resolveSnapshot = resolve;
      });
    },
    onEvent: (event) => {
      receivedEvents.push(event);
    },
  });

  client.start();
  await flushMicrotasks();

  assert.equal(sockets.length, 1);
  const ws1 = sockets[0]!;
  ws1.open();
  assert.deepEqual(JSON.parse(ws1.sent[0]!), { type: "auth", ticket: "ticket-1" });

  // Authenticate -> triggers snapshot fetch & starts buffering
  ws1.emitServerMessage({
    type: "auth_ok",
    actorType: "guest",
    role: "guest",
    restaurantId: "11111111-1111-4111-8111-111111111111",
  });
  assert.equal(snapshotCalls, 1);

  // Events arrive while snapshot is in flight:
  // v9 (stale vs snapshot 10), v10 (already in snapshot 10), v11 (missed between subscribe & snapshot!)
  ws1.emitServerMessage({ type: "event", event: makeEvent(9) });
  ws1.emitServerMessage({ type: "event", event: makeEvent(10) });
  ws1.emitServerMessage({ type: "event", event: makeEvent(11) });
  assert.equal(receivedEvents.length, 0);

  // Snapshot resolves at version 10 -> only v11 is applied
  resolveSnapshot({ version: 10 });
  await flushMicrotasks();
  assert.deepEqual(
    receivedEvents.map((e) => e.version),
    [11]
  );

  // Duplicate v11 and stale v10 are ignored; v12 is applied
  ws1.emitServerMessage({ type: "event", event: makeEvent(11) });
  ws1.emitServerMessage({ type: "event", event: makeEvent(10) });
  ws1.emitServerMessage({ type: "event", event: makeEvent(12) });
  assert.deepEqual(
    receivedEvents.map((e) => e.version),
    [11, 12]
  );

  // Simulate server restart (unexpected close 1006)
  ws1.triggerClose(1006, "Server restarted");
  assert.equal(client.getState().status, "reconnecting");

  // Advance 1000ms for first backoff reconnect
  t.mock.timers.tick(1000);
  await flushMicrotasks();

  assert.equal(sockets.length, 2);
  const ws2 = sockets[1]!;
  ws2.open();
  ws2.emitServerMessage({
    type: "auth_ok",
    actorType: "guest",
    role: "guest",
    restaurantId: "11111111-1111-4111-8111-111111111111",
  });
  assert.equal(snapshotCalls, 2);
  resolveSnapshot({ version: 1 });
  await flushMicrotasks();

  ws2.emitServerMessage({ type: "event", event: makeEvent(2) });
  assert.deepEqual(
    receivedEvents.map((e) => e.version),
    [11, 12, 2]
  );

  client.stop();
});

test("RealtimeClient treats WS_CLOSE_CODES.BILL_PAID as clean session close without revoked transfer message", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });
  const { WS_CLOSE_CODES } = await import("@restaurant/shared");

  const guestSockets: MockWebSocket[] = [];
  const guestStates: Array<{ status: string; revokedMessage: string | null }> = [];
  const guestClient = new RealtimeClient({
    actorType: "guest",
    wsUrl: "ws://127.0.0.1:4000",
    fetchImpl: (async () =>
      ({
        ok: true,
        status: 201,
        json: async () => ({
          ticket: "guest-ticket-paid",
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          actorType: "guest",
        }),
      }) as Response) as typeof fetch,
    createWebSocket: () => {
      const ws = new MockWebSocket();
      guestSockets.push(ws);
      return ws;
    },
    onEvent: () => {},
    onFetchSnapshot: async () => ({}),
    onStateChange: (s) => guestStates.push({ status: s.status, revokedMessage: s.revokedMessage }),
  });

  guestClient.start();
  await flushMicrotasks();
  guestSockets[0]!.open();
  guestSockets[0]!.triggerClose(WS_CLOSE_CODES.BILL_PAID, "Bill paid. Session closed.");
  await flushMicrotasks();

  const last = guestStates[guestStates.length - 1]!;
  assert.equal(last.status, "disconnected");
  assert.equal(last.revokedMessage, null);
  t.mock.timers.tick(60_000);
  await flushMicrotasks();
  assert.equal(guestSockets.length, 1);
  guestClient.stop();
});

test("RealtimeClient stops reconnecting on 4001/4003 auth revocation with actor-specific message", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "setInterval"] });

  const guestSockets: MockWebSocket[] = [];
  const guestClient = new RealtimeClient({
    actorType: "guest",
    wsUrl: "ws://127.0.0.1:4000",
    fetchImpl: (async () =>
      ({
        ok: true,
        status: 201,
        json: async () => ({
          ticket: "guest-ticket",
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          actorType: "guest",
        }),
      }) as unknown as Response) as typeof fetch,
    createWebSocket: () => {
      const ws = new MockWebSocket();
      guestSockets.push(ws);
      return ws;
    },
    onFetchSnapshot: async () => ({ version: 1 }),
    onEvent: () => {},
  });

  guestClient.start();
  await flushMicrotasks();
  guestSockets[0]!.open();
  guestSockets[0]!.triggerClose(4003, "Control was transferred.");

  assert.equal(guestClient.getState().status, "revoked");
  assert.equal(
    guestClient.getState().revokedMessage,
    "Control was transferred. Please ask the waiter."
  );

  // Even after 60s, no reconnect attempt is made
  t.mock.timers.tick(60_000);
  assert.equal(guestSockets.length, 1);
  guestClient.stop();

  const staffSockets: MockWebSocket[] = [];
  const staffClient = new RealtimeClient({
    actorType: "staff",
    wsUrl: "ws://127.0.0.1:4000",
    fetchImpl: (async () =>
      ({
        ok: true,
        status: 201,
        json: async () => ({
          ticket: "staff-ticket",
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          actorType: "staff",
        }),
      }) as unknown as Response) as typeof fetch,
    createWebSocket: () => {
      const ws = new MockWebSocket();
      staffSockets.push(ws);
      return ws;
    },
    onFetchSnapshot: async () => ({ version: 1 }),
    onEvent: () => {},
  });

  staffClient.start();
  await flushMicrotasks();
  staffSockets[0]!.open();
  staffSockets[0]!.triggerClose(4001, "Session revoked.");

  assert.equal(staffClient.getState().status, "revoked");
  assert.equal(staffClient.getState().revokedMessage, "Please sign in again.");
  t.mock.timers.tick(60_000);
  assert.equal(staffSockets.length, 1);
  staffClient.stop();
});
