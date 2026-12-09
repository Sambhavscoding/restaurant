import test from "node:test";
import assert from "node:assert/strict";
import { SetupService, SetupServiceError } from "../setup/setup.service.js";
import { TableSessionError, TableSessionsService } from "./table-sessions.service.js";

const REST_ID = "11111111-1111-4111-8111-111111111111";
const OUTLET_ID = "22222222-2222-4222-8222-222222222222";
const WAITER_A = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const WAITER_B = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const TABLE_1 = "10000000-0000-4000-8000-000000000001";
const TABLE_2 = "20000000-0000-4000-8000-000000000002";
const TABLE_3 = "30000000-0000-4000-8000-000000000003";

function createTableSessionMockPool() {
  const tables = [
    {
      id: TABLE_1,
      restaurant_id: REST_ID,
      outlet_id: OUTLET_ID,
      table_number: "T1",
      qr_token: "qr-t1",
      status: "Empty" as "Empty" | "Occupied" | "Needs cleaning",
      assigned_waiter_id: WAITER_A,
      is_active: true,
      deactivated_at: null as Date | null,
      created_at: new Date(),
      updated_at: new Date(),
    },
    {
      id: TABLE_2,
      restaurant_id: REST_ID,
      outlet_id: OUTLET_ID,
      table_number: "T2",
      qr_token: "qr-t2",
      status: "Empty" as "Empty" | "Occupied" | "Needs cleaning",
      assigned_waiter_id: WAITER_B,
      is_active: true,
      deactivated_at: null as Date | null,
      created_at: new Date(),
      updated_at: new Date(),
    },
    {
      id: TABLE_3,
      restaurant_id: REST_ID,
      outlet_id: OUTLET_ID,
      table_number: "T3",
      qr_token: "qr-t3",
      status: "Occupied" as "Empty" | "Occupied" | "Needs cleaning",
      assigned_waiter_id: WAITER_B,
      is_active: true,
      deactivated_at: null as Date | null,
      created_at: new Date(),
      updated_at: new Date(),
    },
  ];

  const sessions: Array<{
    id: string;
    restaurant_id: string;
    table_id: string;
    join_code: string;
    status: "active" | "closed";
    primary_diner_id: string | null;
    controller_token_hash: string | null;
    controller_revoked_at: Date | null;
    control_claim_expires_at: Date | null;
    join_locked_at: Date | null;
    join_alert_acknowledged_at: Date | null;
    join_alert_acknowledged_by: string | null;
    opened_at: Date;
    closed_at: Date | null;
  }> = [
    {
      id: "50000000-0000-4000-8000-000000000099",
      restaurant_id: REST_ID,
      table_id: TABLE_3,
      join_code: "9999",
      status: "active",
      primary_diner_id: null,
      controller_token_hash: null,
      controller_revoked_at: null,
      control_claim_expires_at: null,
      join_locked_at: null,
      join_alert_acknowledged_at: null,
      join_alert_acknowledged_by: null,
      opened_at: new Date(),
      closed_at: null,
    },
  ];

  let hasPendingOnlinePayment = false;
  let hasOrder = false;
  const audits: Array<{ action: string; reason: string | null }> = [];
  let seq = 1;

  const client = {
    query: async (sql: string, params?: unknown[]) => {
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK" || sql.includes("set_config")) {
        return { rows: [] };
      }
      if (sql.includes("FROM tables") && sql.includes("id = ANY($1::uuid[])")) {
        const ids = (params?.[0] as string[]) ?? [];
        return {
          rows: tables
            .filter((t) => ids.includes(t.id))
            .sort((a, b) => a.id.localeCompare(b.id))
            .map((t) => ({ ...t })),
        };
      }
      if (sql.includes("FROM tables") && sql.includes("WHERE id = $1")) {
        const t = tables.find((x) => x.id === params?.[0]);
        return { rows: t ? [{ ...t }] : [] };
      }
      if (sql.includes("SELECT id FROM table_sessions WHERE table_id = $1 AND status = 'active'")) {
        const s = sessions.find((x) => x.table_id === params?.[0] && x.status === "active");
        return { rows: s ? [{ id: s.id }] : [] };
      }
      if (sql.includes("SELECT id FROM table_sessions WHERE status = 'active' AND join_code = $1")) {
        const s = sessions.find((x) => x.status === "active" && x.join_code === params?.[0]);
        return { rows: s ? [{ id: s.id }] : [] };
      }
      if (sql.includes("FROM table_sessions ts") && sql.includes("WHERE ts.table_id = $1")) {
        const s = sessions.find((x) => x.table_id === params?.[0] && x.status === "active");
        return { rows: s ? [{ ...s }] : [] };
      }
      if (sql.includes("FROM payment_attempts pa")) {
        return { rows: hasPendingOnlinePayment ? [{ id: "pa-1" }] : [] };
      }
      if (sql.includes("SELECT id FROM orders WHERE table_session_id")) {
        return { rows: hasOrder ? [{ id: "ord-1" }] : [] };
      }
      if (sql.includes("INSERT INTO table_sessions")) {
        const tableId = String(params?.[1]);
        const code = String(params?.[2]);
        if (
          sessions.some(
            (s) => s.status === "active" && (s.table_id === tableId || s.join_code === code)
          )
        ) {
          const err = new Error("duplicate key") as Error & { code: string };
          err.code = "23505";
          throw err;
        }
        const row = {
          id: `50000000-0000-4000-8000-00000000000${seq++}`,
          restaurant_id: String(params?.[0]),
          table_id: tableId,
          join_code: code,
          status: "active" as const,
          primary_diner_id: null,
          controller_token_hash: null,
          controller_revoked_at: null,
          control_claim_expires_at: null,
          join_locked_at: null,
          join_alert_acknowledged_at: null,
          join_alert_acknowledged_by: null,
          opened_at: new Date(),
          closed_at: null,
        };
        sessions.push(row);
        return { rows: [{ ...row }] };
      }
      if (sql.includes("UPDATE tables") && sql.includes("SET status =")) {
        const t = tables.find((x) => x.id === params?.[0]);
        if (!t) return { rows: [] };
        if (sql.includes("'Occupied'")) t.status = "Occupied";
        else if (sql.includes("'Needs cleaning'")) t.status = "Needs cleaning";
        else if (sql.includes("'Empty'")) t.status = "Empty";
        return { rows: [{ ...t }] };
      }
      if (sql.includes("UPDATE table_sessions") && sql.includes("SET join_code = $2")) {
        const s = sessions.find((x) => x.id === params?.[0]);
        if (!s) return { rows: [] };
        const candidate = String(params?.[1]);
        // Ensure replacement never duplicates another active session's code
        if (sessions.some((x) => x.id !== s.id && x.status === "active" && x.join_code === candidate)) {
          throw new Error("uq_table_sessions_active_code violated");
        }
        s.join_code = candidate;
        s.join_locked_at = null;
        if (params?.[2]) {
          s.controller_token_hash = null;
          s.controller_revoked_at = new Date();
          s.control_claim_expires_at = params?.[3] as Date;
        }
        return { rows: [{ ...s }] };
      }
      if (sql.includes("UPDATE table_sessions") && sql.includes("SET controller_token_hash = NULL")) {
        const s = sessions.find((x) => x.id === params?.[0]);
        if (!s) return { rows: [] };
        s.controller_token_hash = null;
        s.controller_revoked_at = new Date();
        s.control_claim_expires_at = (params?.[1] as Date | null) ?? null;
        return { rows: [{ ...s }] };
      }
      if (sql.includes("UPDATE table_sessions") && sql.includes("SET table_id = $2")) {
        const s = sessions.find((x) => x.id === params?.[0]);
        if (!s) return { rows: [] };
        s.table_id = String(params?.[1]);
        return { rows: [{ ...s }] };
      }
      if (sql.includes("INSERT INTO audit_events")) {
        const match = sql.match(/'([a-z_]+\.[a-z_]+)'/);
        audits.push({
          action: match ? match[1] : "unknown",
          reason: (params?.[3] as string | null) ?? null,
        });
        return { rows: [] };
      }
      return { rows: [] };
    },
    release: () => undefined,
  };

  return {
    tables,
    sessions,
    audits,
    setPendingPayment: (val: boolean) => {
      hasPendingOnlinePayment = val;
    },
    setHasOrder: (val: boolean) => {
      hasOrder = val;
    },
    pool: {
      connect: async () => client,
      query: client.query,
    },
  };
}

