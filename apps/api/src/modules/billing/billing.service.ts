import type { Pool } from "pg";
import {
  DEFAULT_RESTAURANT_TIMEZONE,
  getDayBoundsInTimezone,
  getLocalDateInTimezone,
  normalizeTimezone,
  type BillDto,
  type DailySalesReportDto,
  type PaymentAttemptDto,
  type PaymentAttemptStatus,
  type PaymentMethod,
} from "@restaurant/shared";
import { withTenantTransaction, type QueryableClient } from "../../db/tenant-context.js";
import { logSecurityEvent } from "../../security/security-log.js";
import { computeTaxPaise } from "../carts/carts.service.js";

const GST_NOTICE = "dummy value, to be confirmed";
const PG_DEADLOCK_CODE = "40P01";
const BILLING_DEADLOCK_MAX_ATTEMPTS = 2;

async function withDeadlockRetry<T>(route: string, fn: () => Promise<T>): Promise<T> {
  for (let attempt = 1; attempt <= BILLING_DEADLOCK_MAX_ATTEMPTS; attempt += 1) {
    try {
      return await fn();
    } catch (err) {
      const code = (err as { code?: string })?.code;
      if (code === PG_DEADLOCK_CODE && attempt < BILLING_DEADLOCK_MAX_ATTEMPTS) {
        logSecurityEvent({
          event: "billing_deadlock_retry",
          actorType: "system",
          route,
          outcome: `retry_attempt_${attempt + 1}`,
        });
        continue;
      }
      throw err;
    }
  }
  throw new Error("Unreachable deadlock retry state.");
}

export class BillingServiceError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode: number
  ) {
    super(message);
    this.name = "BillingServiceError";
  }
}

export interface BillRow {
  id: string;
  restaurant_id: string;
  table_session_id: string;
  table_id?: string;
  table_number?: string;
  gst_rate_bps?: number;
  subtotal_paise: number;
  tax_paise: number;
  total_paise: number;
  status: "open" | "paid";
  paid_method: PaymentMethod | null;
  paid_at: Date | null;
  bill_requested_at?: Date | null;
  cash_collected_at?: Date | null;
  cash_collected_by?: string | null;
  loyalty_offer_outcome?: "offered" | "accepted" | "declined" | null;
  created_at: Date;
  updated_at: Date;
}

export interface PaymentAttemptRow {
  id: string;
  restaurant_id: string;
  bill_id: string;
  method: PaymentMethod;
  amount_paise: number;
  status: PaymentAttemptStatus;
  provider: string;
  provider_payment_id: string | null;
  expires_at: Date | null;
  failure_reason: string | null;
  created_at: Date;
  updated_at: Date;
}

