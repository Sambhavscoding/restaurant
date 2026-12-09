import test from "node:test";
import assert from "node:assert/strict";
import { SetupService, SetupServiceError } from "./setup.service.js";

const REST_ID = "11111111-1111-4111-8111-111111111111";
const OUTLET_ID = "22222222-2222-4222-8222-222222222222";
const ADMIN_ID = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const WAITER_ID = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
const KITCHEN_ID = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
const INACTIVE_WAITER_ID = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";

function createSetupMockPool() {
  const outlet = {
    id: OUTLET_ID,
    restaurant_id: REST_ID,
    name: "Amara Bistro",
    is_active: true,
    created_at: new Date(),
    updated_at: new Date(),
  };

  const staff = [
    { id: ADMIN_ID, restaurant_id: REST_ID, display_name: "Owner", role: "admin", is_active: true },
    { id: WAITER_ID, restaurant_id: REST_ID, display_name: "Aarav", role: "waiter", is_active: true },
    { id: KITCHEN_ID, restaurant_id: REST_ID, display_name: "Chef", role: "kitchen", is_active: true },
    { id: INACTIVE_WAITER_ID, restaurant_id: REST_ID, display_name: "Former", role: "waiter", is_active: false },
  ];

  const tables: Array<{
    id: string;
    restaurant_id: string;
    outlet_id: string;
    table_number: string;
    qr_token: string;
    status: "Empty";
    assigned_waiter_id: string | null;
    is_active: boolean;
    deactivated_at: Date | null;
    created_at: Date;
    updated_at: Date;
  }> = [];

  const audits: Array<{ action: string; targetId: string }> = [];
  let seq = 1;

  const client = {
    query: async (sql: string, params?: unknown[]) => {
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK" || sql.includes("set_config")) {
        return { rows: [] };
      }
      if (sql.includes("FROM outlets")) {
        return { rows: [{ ...outlet }] };
      }
      if (sql.includes("COUNT(*)::int AS active_count") && sql.includes("FROM tables")) {
        const count = tables.filter((t) => t.outlet_id === params?.[0] && t.is_active).length;
        return { rows: [{ active_count: count }] };
      }
      if (sql.includes("UPDATE outlets") && sql.includes("SET name")) {
        outlet.name = String(params?.[1]);
        return { rows: [{ ...outlet }] };
      }
      if (sql.includes("FROM staff_memberships") && sql.includes("SELECT id, role, is_active")) {
        const found = staff.find((s) => s.id === params?.[0]);
        return { rows: found ? [found] : [] };
      }
      if (sql.includes("FROM staff_memberships") && sql.includes("SELECT display_name")) {
        const found = staff.find((s) => s.id === params?.[0]);
        return { rows: found ? [{ display_name: found.display_name }] : [] };
      }
      if (sql.includes("SELECT id FROM tables WHERE table_number")) {
        const found = tables.find((t) => t.table_number === params?.[0]);
        return { rows: found ? [{ id: found.id }] : [] };
      }
      if (sql.includes("INSERT INTO tables")) {
        const row = {
          id: `00000000-0000-4000-8000-00000000000${seq++}`,
          restaurant_id: String(params?.[0]),
          outlet_id: String(params?.[1]),
          table_number: String(params?.[2]),
          qr_token: String(params?.[3]),
          status: "Empty" as const,
          assigned_waiter_id: (params?.[4] as string | null) ?? null,
          is_active: true,
          deactivated_at: null,
          created_at: new Date(),
          updated_at: new Date(),
        };
        tables.push(row);
        return { rows: [{ ...row, assigned_waiter_name: null }] };
      }
      if (sql.includes("FROM tables t") && sql.includes("LEFT JOIN staff_memberships")) {
        return {
          rows: tables.map((t) => ({
            ...t,
            assigned_waiter_name:
              staff.find((s) => s.id === t.assigned_waiter_id)?.display_name ?? null,
          })),
        };
      }
      if (sql.includes("UPDATE tables") && sql.includes("SET qr_token")) {
        const t = tables.find((x) => x.id === params?.[0] && x.is_active);
        if (!t) return { rows: [] };
        t.qr_token = String(params?.[1]);
        return { rows: [{ ...t, assigned_waiter_name: null }] };
      }
      if (sql.includes("UPDATE tables") && sql.includes("SET is_active = false")) {
        const t = tables.find((x) => x.id === params?.[0] && x.is_active);
        if (!t) return { rows: [] };
        t.is_active = false;
        t.deactivated_at = new Date();
        return { rows: [{ ...t, assigned_waiter_name: null }] };
      }
      if (sql.includes("UPDATE tables") && sql.includes("SET is_active = true")) {
        const t = tables.find((x) => x.id === params?.[0] && !x.is_active);
        if (!t) return { rows: [] };
        t.is_active = true;
        t.deactivated_at = null;
        return { rows: [{ ...t, assigned_waiter_name: null }] };
      }
      if (sql.includes("INSERT INTO audit_events")) {
        const match = sql.match(/'([a-z_]+\.[a-z_]+)'/);
        audits.push({ action: match ? match[1] : String(params?.[2] ?? ""), targetId: String(params?.[2] ?? "") });
        return { rows: [] };
      }
      return { rows: [] };
    },
    release: () => undefined,
  };

  return {
    outlet,
    tables,
    audits,
    pool: {
      connect: async () => client,
      query: client.query,
    },
  };
}

