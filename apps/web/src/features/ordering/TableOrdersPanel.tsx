"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  API_PATHS,
  type BillDto,
  type OrderDto,
  type PaymentMode,
  type PrototypeStatusResponse,
  type ServiceRequestDto,
  type ServiceRequestType,
} from "@restaurant/shared";
import { ConnectionStatusBanner } from "@/components/ConnectionStatusBanner";
import { getWebEnvConfig } from "@/lib/env";
import { useRealtime } from "@/lib/realtime/useRealtime";

const REQUEST_LABELS: Array<{ type: ServiceRequestType; label: string }> = [
  { type: "call_waiter", label: "Call Waiter" },
  { type: "water", label: "Water" },
  { type: "tissues", label: "Tissues" },
  { type: "cutlery", label: "Cutlery" },
  { type: "cleaning", label: "Cleaning" },
];

function formatPrepTimer(expectedReadyAt: string, nowMs: number): string {
  const diffSec = Math.round((new Date(expectedReadyAt).getTime() - nowMs) / 1000);
  if (diffSec <= 0) {
    return "Ready soon";
  }
  const mins = Math.floor(diffSec / 60);
  const secs = diffSec % 60;
  return `Est. ${mins}m ${String(secs).padStart(2, "0")}s`;
}

export function TableOrdersPanel() {
  const [orders, setOrders] = useState<OrderDto[]>([]);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [bill, setBill] = useState<BillDto | null>(null);
  const [splitCount, setSplitCount] = useState(2);
  const [requests, setRequests] = useState<ServiceRequestDto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [serverPaymentMode, setServerPaymentMode] = useState<PaymentMode | null>(null);
  const [serverEnv, setServerEnv] = useState<string | null>(null);
  const webPaymentMode = getWebEnvConfig().paymentMode;
  const isSimulatorActive =
    webPaymentMode === "test_only" &&
    serverPaymentMode === "test_only" &&
    serverEnv !== "production";

  const loadData = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [ordRes, reqRes, billRes, statusRes] = await Promise.all([
        fetch(API_PATHS.ORDERS_GUEST, { credentials: "include", cache: "no-store" }),
        fetch(API_PATHS.SERVICE_REQUESTS_GUEST, { credentials: "include", cache: "no-store" }),
        fetch(API_PATHS.BILLING_GUEST, { credentials: "include", cache: "no-store" }),
        fetch(API_PATHS.PROTOTYPE_STATUS, { cache: "no-store" }),
      ]);
      if (statusRes.ok) {
        const sData = (await statusRes.json()) as PrototypeStatusResponse;
        setServerPaymentMode(sData.paymentMode);
        setServerEnv(sData.environment);
      }
      const ordData = await ordRes.json();
      if (!ordRes.ok) {
        throw new Error(ordData?.error?.message ?? "Controller session required.");
      }
      setOrders(ordData.orders as OrderDto[]);

      if (reqRes.ok) {
        const reqData = await reqRes.json();
        setRequests(reqData.requests as ServiceRequestDto[]);
      }
      if (billRes.ok) {
        const billData = await billRes.json();
        setBill((billData.bill ?? null) as BillDto | null);
      }
      setError(null);
    } catch (err) {
      if (!silent) setError(err instanceof Error ? err.message : "Failed to load orders");
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  const realtimeState = useRealtime({
    actorType: "guest",
    onFetchSnapshot: () => loadData(orders.length > 0),
    onEvent: (event) => {
      if (event.type === "bill.paid") {
        const paidMethod = (event.payload.paidMethod as BillDto["paidMethod"]) ?? "cash";
        setBill((prev) =>
          prev
            ? { ...prev, status: "paid", paidMethod, hasPendingOnlineAttempt: false }
            : prev
        );
        setNotice("Payment received! Thank you for dining with us.");
        return;
      }
      void loadData(true);
    },
  });

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  async function handleServiceRequest(requestType: ServiceRequestType) {
    setError(null);
    setNotice(null);
    const res = await fetch(API_PATHS.SERVICE_REQUESTS_GUEST, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "fetch",
      },
      credentials: "include",
      body: JSON.stringify({ requestType }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data?.error?.message ?? "Failed to send request");
      return;
    }
    setNotice("Request sent to your waiter.");
    await loadData(true);
  }

  async function handleStartOnlinePayment(method: "upi" | "card") {
    if (!bill) return;
    setError(null);
    setNotice(null);
    const idempotencyKey =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `pay-${bill.id}-${Date.now()}`;
    const res = await fetch(API_PATHS.PAYMENTS_ONLINE, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "fetch",
      },
      credentials: "include",
      body: JSON.stringify({
        method,
        amountPaise: bill.totalPaise,
        idempotencyKey,
      }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data?.error?.message ?? "Could not start online payment");
      return;
    }
    setNotice(`Test-only ${method.toUpperCase()} payment initiated (pending confirmation).`);
    await loadData(true);
  }

  async function handleRequestBill() {
    setError(null);
    setNotice(null);
    const res = await fetch(API_PATHS.BILLING_REQUEST, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "fetch",
      },
      credentials: "include",
      body: JSON.stringify({}),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data?.error?.message ?? "Could not request bill");
      return;
    }
    setNotice("Bill requested. Your waiter has been notified.");
    await loadData(true);
  }

  async function handleChooseCash() {
    if (!bill) return;
    setError(null);
    setNotice(null);
    const idempotencyKey =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `cash-${bill.id}-${Date.now()}`;
    const res = await fetch(API_PATHS.PAYMENTS_CASH_INTENT, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "fetch",
      },
      credentials: "include",
      body: JSON.stringify({ idempotencyKey }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data?.error?.message ?? "Could not select cash payment");
      return;
    }
    setNotice("Your waiter will come to collect cash.");
    await loadData(true);
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
      <ConnectionStatusBanner state={realtimeState} />
      {orders.some((o) => o.status === "Allergy check pending") && (
        <div className="alert alert-amber" role="status" data-testid="diner-table-allergy-banner">
          <strong>Allergy check pending for your table:</strong> Your waiter is confirming with the kitchen before preparation starts.
        </div>
      )}
      {error && <div className="alert alert-error">{error}</div>}
      {notice && <div className="alert alert-success">{notice}</div>}

      <section className="card-compact" style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
        <h2 style={{ fontSize: "16px", fontWeight: 700 }}>Quick Table Service</h2>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "8px" }}>
          {REQUEST_LABELS.map((r) => (
            <button
              key={r.type}
              type="button"
              className="btn btn-sm"
              onClick={() => void handleServiceRequest(r.type)}
            >
              {r.label}
            </button>
          ))}
        </div>
        {requests.length > 0 && (
          <div className="meta" style={{ fontSize: "12px" }}>
            Recent requests:{" "}
            {requests
              .slice(0, 3)
              .map((r) => `${r.requestType} (${r.status})`)
              .join(" · ")}
          </div>
        )}
      </section>

      {bill && (
        <section className="card-compact" style={{ display: "flex", flexDirection: "column", gap: "14px" }} data-testid="diner-bill-section">
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
            <h2 style={{ fontSize: "16px", fontWeight: 700 }}>
              {bill.billRequestedAt || bill.status === "paid" ? "Table Bill" : "Running Total"}
            </h2>
            <span
              className={`pill ${bill.status === "paid" ? "pill-green" : "pill-amber"}`}
              data-testid="diner-bill-status"
            >
              {bill.status === "paid"
                ? `PAID (${bill.paidMethod?.toUpperCase()})`
                : bill.cashCollectedAt
                  ? "CASH COLLECTED - AWAITING ADMIN VERIFICATION"
                  : bill.hasPendingCashAttempt
                    ? "CASH PENDING"
                    : bill.hasPendingOnlineAttempt
                      ? "PAYMENT PENDING"
                      : bill.billRequestedAt
                        ? "BILL REQUESTED"
                        : "OPEN"}
            </span>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: "6px", fontSize: "14px", background: "var(--bg)", padding: "12px", borderRadius: "10px", border: "1px solid var(--border)" }}>
            <div style={{ display: "flex", justifyContent: "space-between", color: "var(--muted)" }}>
              <span>Subtotal</span>
              <span className="mono" data-testid="bill-subtotal">₹{(bill.subtotalPaise / 100).toFixed(2)}</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", color: "var(--muted)" }}>
              <span>GST ({(bill.gstRateBps / 100).toFixed(1)}% · {bill.gstNotice})</span>
              <span className="mono" data-testid="bill-tax">₹{(bill.taxPaise / 100).toFixed(2)}</span>
            </div>
            <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700, fontSize: "16px", borderTop: "1px solid var(--border)", paddingTop: "8px", marginTop: "2px" }}>
              <span>Total</span>
              <span className="mono" data-testid="bill-total">₹{(bill.totalPaise / 100).toFixed(2)}</span>
            </div>
          </div>

          {!bill.billRequestedAt && bill.status === "open" && (
            <button
              type="button"
              className="btn btn-primary btn-sm"
              data-testid="request-bill-btn"
              disabled={bill.totalPaise <= 0}
              onClick={() => void handleRequestBill()}
            >
              Request Bill
            </button>
          )}

          {bill.billRequestedAt && (
            <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap", fontSize: "13px" }}>
              <label htmlFor="split-count" className="meta">Equal split:</label>
              <input
                id="split-count"
                className="input mono"
                type="number"
                min={1}
                max={20}
                value={splitCount}
                onChange={(e) => setSplitCount(Math.max(1, Math.min(20, Number(e.target.value) || 1)))}
                style={{ width: "68px", padding: "5px 8px", fontSize: "13px" }}
              />
              <span className="mono" style={{ fontWeight: 600 }}>
                ≈ ₹{(Math.ceil(bill.totalPaise / splitCount) / 100).toFixed(2)} / person
              </span>
            </div>
          )}

          {bill.status === "open" &&
            bill.billRequestedAt &&
            bill.totalPaise > 0 &&
            !bill.hasPendingOnlineAttempt &&
            !bill.hasPendingCashAttempt &&
            !bill.cashCollectedAt && (
              <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: "8px" }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  data-testid="pay-cash-btn"
                  onClick={() => void handleChooseCash()}
                >
                  Pay Cash
                </button>
                {isSimulatorActive && (
                  <>
                    <button
                      type="button"
                      className="btn btn-sm"
                      data-testid="pay-upi-btn"
                      onClick={() => void handleStartOnlinePayment("upi")}
                    >
                      Pay via UPI (Test)
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      data-testid="pay-card-btn"
                      onClick={() => void handleStartOnlinePayment("card")}
                    >
                      Pay via Card (Test)
                    </button>
                  </>
                )}
              </div>
            )}

          {bill.status === "open" && bill.hasPendingCashAttempt && !bill.cashCollectedAt && (
            <div className="alert alert-amber" style={{ fontSize: "12px" }} data-testid="cash-pending-notice">
              Your waiter will come to collect cash.
            </div>
          )}

          {bill.status === "open" && bill.cashCollectedAt && (
            <div className="alert alert-amber" style={{ fontSize: "12px" }} data-testid="cash-collected-status">
              Cash collected - awaiting admin verification.
            </div>
          )}

          {bill.hasPendingOnlineAttempt && (
            <div className="alert alert-amber" style={{ fontSize: "12px" }} data-testid="online-pending-notice">
              Online payment pending confirmation. Bill edits and new attempts are paused.
            </div>
          )}
        </section>
      )}

      <section className="card-compact" style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
        <h2 style={{ fontSize: "16px", fontWeight: 700 }}>Your Table Orders ({orders.length})</h2>
        {loading ? (
          <p className="meta">Loading orders...</p>
        ) : orders.length === 0 ? (
          <p className="meta">No orders submitted yet.</p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
            {orders.map((order) => (
              <div
                key={order.id}
                style={{
                  background: "var(--bg)",
                  border: "1px solid var(--border)",
                  borderRadius: "10px",
                  padding: "12px",
                  display: "flex",
                  flexDirection: "column",
                  gap: "8px",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
                  <strong className="mono" style={{ fontSize: "14px" }}>Order #{order.id.slice(0, 8)}</strong>
                  <div style={{ display: "flex", gap: "6px", alignItems: "center", flexWrap: "wrap" }}>
                    {order.status === "Preparing" && order.expectedReadyAt && (
                      <span
                        className="pill pill-amber mono"
                        data-testid={`diner-prep-timer-${order.id}`}
                      >
                        {formatPrepTimer(order.expectedReadyAt, nowMs)}
                      </span>
                    )}
                    <span
                      className={`pill ${
                        order.status === "Cancelled" || order.status === "Allergy check pending"
                          ? "pill-danger"
                          : "pill-green"
                      }`}
                    >
                      {order.status}
                    </span>
                  </div>
                </div>
                <ul className="list" style={{ fontSize: "13px" }}>
                  {order.items.map((item) => (
                    <li key={item.id}>
                      <strong>{item.quantity}x</strong> {item.itemNameSnapshot}
                      {item.notes ? ` (${item.notes})` : ""}
                    </li>
                  ))}
                </ul>
                <div className="mono meta" style={{ fontSize: "13px", fontWeight: 600 }}>
                  Total: ₹{(order.totalPaise / 100).toFixed(2)}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