test("TableSessionsService handles single-controller transfer, payment-pending block, replacement uniqueness, table move, and cleaning", async () => {
  const mock = createTableSessionMockPool();
  const events: string[] = [];
  const service = new TableSessionsService(mock.pool as never, "phone-secret", {
    onGuestsDisconnected: () => {
      events.push("controller_revoked");
    },
    onTableMoved: (e) => {
      events.push(`moved:${e.fromTableId}->${e.toTableId}:waiter=${e.newWaiterId}`);
    },
  });
  const setupService = new SetupService(mock.pool as never);

  // 1. Open session on T1
  const opened = await service.openTableSession(REST_ID, WAITER_A, TABLE_1);
  assert.equal(opened.table.status, "Occupied");
  assert.notEqual(opened.session.joinCode, "9999");

  // 2. Second simultaneous open on T1 fails
  await assert.rejects(
    () => service.openTableSession(REST_ID, WAITER_A, TABLE_1),
    (err: unknown) => err instanceof TableSessionError && err.code === "TABLE_NOT_EMPTY"
  );

  // 3. Cannot deactivate T1 while session is active
  await assert.rejects(
    () => setupService.deactivateTable(REST_ID, WAITER_A, TABLE_1),
    (err: unknown) => err instanceof SetupServiceError && err.code === "TABLE_HAS_OPEN_SESSION"
  );

  // 4. Transfer control is blocked while an online payment is pending
  mock.setPendingPayment(true);
  await assert.rejects(
    () => service.transferController(REST_ID, WAITER_A, TABLE_1),
    (err: unknown) => err instanceof TableSessionError && err.code === "PAYMENT_PENDING"
  );

  // 5. Transfer control succeeds when no payment pending; warns about loyalty if no order yet
  mock.setPendingPayment(false);
  const transfer = await service.transferController(REST_ID, WAITER_A, TABLE_1);
  assert.equal(transfer.warnLoyaltyChanges, true);
  assert.equal(transfer.session.hasController, false);
  assert.ok(transfer.session.controlClaimExpiresAt !== null);
  assert.ok(events.includes("controller_revoked"));

  // 6. Replacement code never duplicates T3's active code '9999'
  const replaced = await service.replaceJoinCode(REST_ID, WAITER_A, TABLE_1, {
    reason: "Code exposed",
    disconnectAllGuests: true,
  });
  assert.notEqual(replaced.joinCode, "9999");

  // 7. Moving to non-empty T3 is rejected
  await assert.rejects(
    () => service.moveTable(REST_ID, WAITER_A, TABLE_1, TABLE_3),
    (err: unknown) => err instanceof TableSessionError && err.code === "DESTINATION_NOT_EMPTY"
  );

  // 8. Moving to Empty T2 keeps session/code, marks T1 Needs cleaning, notifies WAITER_B
  const moved = await service.moveTable(REST_ID, WAITER_A, TABLE_1, TABLE_2);
  assert.equal(moved.session.joinCode, replaced.joinCode);
  assert.equal(moved.sourceTable.status, "Needs cleaning");
  assert.equal(moved.destinationTable.status, "Occupied");
  assert.ok(events.includes(`moved:${TABLE_1}->${TABLE_2}:waiter=${WAITER_B}`));

  // 9. Waiter marks T1 clean -> Empty
  const cleaned = await service.markTableClean(REST_ID, WAITER_A, TABLE_1);
  assert.equal(cleaned.status, "Empty");
});
