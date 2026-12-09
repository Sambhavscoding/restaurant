import test from "node:test";
import assert from "node:assert/strict";
import { ServiceRequestsService } from "./service-requests.service.js";

const REST_ID = "11111111-1111-4111-8111-111111111111";
const SESSION_ID = "50000000-0000-4000-8000-000000000001";
const TABLE_ID = "10000000-0000-4000-8000-000000000001";
const WAITER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function createServiceRequestMockPool() {
  const requests: Array<{
    id: string;
    restaurant_id: string;
    table_session_id: string;
    table_id: string;
    table_number: string;
    assigned_waiter_id: string | null;
    request_type: "call_waiter" | "water";
    status: "open" | "escalated" | "resolved";
    escalate_at: Date;
    acknowledged_at: Date | null;
    acknowledged_by: string | null;
    escalated_at: Date | null;
    resolved_at: Date | null;
    created_at: Date;
  }> = [];
  let seq = 1;

  const client = {
    query: async (sql: string, params?: unknown[]) => {
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK" || sql.includes("set_config")) {
        return { rows: [] };
      }
      if (sql.includes("SELECT service_escalation_seconds FROM outlets")) {
        return { rows: [{ service_escalation_seconds: 120 }] };
      }
      if (sql.includes("INSERT INTO service_requests")) {
        const row = {
          id: `sr-${seq++}`,
          restaurant_id: String(params?.[0]),
          table_session_id: String(params?.[1]),
          table_id: TABLE_ID,
          table_number: "T1",
          assigned_waiter_id: WAITER_ID,
          request_type: params?.[2] as "call_waiter" | "water",
          status: "open" as const,
          escalate_at: params?.[3] as Date,
          acknowledged_at: null,
          acknowledged_by: null,
          escalated_at: null,
          resolved_at: null,
          created_at: new Date(),
        };
        requests.push(row);
        return { rows: [{ id: row.id }] };
      }
      if (sql.includes("FROM service_requests sr") && sql.includes("WHERE sr.id = $1")) {
        const r = requests.find((x) => x.id === params?.[0]);
        return { rows: r ? [{ ...r }] : [] };
      }
      if (sql.includes("sweep_due_service_escalations")) {
        const now = Date.now();
        const due = requests.filter(
          (r) =>
            r.status === "open" &&
            r.acknowledged_at === null &&
            r.escalated_at === null &&
            r.escalate_at.getTime() <= now
        );
        for (const r of due) {
          r.status = "escalated";
          r.escalated_at = new Date();
        }
        return { rows: due.map((r) => ({ ...r })) };
      }
      if (sql.includes("UPDATE service_requests") && sql.includes("SET acknowledged_at")) {
        const r = requests.find((x) => x.id === params?.[0]);
        if (r) {
          r.acknowledged_at = r.acknowledged_at ?? new Date();
          r.acknowledged_by = r.acknowledged_by ?? String(params?.[1]);
        }
        return { rows: r ? [{ acknowledged_at: r.acknowledged_at }] : [] };
      }
      return { rows: [] };
    },
    release: () => undefined,
  };

  return {
    requests,
    pool: {
      connect: async () => client,
      query: client.query,
    },
  };
}

test("ServiceRequestsService sets 120s deadline, escalates overdue requests once across concurrent sweeps, and stops on acknowledgement", async () => {
  const mock = createServiceRequestMockPool();
  let escalatedEvents = 0;
  const service = new ServiceRequestsService(mock.pool as never, {
    onServiceRequestEscalated: () => {
      escalatedEvents++;
    },
  });

  // 1. Created with ~120s escalate_at
  const req1 = await service.createRequest(REST_ID, SESSION_ID, "call_waiter");
  const diffMs = new Date(req1.escalateAt).getTime() - new Date(req1.createdAt).getTime();
  assert.ok(diffMs >= 115_000 && diffMs <= 125_000);

  // 2. Acknowledge before deadline -> overdue sweep does NOT escalate it
  await service.acknowledgeRequest(REST_ID, WAITER_ID, "waiter", req1.id);
  mock.requests[0].escalate_at = new Date(Date.now() - 5000);
  const countAcked = await service.sweepDueEscalations();
  assert.equal(countAcked, 0);

  // 3. Unacknowledged overdue request (simulating server restart recovery) -> two concurrent sweeps escalate once
  const req2 = await service.createRequest(REST_ID, SESSION_ID, "water");
  mock.requests[1].escalate_at = new Date(Date.now() - 5000);
  const [c1, c2] = await Promise.all([
    service.sweepDueEscalations(),
    service.sweepDueEscalations(),
  ]);
  assert.equal(c1 + c2, 1);
  assert.equal(escalatedEvents, 1);
  assert.equal(mock.requests[1].status, "escalated");
});
