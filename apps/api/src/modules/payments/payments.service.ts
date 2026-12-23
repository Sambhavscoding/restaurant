import type { Pool } from "pg";
import type { BillDto, PaymentAttemptDto, PaymentMethod } from "@restaurant/shared";
import { withTenantTransaction, type QueryableClient } from "../../db/tenant-context.js";
import { logSecurityEvent } from "../../security/security-log.js";
import { paymentWebhookBodySchema } from "../../security/validation-schemas.js";
import {
  BillingService,
  mapBill,
  mapPaymentAttempt,
  type BillRow,
  type PaymentAttemptRow,
} from "../billing/billing.service.js";
import type { PaymentGatewayAdapter } from "./payment-gateway.adapter.js";

export class PaymentsServiceError extends Error {
  constructor(
    public readonly code: string,
    message: string,
    public readonly statusCode: number
  ) {
    super(message);
    this.name = "PaymentsServiceError";
  }
}

export interface PaymentEventListener {
  onBillPaid?: (event: {
    restaurantId: string;
    tableSessionId: string;
    billId: string;
    paidMethod: PaymentMethod;
  }) => void | Promise<void>;
  onBillUpdated?: (event: {
    restaurantId: string;
    tableSessionId: string;
    billId: string;
  }) => void | Promise<void>;
}

interface ProviderLookupRow {
  attempt_id: string;
  restaurant_id: string;
  bill_id: string;
  amount_paise: number;
  status: string;
}

export class PaymentsService {
  constructor(
    private readonly pool: Pick<Pool, "connect" | "query">,
    private readonly gateway: PaymentGatewayAdapter,
    private readonly billingService: BillingService,
    private readonly events: PaymentEventListener = {}
  ) {}

  async createOnlineAttempt(params: {
    restaurantId: string;
    tableSessionId?: string;
    billId?: string;
    method: string;
    amountPaise: number;
    idempotencyKey: string;
  }): Promise<PaymentAttemptDto> {
    if (params.method !== "upi" && params.method !== "card") {
      throw new PaymentsServiceError(
        "INVALID_PAYMENT_METHOD",
        "Online payment method must be 'upi' or 'card'. Mixed or partial methods are not allowed.",
        400
      );
    }
    const onlineMethod: "upi" | "card" = params.method;

    const cleanKey = params.idempotencyKey.trim();
    if (!cleanKey || cleanKey.length > 120) {
      throw new PaymentsServiceError("IDEMPOTENCY_KEY_REQUIRED", "idempotencyKey is required.", 400);
    }

    if (params.tableSessionId) {
      await this.billingService.recalculateAndGetBill(params.restaurantId, params.tableSessionId);
    }

    return withTenantTransaction(this.pool, params.restaurantId, async (client) => {
      const billRes = params.billId
        ? await client.query<BillRow>(`SELECT * FROM bills WHERE id = $1 FOR UPDATE`, [
            params.billId,
          ])
        : await client.query<BillRow>(
            `SELECT * FROM bills WHERE table_session_id = $1 FOR UPDATE`,
            [params.tableSessionId]
          );

      const bill = billRes.rows[0];
      if (!bill) {
        throw new PaymentsServiceError("BILL_NOT_FOUND", "Bill not found for this table.", 404);
      }

      const existingRes = await client.query<PaymentAttemptRow>(
        `SELECT * FROM payment_attempts WHERE bill_id = $1 AND idempotency_key = $2 LIMIT 1`,
        [bill.id, cleanKey]
      );
      if (existingRes.rows[0]) {
        return mapPaymentAttempt(existingRes.rows[0]);
      }

      if (bill.status === "paid") {
        throw new PaymentsServiceError("BILL_ALREADY_PAID", "This bill is already paid.", 409);
      }

      if (bill.total_paise <= 0) {
        throw new PaymentsServiceError(
          "BILL_EMPTY",
          "No accepted orders to pay on this bill yet.",
          400
        );
      }

      if (params.amountPaise !== bill.total_paise) {
        throw new PaymentsServiceError(
          "PARTIAL_PAYMENT_NOT_ALLOWED",
          `Partial or mismatched payments are not allowed. Full bill amount is ${bill.total_paise} paise.`,
          400
        );
      }

      const activeAttemptRes = await client.query<{ id: string; status: string }>(
        `SELECT id, status FROM payment_attempts
         WHERE bill_id = $1 AND status IN ('pending', 'succeeded')
         LIMIT 1`,
        [bill.id]
      );
      if (activeAttemptRes.rows[0]) {
        throw new PaymentsServiceError(
          "PAYMENT_ATTEMPT_PENDING",
          "Another payment attempt is already pending or completed for this bill.",
          409
        );
      }

      const created = await this.gateway.createAttempt({
        billId: bill.id,
        amountPaise: bill.total_paise,
        method: onlineMethod,
      });

      const insertRes = await client.query<PaymentAttemptRow>(
        `INSERT INTO payment_attempts (
           restaurant_id, bill_id, method, amount_paise, status,
           provider, provider_payment_id, idempotency_key, expires_at
         )
         VALUES ($1, $2, $3, $4, 'pending', $5, $6, $7, $8)
         RETURNING *`,
        [
          params.restaurantId,
          bill.id,
          params.method,
          bill.total_paise,
          this.gateway.providerName,
          created.providerPaymentId,
          cleanKey,
          created.expiresAt,
        ]
      );

      return mapPaymentAttempt(insertRes.rows[0]!);
    });
  }

