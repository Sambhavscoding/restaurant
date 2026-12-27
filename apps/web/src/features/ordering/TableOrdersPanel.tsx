"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { Bell, BellRing, Check, Droplets, Sparkles, Utensils } from "lucide-react";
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
import {
  IconMorph,
  PulseButton,
  triggerHaptic,
} from "@/components/motion/primitives";
import { getWebEnvConfig } from "@/lib/env";
import { useRealtime } from "@/lib/realtime/useRealtime";
import { applyBillPaidEvent, reconcileLoadedBill } from "./bill-paid-state";
import { apiFetch, isTimeoutError } from "@/lib/api-fetch";

const REQUEST_LABELS: Array<{ type: ServiceRequestType; label: string }> = [
  { type: "call_waiter", label: "Call Waiter" },
  { type: "water", label: "Water" },
  { type: "tissues", label: "Tissues" },
  { type: "cutlery", label: "Cutlery" },
  { type: "cleaning", label: "Cleaning" },
];

function ServiceIcon({ type, confirmed }: { type: ServiceRequestType; confirmed: boolean }) {
  if (confirmed) {
    return type === "call_waiter" ? <BellRing size={15} /> : <Check size={15} />;
  }
  switch (type) {
    case "call_waiter":
      return <Bell size={15} />;
    case "water":
      return <Droplets size={15} />;
    case "cutlery":
      return <Utensils size={15} />;
    default:
      return <Sparkles size={15} />;
  }
}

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
  const [sessionEnded, setSessionEnded] = useState(false);
  const [sendingRequest, setSendingRequest] = useState<ServiceRequestType | null>(null);
  const [confirmedRequest, setConfirmedRequest] = useState<ServiceRequestType | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [serverPaymentMode, setServerPaymentMode] = useState<PaymentMode | null>(null);
  const [serverEnv, setServerEnv] = useState<string | null>(null);
  const sessionEndedRef = useRef(false);
  const billPaidRef = useRef(false);
  const billRef = useRef<BillDto | null>(null);
  const loadAbortRef = useRef<AbortController | null>(null);
  const webPaymentMode = getWebEnvConfig().paymentMode;
  const isSimulatorActive =
    webPaymentMode === "test_only" &&
    serverPaymentMode === "test_only" &&
    serverEnv !== "production";

  const endSession = useCallback((message?: string) => {
    if (sessionEndedRef.current) return;
    sessionEndedRef.current = true;
    loadAbortRef.current?.abort();
    loadAbortRef.current = null;
    setSessionEnded(true);
    setLoading(false);
    setError(message ?? "Session ended. Please scan the table QR or ask your waiter for help.");
  }, []);

  const loadData = useCallback(async (silent = false) => {
    if (sessionEndedRef.current) return;
    loadAbortRef.current?.abort();
    const controller = new AbortController();
    loadAbortRef.current = controller;
    if (!silent) setLoading(true);
    try {
      const [ordRes, reqRes, billRes, statusRes] = await Promise.all([
        apiFetch(API_PATHS.ORDERS_GUEST, {
          credentials: "include",
          cache: "no-store",
          signal: controller.signal,
        }),
        apiFetch(API_PATHS.SERVICE_REQUESTS_GUEST, {
          credentials: "include",
          cache: "no-store",
          signal: controller.signal,
        }),
        apiFetch(API_PATHS.BILLING_GUEST, {
          credentials: "include",
          cache: "no-store",
          signal: controller.signal,
        }),
        apiFetch(API_PATHS.PROTOTYPE_STATUS, {
          cache: "no-store",
          signal: controller.signal,
        }),
      ]);
      if (sessionEndedRef.current) return;
      if (ordRes.status === 401) {
        if (billPaidRef.current) return;
        const ordErr = await ordRes.json().catch(() => ({}));
        endSession(ordErr?.error?.message);
        return;
      }
      const ordData = await ordRes.json();
      if (sessionEndedRef.current) return;
      if (!ordRes.ok) {
        throw new Error(ordData?.error?.message ?? "Controller session required.");
      }
      setOrders(ordData.orders as OrderDto[]);
      if (reqRes.status === 401 || billRes.status === 401) {
        if (billPaidRef.current) return;
        const failedRes = reqRes.status === 401 ? reqRes : billRes;
        const failedErr = await failedRes.json().catch(() => ({}));
        endSession(failedErr?.error?.message);
        return;
      }
      if (statusRes.ok) {
        const sData = (await statusRes.json()) as PrototypeStatusResponse;
        if (sessionEndedRef.current) return;
        setServerPaymentMode(sData.paymentMode);
        setServerEnv(sData.environment);
      }

      if (reqRes.ok) {
        const reqData = await reqRes.json();
        if (sessionEndedRef.current) return;
        setRequests(reqData.requests as ServiceRequestDto[]);
      }
      if (billRes.ok) {
        const billData = await billRes.json();
        if (sessionEndedRef.current) return;
        const loadedBill = (billData.bill ?? null) as BillDto | null;
        if (loadedBill?.status === "paid") {
          billPaidRef.current = true;
        }
        setBill((prev) => {
          const next = reconcileLoadedBill(prev, loadedBill, billPaidRef.current);
          billRef.current = next;
          return next;
        });
      }
      setError(null);
    } catch (err) {
      if (sessionEndedRef.current || controller.signal.aborted) return;
      if (!silent) setError(err instanceof Error ? err.message : "Failed to load orders");
    } finally {
      if (!sessionEndedRef.current && loadAbortRef.current === controller) {
        setLoading(false);
      }
    }
  }, [endSession]);

  const realtimeState = useRealtime({
    actorType: "guest",
    enabled: !sessionEnded,
    onFetchSnapshot: () => loadData(orders.length > 0),
    onEvent: (event) => {
      if (sessionEndedRef.current) return;
      if (event.type === "bill.paid") {
        billPaidRef.current = true;
        loadAbortRef.current?.abort();
        loadAbortRef.current = null;
        setLoading(false);
        const paidMethod = (event.payload.paidMethod as BillDto["paidMethod"]) ?? "cash";
        const hadLoadedBill = billRef.current !== null;
        setBill((prev) => {
          const next = applyBillPaidEvent(prev, paidMethod);
          billRef.current = next;
          return next;
        });
        setNotice("Payment received! Thank you for dining with us.");
        if (!hadLoadedBill) {
          void loadData(true);
        }
        return;
      }
      void loadData(true);
    },
  });

  useEffect(() => {
    void loadData(false);
  }, [loadData]);

  useEffect(() => {
    if (realtimeState.status === "revoked" && !billPaidRef.current) {
      endSession(realtimeState.revokedMessage ?? undefined);
    }
  }, [realtimeState.status, realtimeState.revokedMessage, endSession]);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  async function handleServiceRequest(requestType: ServiceRequestType) {
    if (sendingRequest || sessionEndedRef.current) return;
    setSendingRequest(requestType);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch(API_PATHS.SERVICE_REQUESTS_GUEST, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
        },
        credentials: "include",
        body: JSON.stringify({ requestType }),
      });
      if (res.status === 401) {
        const data = await res.json().catch(() => ({}));
        endSession(data?.error?.message);
        return;
      }
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error?.message ?? "Failed to send request");
        return;
      }
      setConfirmedRequest(requestType);
      triggerHaptic(18);
      setTimeout(() => {
        setConfirmedRequest((prev) => (prev === requestType ? null : prev));
      }, 1800);
      await loadData(true);
    } finally {
      setSendingRequest(null);
    }
  }

  const paymentIdempotencyKeysRef = useRef<Map<string, string>>(new Map());

  function getOrCreatePaymentKey(key: string, prefix: string): string {
    const existing = paymentIdempotencyKeysRef.current.get(key);
    if (existing) return existing;
    const generated =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    paymentIdempotencyKeysRef.current.set(key, generated);
    return generated;
  }

  async function handleStartOnlinePayment(method: "upi" | "card") {
    if (!bill || busyAction) return;
    setBusyAction(`pay-${method}`);
    setError(null);
    setNotice(null);
    const keySlot = `online:${bill.id}:${method}:${bill.totalPaise}`;
    try {
      const idempotencyKey = getOrCreatePaymentKey(keySlot, `pay-${bill.id}`);
      const res = await apiFetch(API_PATHS.PAYMENTS_ONLINE, {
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
        if (res.status >= 400 && res.status < 500) {
          paymentIdempotencyKeysRef.current.delete(keySlot);
        }
        setError(data?.error?.message ?? "Could not start online payment");
        return;
      }
      paymentIdempotencyKeysRef.current.delete(keySlot);
      setNotice(`Test-only ${method.toUpperCase()} payment initiated (pending confirmation).`);
      await loadData(true);
    } catch (err) {
      if (isTimeoutError(err)) {
        // Never claim failure after a timeout until we check bill status on the server.
        await loadData(true).catch(() => {});
        setNotice(
          "Payment request timed out. Checking your bill status — you can safely retry without being double-charged."
        );
        return;
      }
      setError(err instanceof Error ? err.message : "Could not start online payment");
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRequestBill() {
    if (busyAction) return;
    setBusyAction("request-bill");
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch(API_PATHS.BILLING_REQUEST, {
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
      triggerHaptic(18);
      setNotice("Bill requested. Your waiter has been notified.");
      await loadData(true);
    } finally {
      setBusyAction(null);
    }
  }

  async function handleChooseCash() {
    if (!bill || busyAction) return;
    setBusyAction("pay-cash");
    setError(null);
    setNotice(null);
    const keySlot = `cash:${bill.id}:${bill.totalPaise}`;
    try {
      const idempotencyKey = getOrCreatePaymentKey(keySlot, `cash-${bill.id}`);
      const res = await apiFetch(API_PATHS.PAYMENTS_CASH_INTENT, {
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
        if (res.status >= 400 && res.status < 500) {
          paymentIdempotencyKeysRef.current.delete(keySlot);
        }
        setError(data?.error?.message ?? "Could not select cash payment");
        return;
      }
      paymentIdempotencyKeysRef.current.delete(keySlot);
      triggerHaptic(16);
      setNotice("Your waiter will come to collect cash.");
      await loadData(true);
    } catch (err) {
      if (isTimeoutError(err)) {
        await loadData(true).catch(() => {});
        setNotice(
          "Cash request timed out. Checking your bill status — you can safely retry without duplicating the request."
        );
        return;
      }
      setError(err instanceof Error ? err.message : "Could not select cash payment");
    } finally {
      setBusyAction(null);
    }
  }

  if (sessionEnded) {
    return (
      <div className="card-compact" role="alert" data-testid="guest-session-ended">
        <div className="alert alert-error">
          {error ?? "Session ended. Please scan the table QR or ask your waiter for help."}
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
      <ConnectionStatusBanner state={realtimeState} />
      {orders.some((o) => o.status === "Allergy check pending") && (
        <div className="alert alert-amber" role="status" data-testid="diner-table-allergy-banner">
          <strong>Allergy check pending for your table:</strong> Your waiter is confirming with the kitchen before preparation starts.
        </div>
      )}
      {error && (
        <div
          className="alert alert-error"
          style={{ justifyContent: "space-between", flexWrap: "wrap", alignItems: "center" }}
        >
          <span>{error}</span>
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => void loadData(true)}
          >
            Retry
          </button>
        </div>
      )}
      {notice && <div className="alert alert-success">{notice}</div>}

      <section className="card-compact" style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
        <h2 style={{ fontSize: "16px", fontWeight: 700 }}>Quick Table Service</h2>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "8px" }}>
          {REQUEST_LABELS.map((r) => {
            const isSending = sendingRequest === r.type;
            const isConfirmed = confirmedRequest === r.type;
            return (
              <PulseButton
                key={r.type}
                confirmed={isConfirmed}
                className={`btn btn-sm${isConfirmed ? " btn-primary" : ""}`}
                disabled={Boolean(sendingRequest)}
                onClick={() => void handleServiceRequest(r.type)}
                style={{ minHeight: "48px" }}
              >
                {isSending ? (
                  <><span className="spinner" /> Sending...</>
                ) : (
                  <>
                    <IconMorph iconKey={isConfirmed ? `${r.type}-ok` : r.type}>
                      <ServiceIcon type={r.type} confirmed={isConfirmed} />
                    </IconMorph>
                    <span>{isConfirmed ? "Sent" : r.label}</span>
                  </>
                )}
              </PulseButton>
            );
          })}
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
            <PulseButton
              className="btn btn-primary btn-lg btn-full"
              data-testid="request-bill-btn"
              disabled={bill.totalPaise <= 0 || Boolean(busyAction)}
              onClick={() => void handleRequestBill()}
            >
              {busyAction === "request-bill" ? (
                <><span className="spinner" /> Sending...</>
              ) : (
                "Request Bill"
              )}
            </PulseButton>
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
              <div style={{ display: "grid", gridTemplateColumns: "1fr", gap: "8px" }}>
                <PulseButton
                  className="btn btn-primary btn-lg btn-full"
                  data-testid="pay-cash-btn"
                  disabled={Boolean(busyAction)}
                  onClick={() => void handleChooseCash()}
                >
                  {busyAction === "pay-cash" ? (
                    <><span className="spinner" /> Sending...</>
                  ) : (
                    "Pay Cash"
                  )}
                </PulseButton>
                {isSimulatorActive && (
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      data-testid="pay-upi-btn"
                      disabled={Boolean(busyAction)}
                      onClick={() => void handleStartOnlinePayment("upi")}
                      style={{ minHeight: "48px" }}
                    >
                      {busyAction === "pay-upi" ? <><span className="spinner" /> Sending...</> : "UPI (Test)"}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      data-testid="pay-card-btn"
                      disabled={Boolean(busyAction)}
                      onClick={() => void handleStartOnlinePayment("card")}
                      style={{ minHeight: "48px" }}
                    >
                      {busyAction === "pay-card" ? <><span className="spinner" /> Sending...</> : "Card (Test)"}
                    </button>
                  </div>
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
          <div style={{ display: "flex", flexDirection: "column", gap: "8px" }} aria-busy="true">
            <div className="skeleton" style={{ height: "64px" }} />
            <div className="skeleton" style={{ height: "64px" }} />
          </div>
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