export function mapPaymentAttempt(row: PaymentAttemptRow): PaymentAttemptDto {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    billId: row.bill_id,
    method: row.method,
    amountPaise: row.amount_paise,
    status: row.status,
    provider: row.provider,
    providerPaymentId: row.provider_payment_id,
    expiresAt: row.expires_at ? new Date(row.expires_at).toISOString() : null,
    failureReason: row.failure_reason,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export function mapBill(
  row: BillRow,
  attempts: PaymentAttemptDto[],
  gstRateBps: number
): BillDto {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    tableSessionId: row.table_session_id,
    ...(row.table_id ? { tableId: row.table_id } : {}),
    ...(row.table_number ? { tableNumber: row.table_number } : {}),
    subtotalPaise: row.subtotal_paise,
    taxPaise: row.tax_paise,
    totalPaise: row.total_paise,
    gstRateBps,
    gstNotice: GST_NOTICE,
    status: row.status,
    paidMethod: row.paid_method,
    paidAt: row.paid_at ? new Date(row.paid_at).toISOString() : null,
    billRequestedAt: row.bill_requested_at
      ? new Date(row.bill_requested_at).toISOString()
      : null,
    cashCollectedAt: row.cash_collected_at
      ? new Date(row.cash_collected_at).toISOString()
      : null,
    cashCollectedBy: row.cash_collected_by ?? null,
    ...(row.loyalty_offer_outcome !== undefined
      ? { loyaltyOfferOutcome: row.loyalty_offer_outcome }
      : {}),
    hasPendingOnlineAttempt: attempts.some((a) => a.status === "pending" && a.method !== "cash"),
    hasPendingCashAttempt: attempts.some((a) => a.status === "pending" && a.method === "cash"),
    attempts,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export interface BillingEventListener {
  onBillUpdated?: (event: {
    restaurantId: string;
    tableSessionId: string;
    billId: string;
  }) => void | Promise<void>;
}

export interface ListBillsOptions {
  date?: string;
  cursor?: string;
  limit?: number;
  includePaid?: boolean;
}

export interface ListBillsResult {
  bills: BillDto[];
  nextCursor: string | null;
  date: string;
  timezone: string;
}

const DEFAULT_PAID_BILLS_LIMIT = 25;
const MAX_PAID_BILLS_LIMIT = 100;

export function encodeBillCursor(paidAt: Date, id: string): string {
  return Buffer.from(JSON.stringify({ paidAt: paidAt.toISOString(), id }), "utf8").toString("base64url");
}

export function decodeBillCursor(cursor: string): { paidAt: Date; id: string } {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as {
      paidAt?: unknown;
      id?: unknown;
    };
    if (typeof parsed.paidAt !== "string" || typeof parsed.id !== "string") {
      throw new Error("Invalid cursor shape");
    }
    const paidAt = new Date(parsed.paidAt);
    if (Number.isNaN(paidAt.getTime())) {
      throw new Error("Invalid cursor timestamp");
    }
    if (!parsed.id.trim()) {
      throw new Error("Invalid cursor id");
    }
    return { paidAt, id: parsed.id };
  } catch {
    throw new BillingServiceError("INVALID_CURSOR", "Invalid pagination cursor.", 400);
  }
}

export class BillingService {
  constructor(
    private readonly pool: Pick<Pool, "connect" | "query">,
    private readonly events: BillingEventListener = {}
  ) {}

  async loadAttemptsForBills(
    client: QueryableClient,
    billIds: string[]
  ): Promise<Map<string, PaymentAttemptDto[]>> {
    const map = new Map<string, PaymentAttemptDto[]>();
    if (billIds.length === 0) return map;

    const res = await client.query<PaymentAttemptRow>(
      `SELECT id, restaurant_id, bill_id, method, amount_paise, status, provider,
              provider_payment_id, expires_at, failure_reason, created_at, updated_at
       FROM payment_attempts
       WHERE bill_id = ANY($1::uuid[])
       ORDER BY created_at DESC, id DESC`,
      [billIds]
    );

    for (const row of res.rows) {
      const list = map.get(row.bill_id) ?? [];
      list.push(mapPaymentAttempt(row));
      map.set(row.bill_id, list);
    }
    return map;
  }

  async recalculateAndGetBill(restaurantId: string, tableSessionId: string): Promise<BillDto> {
    return withDeadlockRetry("billing.recalculateAndGetBill", () =>
      withTenantTransaction(this.pool, restaurantId, async (client) => {
      const sessRes = await client.query<{
        id: string;
        table_id: string;
        table_number: string;
        gst_rate_bps: number;
      }>(
        `SELECT ts.id, ts.table_id, t.table_number, o.gst_rate_bps
         FROM table_sessions ts
         JOIN tables t ON t.restaurant_id = ts.restaurant_id AND t.id = ts.table_id
         JOIN outlets o ON o.restaurant_id = t.restaurant_id AND o.id = t.outlet_id
         WHERE ts.id = $1
         FOR UPDATE OF ts`,
        [tableSessionId]
      );
      const sess = sessRes.rows[0];
      if (!sess) {
        throw new BillingServiceError("SESSION_NOT_FOUND", "Table session not found.", 404);
      }

      const existingBillRes = await client.query<BillRow>(
        `SELECT * FROM bills WHERE table_session_id = $1 FOR UPDATE`,
        [tableSessionId]
      );
      let billRow = existingBillRes.rows[0];
      let attempts: PaymentAttemptDto[] = [];
      if (billRow) {
        const attemptsMap = await this.loadAttemptsForBills(client, [billRow.id]);
        attempts = attemptsMap.get(billRow.id) ?? [];
      }

      const hasPendingOnline = attempts.some(
        (a) => a.status === "pending" && a.method !== "cash"
      );

      // Freeze bill totals once paid or while an online payment attempt is pending
      if (!billRow || (billRow.status === "open" && !hasPendingOnline)) {
        const sumRes = await client.query<{ subtotal_paise: number }>(
          `SELECT COALESCE(SUM(oi.unit_price_paise * oi.quantity), 0)::int AS subtotal_paise
           FROM orders o
           JOIN order_items oi
             ON oi.restaurant_id = o.restaurant_id
            AND oi.order_id = o.id
           WHERE o.table_session_id = $1
             AND o.status IN ('Accepted', 'Preparing', 'Ready', 'Served')`,
          [tableSessionId]
        );

        const subtotalPaise = sumRes.rows[0]?.subtotal_paise ?? 0;
        const taxPaise = computeTaxPaise(subtotalPaise, sess.gst_rate_bps);
        const totalPaise = subtotalPaise + taxPaise;

        const upsertRes = await client.query<BillRow>(
          `INSERT INTO bills (restaurant_id, table_session_id, subtotal_paise, tax_paise, total_paise)
           VALUES ($1, $2, $3, $4, $5)
           ON CONFLICT (restaurant_id, table_session_id)
           DO UPDATE SET
             subtotal_paise = EXCLUDED.subtotal_paise,
             tax_paise = EXCLUDED.tax_paise,
             total_paise = EXCLUDED.total_paise,
             updated_at = now()
           RETURNING *`,
          [restaurantId, tableSessionId, subtotalPaise, taxPaise, totalPaise]
        );
        billRow = upsertRes.rows[0]!;
      }

      billRow.table_id = sess.table_id;
      billRow.table_number = sess.table_number;
      return mapBill(billRow, attempts, sess.gst_rate_bps);
      })
    );
  }

  async requestBill(restaurantId: string, tableSessionId: string): Promise<BillDto> {
    const current = await this.recalculateAndGetBill(restaurantId, tableSessionId);
    if (current.totalPaise <= 0) {
      throw new BillingServiceError(
        "EMPTY_BILL",
        "No accepted orders to bill yet.",
        409
      );
    }

    const updatedBill = await withTenantTransaction(this.pool, restaurantId, async (client) => {
      const sessRes = await client.query<{
        table_id: string;
        table_number: string;
        gst_rate_bps: number;
      }>(
        `SELECT ts.table_id, t.table_number, o.gst_rate_bps
         FROM table_sessions ts
         JOIN tables t ON t.restaurant_id = ts.restaurant_id AND t.id = ts.table_id
         JOIN outlets o ON o.restaurant_id = t.restaurant_id AND o.id = t.outlet_id
         WHERE ts.id = $1`,
        [tableSessionId]
      );
      const sess = sessRes.rows[0];
      if (!sess) {
        throw new BillingServiceError("SESSION_NOT_FOUND", "Table session not found.", 404);
      }

      const billRes = await client.query<BillRow>(
        `UPDATE bills
         SET bill_requested_at = COALESCE(bill_requested_at, now()),
             updated_at = now()
         WHERE table_session_id = $1
         RETURNING *`,
        [tableSessionId]
      );
      const billRow = billRes.rows[0];
      if (!billRow) {
        throw new BillingServiceError("BILL_NOT_FOUND", "Bill not found.", 404);
      }

      const existingReq = await client.query<{ id: string }>(
        `SELECT id FROM service_requests
         WHERE table_session_id = $1
           AND request_type = 'call_waiter'
           AND status IN ('open', 'escalated')
         LIMIT 1`,
        [tableSessionId]
      );
      if (existingReq.rows.length === 0) {
        await client.query(
          `INSERT INTO service_requests (restaurant_id, table_session_id, request_type, escalate_at)
           VALUES ($1, $2, 'call_waiter', now() + interval '5 minutes')`,
          [restaurantId, tableSessionId]
        );
      }

      billRow.table_id = sess.table_id;
      billRow.table_number = sess.table_number;
      const attemptsMap = await this.loadAttemptsForBills(client, [billRow.id]);
      return mapBill(billRow, attemptsMap.get(billRow.id) ?? [], sess.gst_rate_bps);
    });

    if (this.events.onBillUpdated) {
      await this.events.onBillUpdated({
        restaurantId,
        tableSessionId,
        billId: updatedBill.id,
      });
    }
    return updatedBill;
  }

  async listAdminBills(
    restaurantId: string,
    options: ListBillsOptions = {}
  ): Promise<ListBillsResult> {
    const includePaid = options.includePaid !== false;
    if (options.date !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(options.date.trim())) {
      throw new BillingServiceError("INVALID_DATE", "Date must be YYYY-MM-DD.", 400);
    }
    const decodedCursor =
      options.cursor && options.cursor.trim().length > 0
        ? decodeBillCursor(options.cursor.trim())
        : null;
    const rawLimit = options.limit ?? DEFAULT_PAID_BILLS_LIMIT;
    if (!Number.isInteger(rawLimit) || rawLimit < 1 || rawLimit > MAX_PAID_BILLS_LIMIT) {
      throw new BillingServiceError(
        "INVALID_LIMIT",
        `Limit must be an integer between 1 and ${MAX_PAID_BILLS_LIMIT}.`,
        400
      );
    }
    const limit = rawLimit;

    return withDeadlockRetry("billing.listAdminBills", () =>
      withTenantTransaction(this.pool, restaurantId, async (client) => {
        const tzRes = await client.query<{ timezone: string | null }>(
          `SELECT timezone FROM restaurants WHERE id = $1`,
          [restaurantId]
        );
        const timezone = normalizeTimezone(tzRes.rows[0]?.timezone ?? DEFAULT_RESTAURANT_TIMEZONE);
        const targetDate = options.date?.trim() || getLocalDateInTimezone(timezone);
        const { start, end } = getDayBoundsInTimezone(targetDate, timezone);

        // Ensure every active table session with accepted orders has an up-to-date open bill
        // (only needed on the initial page, not cursor follow-ups).
        if (!decodedCursor) {
          const activeSessionsRes = await client.query<{ id: string }>(
            `SELECT DISTINCT o.table_session_id AS id
             FROM orders o
             WHERE o.status IN ('Accepted', 'Preparing', 'Ready', 'Served')
               AND NOT EXISTS (
                 SELECT 1 FROM bills b WHERE b.table_session_id = o.table_session_id
               )
             ORDER BY o.table_session_id`
          );
          if (activeSessionsRes.rows.length > 0) {
            // Match recalculateAndGetBill's lock order (table_sessions FOR UPDATE before bills)
            // in deterministic sorted order to eliminate cross-session deadlocks.
            await client.query(
              `SELECT id FROM table_sessions
               WHERE id = ANY($1::uuid[])
               ORDER BY id
               FOR UPDATE`,
              [activeSessionsRes.rows.map((r) => r.id)]
            );
          }
          for (const s of activeSessionsRes.rows) {
            const sessRes = await client.query<{ gst_rate_bps: number }>(
              `SELECT ol.gst_rate_bps
               FROM table_sessions ts
               JOIN tables t ON t.restaurant_id = ts.restaurant_id AND t.id = ts.table_id
               JOIN outlets ol ON ol.restaurant_id = t.restaurant_id AND ol.id = t.outlet_id
               WHERE ts.id = $1`,
              [s.id]
            );
            const gst = sessRes.rows[0]?.gst_rate_bps ?? 500;
            const sumRes = await client.query<{ subtotal_paise: number }>(
              `SELECT COALESCE(SUM(oi.unit_price_paise * oi.quantity), 0)::int AS subtotal_paise
               FROM orders o
               JOIN order_items oi ON oi.restaurant_id = o.restaurant_id AND oi.order_id = o.id
               WHERE o.table_session_id = $1
                 AND o.status IN ('Accepted', 'Preparing', 'Ready', 'Served')`,
              [s.id]
            );
            const sub = sumRes.rows[0]?.subtotal_paise ?? 0;
            const tax = computeTaxPaise(sub, gst);
            await client.query(
              `INSERT INTO bills (restaurant_id, table_session_id, subtotal_paise, tax_paise, total_paise)
               VALUES ($1, $2, $3, $4, $5)
               ON CONFLICT (restaurant_id, table_session_id) DO NOTHING`,
              [restaurantId, s.id, sub, tax, sub + tax]
            );
          }
        }

        const openRows = decodedCursor
          ? []
          : (
              await client.query<BillRow>(
                `SELECT b.*, ts.table_id, t.table_number, ol.gst_rate_bps
                 FROM bills b
                 JOIN table_sessions ts ON ts.restaurant_id = b.restaurant_id AND ts.id = b.table_session_id
                 JOIN tables t ON t.restaurant_id = ts.restaurant_id AND t.id = ts.table_id
                 JOIN outlets ol ON ol.restaurant_id = t.restaurant_id AND ol.id = t.outlet_id
                 WHERE b.status <> 'paid'
                 ORDER BY b.updated_at DESC, b.created_at DESC, b.id DESC`
              )
            ).rows;

        let paidRows: BillRow[] = [];
        let nextCursor: string | null = null;
        if (includePaid) {
          const paidParams: unknown[] = [start.toISOString(), end.toISOString()];
          let cursorClause = "";
          if (decodedCursor) {
            paidParams.push(decodedCursor.paidAt.toISOString(), decodedCursor.id);
            cursorClause = `AND (b.paid_at, b.id) < ($3::timestamptz, $4::uuid)`;
          }
          paidParams.push(limit + 1);
          const limitIdx = paidParams.length;
          const paidRes = await client.query<BillRow>(
            `SELECT b.*, ts.table_id, t.table_number, ol.gst_rate_bps
             FROM bills b
             JOIN table_sessions ts ON ts.restaurant_id = b.restaurant_id AND ts.id = b.table_session_id
             JOIN tables t ON t.restaurant_id = ts.restaurant_id AND t.id = ts.table_id
             JOIN outlets ol ON ol.restaurant_id = t.restaurant_id AND ol.id = t.outlet_id
             WHERE b.status = 'paid'
               AND b.paid_at >= $1::timestamptz
               AND b.paid_at < $2::timestamptz
               ${cursorClause}
             ORDER BY b.paid_at DESC, b.id DESC
             LIMIT $${limitIdx}`,
            paidParams
          );
          if (paidRes.rows.length > limit) {
            paidRows = paidRes.rows.slice(0, limit);
            const last = paidRows[paidRows.length - 1]!;
            if (last.paid_at) {
              nextCursor = encodeBillCursor(new Date(last.paid_at), last.id);
            }
          } else {
            paidRows = paidRes.rows;
          }
        }

        const combinedRows = [...openRows, ...paidRows];
        const attemptsMap = await this.loadAttemptsForBills(
          client,
          combinedRows.map((r) => r.id)
        );

        return {
          bills: combinedRows.map((row) =>
            mapBill(row, attemptsMap.get(row.id) ?? [], row.gst_rate_bps ?? 500)
          ),
          nextCursor,
          date: targetDate,
          timezone,
        };
      })
    );
  }

  async getDailySalesReport(
    restaurantId: string,
    dateIso?: string
  ): Promise<DailySalesReportDto> {
    if (dateIso !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(dateIso.trim())) {
      throw new BillingServiceError("INVALID_DATE", "Date must be YYYY-MM-DD.", 400);
    }

    return withTenantTransaction(this.pool, restaurantId, async (client) => {
      const tzRes = await client.query<{ timezone: string | null }>(
        `SELECT timezone FROM restaurants WHERE id = $1`,
        [restaurantId]
      );
      const timezone = normalizeTimezone(tzRes.rows[0]?.timezone ?? DEFAULT_RESTAURANT_TIMEZONE);
      const targetDate = dateIso?.trim() || getLocalDateInTimezone(timezone);
      const { start, end } = getDayBoundsInTimezone(targetDate, timezone);

      const paidRes = await client.query<{
        paid_method: PaymentMethod;
        cnt: number;
        total: number;
      }>(
        `SELECT paid_method, COUNT(*)::int AS cnt, COALESCE(SUM(total_paise), 0)::int AS total
         FROM bills
         WHERE status = 'paid'
           AND paid_at >= $1::timestamptz
           AND paid_at < $2::timestamptz
         GROUP BY paid_method`,
        [start.toISOString(), end.toISOString()]
      );

      const byMethod: DailySalesReportDto["byMethod"] = {
        cash: { count: 0, totalPaise: 0 },
        upi: { count: 0, totalPaise: 0 },
        card: { count: 0, totalPaise: 0 },
      };
      let paidBillCount = 0;
      let grossTotalPaise = 0;

      for (const row of paidRes.rows) {
        if (row.paid_method && row.paid_method in byMethod) {
          byMethod[row.paid_method] = { count: row.cnt, totalPaise: row.total };
          paidBillCount += row.cnt;
          grossTotalPaise += row.total;
        }
      }

      const attemptsRes = await client.query<{
        status: "pending" | "failed";
        cnt: number;
        total: number;
      }>(
        `SELECT status, COUNT(*)::int AS cnt, COALESCE(SUM(amount_paise), 0)::int AS total
         FROM payment_attempts
         WHERE status IN ('pending', 'failed')
           AND created_at >= $1::timestamptz
           AND created_at < $2::timestamptz
         GROUP BY status`,
        [start.toISOString(), end.toISOString()]
      );

      const pendingAttempts = { count: 0, totalPaise: 0 };
      const failedAttempts = { count: 0, totalPaise: 0 };
      for (const row of attemptsRes.rows) {
        if (row.status === "pending") {
          pendingAttempts.count = row.cnt;
          pendingAttempts.totalPaise = row.total;
        } else if (row.status === "failed") {
          failedAttempts.count = row.cnt;
          failedAttempts.totalPaise = row.total;
        }
      }

      return {
        date: targetDate,
        timezone,
        paidBillCount,
        grossTotalPaise,
        byMethod,
        pendingAttempts,
        failedAttempts,
        notice: "external refunds not included",
      };
    });
  }
}