  async createCashIntent(params: {
    restaurantId: string;
    tableSessionId: string;
    idempotencyKey: string;
  }): Promise<{ bill: BillDto; attempt: PaymentAttemptDto }> {
    const cleanKey = params.idempotencyKey.trim();
    if (!cleanKey || cleanKey.length > 120) {
      throw new PaymentsServiceError(
        "IDEMPOTENCY_KEY_REQUIRED",
        "idempotencyKey is required.",
        400
      );
    }

    await this.billingService.recalculateAndGetBill(
      params.restaurantId,
      params.tableSessionId
    );

    const intentRes = await withTenantTransaction(this.pool, params.restaurantId, async (client) => {
      const billRes = await client.query<BillRow>(
        `SELECT b.*, ts.table_id, t.table_number, ol.gst_rate_bps
         FROM bills b
         JOIN table_sessions ts ON ts.restaurant_id = b.restaurant_id AND ts.id = b.table_session_id
         JOIN tables t ON t.restaurant_id = ts.restaurant_id AND t.id = ts.table_id
         JOIN outlets ol ON ol.restaurant_id = t.restaurant_id AND ol.id = t.outlet_id
         WHERE b.table_session_id = $1
         FOR UPDATE OF b`,
        [params.tableSessionId]
      );
      const bill = billRes.rows[0];
      if (!bill) {
        throw new PaymentsServiceError("BILL_NOT_FOUND", "Bill not found.", 404);
      }

      const existingKeyRes = await client.query<PaymentAttemptRow>(
        `SELECT * FROM payment_attempts WHERE bill_id = $1 AND idempotency_key = $2 LIMIT 1`,
        [bill.id, cleanKey]
      );
      if (existingKeyRes.rows[0]) {
        const attemptsMap = await this.billingService.loadAttemptsForBills(client, [bill.id]);
        return {
          bill: mapBill(bill, attemptsMap.get(bill.id) ?? [], bill.gst_rate_bps ?? 500),
          attempt: mapPaymentAttempt(existingKeyRes.rows[0]),
        };
      }

      if (bill.status === "paid") {
        throw new PaymentsServiceError("BILL_ALREADY_PAID", "Bill is already paid.", 409);
      }
      if (bill.total_paise <= 0) {
        throw new PaymentsServiceError("BILL_EMPTY", "Cannot pay an empty bill.", 400);
      }

      const activeOnlineRes = await client.query<{ id: string }>(
        `SELECT id FROM payment_attempts
         WHERE bill_id = $1 AND method <> 'cash' AND status IN ('pending', 'succeeded')
         LIMIT 1`,
        [bill.id]
      );
      if (activeOnlineRes.rows[0]) {
        throw new PaymentsServiceError(
          "PAYMENT_PENDING",
          "An online payment attempt is pending or already succeeded on this bill.",
          409
        );
      }

      const existingCashRes = await client.query<PaymentAttemptRow>(
        `SELECT * FROM payment_attempts
         WHERE bill_id = $1 AND method = 'cash' AND status = 'pending'
         ORDER BY created_at DESC LIMIT 1`,
        [bill.id]
      );

      let attemptRow = existingCashRes.rows[0];
      if (!attemptRow) {
        const insertRes = await client.query<PaymentAttemptRow>(
          `INSERT INTO payment_attempts (
             restaurant_id, bill_id, method, amount_paise, status,
             provider, provider_payment_id, idempotency_key
           )
           VALUES ($1, $2, 'cash', $3, 'pending', 'cash_register', NULL, $4)
           RETURNING *`,
          [params.restaurantId, bill.id, bill.total_paise, cleanKey]
        );
        attemptRow = insertRes.rows[0]!;
      }

      const updatedBillRes = await client.query<BillRow>(
        `UPDATE bills
         SET bill_requested_at = COALESCE(bill_requested_at, now()),
             updated_at = now()
         WHERE id = $1
         RETURNING *`,
        [bill.id]
      );
      const updatedBill = updatedBillRes.rows[0]!;
      updatedBill.table_id = bill.table_id;
      updatedBill.table_number = bill.table_number;

      const existingReq = await client.query<{ id: string }>(
        `SELECT id FROM service_requests
         WHERE table_session_id = $1
           AND request_type = 'cash_collection'
           AND status IN ('open', 'escalated')
         LIMIT 1`,
        [params.tableSessionId]
      );
      if (existingReq.rows.length === 0) {
        await client.query(
          `INSERT INTO service_requests (restaurant_id, table_session_id, request_type, escalate_at)
           VALUES ($1, $2, 'cash_collection', now() + interval '5 minutes')`,
          [params.restaurantId, params.tableSessionId]
        );
      }

      const attemptsMap = await this.billingService.loadAttemptsForBills(client, [bill.id]);
      return {
        bill: mapBill(updatedBill, attemptsMap.get(bill.id) ?? [], bill.gst_rate_bps ?? 500),
        attempt: mapPaymentAttempt(attemptRow),
      };
    });

    if (this.events.onBillUpdated) {
      await this.events.onBillUpdated({
        restaurantId: params.restaurantId,
        tableSessionId: params.tableSessionId,
        billId: intentRes.bill.id,
      });
    }
    return intentRes;
  }