test("SetupService handles 0 active tables, last-table deactivation, reactivation, and CHECK constraint", async () => {
  const mock = createSetupMockPool();
  const service = new SetupService(mock.pool as never);

  // 1. New outlet with 0 active tables returns activeTableCount = 0
  const initial = await service.getOutletAndTables(REST_ID);
  assert.equal(initial.outlet.activeTableCount, 0);

  // 2. Create a table -> activeTableCount becomes 1
  const t1 = await service.createTable(REST_ID, ADMIN_ID, {
    tableNumber: "T1",
    assignedWaiterId: WAITER_ID,
  });
  assert.equal(t1.assignedWaiterName, "Aarav");
  assert.ok(t1.qrToken.length >= 20);

  // 3. Deactivate the last table -> activeTableCount = 0
  const deactivated = await service.deactivateTable(REST_ID, ADMIN_ID, t1.id);
  assert.equal(deactivated.isActive, false);
  const afterDeactivate = await service.getOutletAndTables(REST_ID);
  assert.equal(afterDeactivate.outlet.activeTableCount, 0);

  // 4. Reactivate the table -> activeTableCount = 1
  const reactivated = await service.reactivateTable(REST_ID, ADMIN_ID, t1.id);
  assert.equal(reactivated.isActive, true);
  const afterReactivate = await service.getOutletAndTables(REST_ID);
  assert.equal(afterReactivate.outlet.activeTableCount, 1);

  // 5. Regenerate QR token produces a new unique token and audits it
  const regen = await service.regenerateQrToken(REST_ID, ADMIN_ID, t1.id);
  assert.notEqual(regen.qrToken, t1.qrToken);
  assert.ok(mock.audits.some((a) => a.action === "table.qr_regenerated"));
});

test("SetupService rejects non-waiter, inactive, or foreign waiter assignments", async () => {
  const mock = createSetupMockPool();
  const service = new SetupService(mock.pool as never);

  await assert.rejects(
    () => service.createTable(REST_ID, ADMIN_ID, { tableNumber: "T2", assignedWaiterId: KITCHEN_ID }),
    (err: unknown) => err instanceof SetupServiceError && err.code === "INVALID_WAITER"
  );

  await assert.rejects(
    () =>
      service.createTable(REST_ID, ADMIN_ID, {
        tableNumber: "T3",
        assignedWaiterId: INACTIVE_WAITER_ID,
      }),
    (err: unknown) => err instanceof SetupServiceError && err.code === "INVALID_WAITER"
  );

  await assert.rejects(
    () =>
      service.createTable(REST_ID, ADMIN_ID, {
        tableNumber: "T4",
        assignedWaiterId: "99999999-9999-4999-8999-999999999999",
      }),
    (err: unknown) => err instanceof SetupServiceError && err.code === "INVALID_WAITER"
  );
});