  async markCashCollected(params: {
    restaurantId: string;
    staffId: string;
    billId: string;
  }): Promise<{ bill: BillDto }> {
    const collectedRes = await withTenantTransaction(this.pool, params.restaurantId, async (client) => {
      const billRes = await client.query<BillRow>(
        `SELECT b.*, ts.table_id, t.table_number, ol.gst_rate_bps
         FROM bills b
         JOIN table_sessions ts ON ts.restaurant_id = b.restaurant_id AND ts.id = b.table_session_id
         JOIN tables t ON t.restaurant_id = ts.restaurant_id AND t.id = ts.table_id
         JOIN outlets ol ON ol.restaurant_id = t.restaurant_id AND ol.id = t.outlet_id
         WHERE b.id = $1
         FOR UPDATE OF b`,
        [params.billId]
      );
      const bill = billRes.rows[0];
      if (!bill) {
        throw new PaymentsServiceError("BILL_NOT_FOUND", "Bill not found.", 404);
      }
      if (bill.status === "paid") {
        throw new PaymentsServiceError("BILL_ALREADY_PAID", "Bill is already paid.", 409);
      }
      if (bill.total_paise <= 0) {
        throw new PaymentsServiceError("BILL_EMPTY", "Cannot collect cash for an empty bill.", 400);
      }

      const activeOnlineRes = await client.query<{ id: string }>(
        `SELECT id FROM payment_attempts
         WHERE bill_id = $1 AND method <> 'cash' AND status IN ('pending', 'succeeded')
         LIMIT 1`,
        [bill.id]
      );
      if (activeOnlineRes.rows[0]) {
        throw new PaymentsServiceError(
          "PAYMENT_PENDING",
          "An online payment attempt is pending or already succeeded on this bill.",
          409
        );
      }

      // Ensure a pending cash attempt exists so cancel rules block cancellation once cash is collected
      const existingCashRes = await client.query<{ id: string }>(
        `SELECT id FROM payment_attempts
         WHERE bill_id = $1 AND method = 'cash' AND status = 'pending'
         LIMIT 1`,
        [bill.id]
      );
      if (existingCashRes.rows.length === 0) {
        await client.query(
          `INSERT INTO payment_attempts (
             restaurant_id, bill_id, method, amount_paise, status,
             provider, provider_payment_id, idempotency_key
           )
           VALUES ($1, $2, 'cash', $3, 'pending', 'cash_register', NULL, $4)`,
          [params.restaurantId, bill.id, bill.total_paise, `cash_collect_${bill.id}`]
        );
      }

      let resultBill = bill;
      if (!bill.cash_collected_at) {
        const updatedRes = await client.query<BillRow>(
          `UPDATE bills
           SET cash_collected_at = now(),
               cash_collected_by = $2,
               bill_requested_at = COALESCE(bill_requested_at, now()),
               updated_at = now()
           WHERE id = $1
           RETURNING *`,
          [bill.id, params.staffId]
        );
        resultBill = updatedRes.rows[0]!;
        resultBill.table_id = bill.table_id;
        resultBill.table_number = bill.table_number;
      }

      await client.query(
        `UPDATE service_requests
         SET status = 'resolved', resolved_at = now()
         WHERE table_session_id = $1
           AND request_type = 'cash_collection'
           AND status IN ('open', 'escalated')`,
        [bill.table_session_id]
      );

      const attemptsMap = await this.billingService.loadAttemptsForBills(client, [bill.id]);
      return {
        bill: mapBill(resultBill, attemptsMap.get(bill.id) ?? [], bill.gst_rate_bps ?? 500),
      };
    });

    if (this.events.onBillUpdated) {
      await this.events.onBillUpdated({
        restaurantId: params.restaurantId,
        tableSessionId: collectedRes.bill.tableSessionId,
        billId: collectedRes.bill.id,
      });
    }
    return collectedRes;
  }

  async verifyCashPayment(params: {
    restaurantId: string;
    adminStaffId: string;
    billId: string;
    idempotencyKey: string;
  }): Promise<{ bill: BillDto; attempt: PaymentAttemptDto }> {
    const cleanKey = params.idempotencyKey.trim();
    if (!cleanKey || cleanKey.length > 120) {
      throw new PaymentsServiceError("IDEMPOTENCY_KEY_REQUIRED", "idempotencyKey is required.", 400);
    }

    const result = await withTenantTransaction(this.pool, params.restaurantId, async (client) => {
      const billRes = await client.query<BillRow>(`SELECT * FROM bills WHERE id = $1 FOR UPDATE`, [
        params.billId,
      ]);
      const bill = billRes.rows[0];
      if (!bill) {
        throw new PaymentsServiceError("BILL_NOT_FOUND", "Bill not found.", 404);
      }

      const existingRes = await client.query<PaymentAttemptRow>(
        `SELECT * FROM payment_attempts WHERE bill_id = $1 AND idempotency_key = $2 LIMIT 1`,
        [bill.id, cleanKey]
      );
      if (existingRes.rows[0]) {
        const attemptsMap = await this.billingService.loadAttemptsForBills(client, [bill.id]);
        return {
          newlyPaid: false,
          bill: mapBill(bill, attemptsMap.get(bill.id) ?? [], 500),
          attempt: mapPaymentAttempt(existingRes.rows[0]),
        };
      }

      if (bill.status === "paid") {
        throw new PaymentsServiceError("BILL_ALREADY_PAID", "Bill is already paid.", 409);
      }

      if (bill.total_paise <= 0) {
        throw new PaymentsServiceError("BILL_EMPTY", "Cannot settle an empty bill.", 400);
      }

      const pendingOnlineRes = await client.query<{ id: string }>(
        `SELECT id FROM payment_attempts
         WHERE bill_id = $1
           AND (
             (method <> 'cash' AND status IN ('pending', 'succeeded'))
             OR (method = 'cash' AND status = 'succeeded')
           )
         LIMIT 1`,
        [bill.id]
      );
      if (pendingOnlineRes.rows[0]) {
        throw new PaymentsServiceError(
          "PAYMENT_PENDING",
          "An online payment attempt is pending or already succeeded on this bill.",
          409
        );
      }

      if (!bill.cash_collected_at) {
        throw new PaymentsServiceError(
          "CASH_NOT_COLLECTED",
          "Cash must be marked collected before admin verification.",
          409
        );
      }

      const existingPendingCashRes = await client.query<PaymentAttemptRow>(
        `SELECT * FROM payment_attempts
         WHERE bill_id = $1 AND method = 'cash' AND status = 'pending'
         ORDER BY created_at DESC LIMIT 1
         FOR UPDATE`,
        [bill.id]
      );

      let attemptRow: PaymentAttemptRow;
      if (existingPendingCashRes.rows[0]) {
        const updateAttemptRes = await client.query<PaymentAttemptRow>(
          `UPDATE payment_attempts
           SET status = 'succeeded',
               idempotency_key = $2,
               updated_at = now()
           WHERE id = $1
           RETURNING *`,
          [existingPendingCashRes.rows[0].id, cleanKey]
        );
        attemptRow = updateAttemptRes.rows[0]!;
      } else {
        const insertRes = await client.query<PaymentAttemptRow>(
          `INSERT INTO payment_attempts (
             restaurant_id, bill_id, method, amount_paise, status,
             provider, provider_payment_id, idempotency_key
           )
           VALUES ($1, $2, 'cash', $3, 'succeeded', 'cash_register', NULL, $4)
           RETURNING *`,
          [params.restaurantId, bill.id, bill.total_paise, cleanKey]
        );
        attemptRow = insertRes.rows[0]!;
      }

      const paidBill = await this.finalizePaidBill(client, bill, "cash", params.adminStaffId);
      const attemptsMap = await this.billingService.loadAttemptsForBills(client, [bill.id]);
      return {
        newlyPaid: true,
        bill: mapBill(paidBill, attemptsMap.get(bill.id) ?? [], 500),
        attempt: mapPaymentAttempt(attemptRow),
      };
    });

    if (result.newlyPaid && this.events.onBillPaid) {
      await this.events.onBillPaid({
        restaurantId: params.restaurantId,
        tableSessionId: result.bill.tableSessionId,
        billId: result.bill.id,
        paidMethod: "cash",
      });
    }

    return { bill: result.bill, attempt: result.attempt };
  }

  async handleWebhook(params: {
    rawBody: Buffer | string;
    signature: string | undefined;
    payload: {
      eventId?: string;
      providerPaymentId?: string;
      billId?: string;
      amountPaise?: number;
      status?: "succeeded" | "failed" | "expired";
      failureReason?: string;
    };
  }): Promise<{ deduplicated: boolean; status: string }> {
    if (!this.gateway.verifyWebhookSignature(params.rawBody, params.signature)) {
      logSecurityEvent({
        event: "webhook_signature_invalid",
        actorType: "webhook",
        route: "POST /api/payments/webhook",
        outcome: "invalid_signature",
      });
      throw new PaymentsServiceError(
        "INVALID_WEBHOOK_SIGNATURE",
        "Invalid payment webhook signature.",
        401
      );
    }

    const parsedWebhook = paymentWebhookBodySchema.safeParse(params.payload ?? {});
    if (!parsedWebhook.success) {
      const fields = Array.from(
        new Set(parsedWebhook.error.issues.map((i) => i.path.join(".") || "(root)"))
      );
      throw new PaymentsServiceError(
        "VALIDATION_ERROR",
        fields.length > 0
          ? `Invalid body fields: ${fields.join(", ")}`
          : "Invalid webhook payload.",
        400
      );
    }

    const { eventId, providerPaymentId, billId, amountPaise, status, failureReason } =
      parsedWebhook.data;
    if (!eventId || !providerPaymentId || !billId || typeof amountPaise !== "number" || !status) {
      throw new PaymentsServiceError("INVALID_WEBHOOK_PAYLOAD", "Malformed webhook payload.", 400);
    }

    const lookupRes = await this.pool.query<ProviderLookupRow>(
      "SELECT * FROM app.lookup_payment_attempt_by_provider_id($1)",
      [providerPaymentId]
    );
    const lookup = lookupRes.rows[0];
    if (!lookup) {
      throw new PaymentsServiceError("ATTEMPT_NOT_FOUND", "Payment attempt not found.", 404);
    }

    if (lookup.bill_id !== billId || lookup.amount_paise !== amountPaise) {
      throw new PaymentsServiceError(
        "PAYMENT_MISMATCH",
        "Webhook bill ID or amount does not match the payment attempt.",
        400
      );
    }

    const outcome = await withTenantTransaction(
      this.pool,
      lookup.restaurant_id,
      async (client) => {
        const inboxRes = await client.query<{ id: string }>(
          `INSERT INTO payment_webhook_events (restaurant_id, provider, provider_event_id, payload)
           VALUES ($1, $2, $3, $4::jsonb)
           ON CONFLICT (restaurant_id, provider, provider_event_id) DO NOTHING
           RETURNING id`,
          [
            lookup.restaurant_id,
            this.gateway.providerName,
            eventId,
            JSON.stringify(params.payload),
          ]
        );
        if (!inboxRes.rows[0]) {
          return { deduplicated: true, newlyPaid: false, status: lookup.status, tableSessionId: "" };
        }

        const attemptRes = await client.query<PaymentAttemptRow>(
          `SELECT * FROM payment_attempts WHERE id = $1 FOR UPDATE`,
          [lookup.attempt_id]
        );
        const attempt = attemptRes.rows[0]!;
        const billRes = await client.query<BillRow>(`SELECT * FROM bills WHERE id = $1 FOR UPDATE`, [
          attempt.bill_id,
        ]);
        const bill = billRes.rows[0]!;

        if (attempt.status === "succeeded" || bill.status === "paid") {
          return {
            deduplicated: false,
            newlyPaid: false,
            status: attempt.status,
            tableSessionId: bill.table_session_id,
          };
        }

        if (status === "succeeded") {
          if (amountPaise !== bill.total_paise) {
            throw new PaymentsServiceError(
              "PAYMENT_MISMATCH",
              "Webhook amount does not match current bill total.",
              400
            );
          }
          await client.query(
            `UPDATE payment_attempts SET status = 'succeeded', updated_at = now() WHERE id = $1`,
            [attempt.id]
          );
          await this.finalizePaidBill(client, bill, attempt.method, null);
          return {
            deduplicated: false,
            newlyPaid: true,
            status: "succeeded",
            tableSessionId: bill.table_session_id,
            paidMethod: attempt.method,
          };
        }

        await client.query(
          `UPDATE payment_attempts
           SET status = $2, failure_reason = $3, updated_at = now()
           WHERE id = $1`,
          [attempt.id, status, failureReason ?? null]
        );
        return {
          deduplicated: false,
          newlyPaid: false,
          status,
          tableSessionId: bill.table_session_id,
        };
      }
    );

    if (outcome.newlyPaid && outcome.paidMethod && this.events.onBillPaid) {
      await this.events.onBillPaid({
        restaurantId: lookup.restaurant_id,
        tableSessionId: outcome.tableSessionId,
        billId,
        paidMethod: outcome.paidMethod,
      });
    }

    return { deduplicated: outcome.deduplicated, status: outcome.status };
  }

  async reconcileAttempt(params: {
    restaurantId: string;
    attemptId: string;
    tableSessionId?: string;
    simulatedOutcome?: "succeeded" | "failed" | "expired";
    allowSimulation?: boolean;
  }): Promise<PaymentAttemptDto> {
    if (params.simulatedOutcome !== undefined && !params.allowSimulation) {
      throw new PaymentsServiceError(
        "SIMULATOR_DISABLED",
        "Payment simulation is not permitted.",
        403
      );
    }
    const result = await withTenantTransaction(this.pool, params.restaurantId, async (client) => {
      const attemptRes = params.tableSessionId
        ? await client.query<PaymentAttemptRow>(
            `SELECT pa.*
             FROM payment_attempts pa
             JOIN bills b
               ON b.restaurant_id = pa.restaurant_id
              AND b.id = pa.bill_id
             WHERE pa.id = $1
               AND b.table_session_id = $2
             FOR UPDATE OF pa`,
            [params.attemptId, params.tableSessionId]
          )
        : await client.query<PaymentAttemptRow>(
            `SELECT * FROM payment_attempts WHERE id = $1 FOR UPDATE`,
            [params.attemptId]
          );
      const attempt = attemptRes.rows[0];
      if (!attempt) {
        throw new PaymentsServiceError("ATTEMPT_NOT_FOUND", "Payment attempt not found.", 404);
      }

      if (attempt.status !== "pending" || attempt.method === "cash" || !attempt.provider_payment_id) {
        return { newlyPaid: false, attempt: mapPaymentAttempt(attempt), tableSessionId: "" };
      }

      const billRes = await client.query<BillRow>(`SELECT * FROM bills WHERE id = $1 FOR UPDATE`, [
        attempt.bill_id,
      ]);
      const bill = billRes.rows[0]!;

      const check = await this.gateway.checkAttemptStatus({
        providerPaymentId: attempt.provider_payment_id,
        amountPaise: attempt.amount_paise,
        simulatedOutcome: params.simulatedOutcome,
      });

      if (check.amountPaise !== bill.total_paise || attempt.amount_paise !== bill.total_paise) {
        throw new PaymentsServiceError(
          "PAYMENT_MISMATCH",
          "Gateway amount does not match bill total.",
          400
        );
      }

      if (check.status === "succeeded") {
        const upd = await client.query<PaymentAttemptRow>(
          `UPDATE payment_attempts SET status = 'succeeded', updated_at = now() WHERE id = $1 RETURNING *`,
          [attempt.id]
        );
        await this.finalizePaidBill(client, bill, attempt.method, null);
        return {
          newlyPaid: true,
          attempt: mapPaymentAttempt(upd.rows[0]!),
          tableSessionId: bill.table_session_id,
        };
      }

      if (check.status === "failed" || check.status === "expired") {
        const upd = await client.query<PaymentAttemptRow>(
          `UPDATE payment_attempts
           SET status = $2, failure_reason = $3, updated_at = now()
           WHERE id = $1
           RETURNING *`,
          [attempt.id, check.status, check.failureReason ?? null]
        );
        return {
          newlyPaid: false,
          attempt: mapPaymentAttempt(upd.rows[0]!),
          tableSessionId: bill.table_session_id,
        };
      }

      return { newlyPaid: false, attempt: mapPaymentAttempt(attempt), tableSessionId: "" };
    });

    if (result.newlyPaid && this.events.onBillPaid) {
      await this.events.onBillPaid({
        restaurantId: params.restaurantId,
        tableSessionId: result.tableSessionId,
        billId: result.attempt.billId,
        paidMethod: result.attempt.method,
      });
    }

    return result.attempt;
  }

  private async finalizePaidBill(
    client: QueryableClient,
    bill: BillRow,
    paidMethod: PaymentMethod,
    actorStaffId: string | null
  ): Promise<BillRow> {
    const updatedBillRes = await client.query<BillRow>(
      `UPDATE bills
       SET status = 'paid',
           paid_method = $2,
           paid_at = now(),
           updated_at = now()
       WHERE id = $1
       RETURNING *`,
      [bill.id, paidMethod]
    );

    const sessionRes = await client.query<{ table_id: string }>(
      `UPDATE table_sessions
       SET status = 'closed',
           closed_at = now(),
           controller_revoked_at = COALESCE(controller_revoked_at, now())
       WHERE id = $1
       RETURNING table_id`,
      [bill.table_session_id]
    );

    if (sessionRes.rows[0]) {
      await client.query(
        `UPDATE tables
         SET status = 'Needs cleaning',
             updated_at = now()
         WHERE id = $1`,
        [sessionRes.rows[0].table_id]
      );
    }

    await client.query(
      `INSERT INTO audit_events (restaurant_id, actor_type, actor_id, action, target_type, target_id, reason)
       VALUES ($1, $2, $3, 'bill.paid', 'bill', $4, $5)`,
      [
        bill.restaurant_id,
        actorStaffId ? "staff" : "system",
        actorStaffId,
        bill.id,
        `Paid via ${paidMethod}`,
      ]
    );

    return updatedBillRes.rows[0]!;
  }
}
