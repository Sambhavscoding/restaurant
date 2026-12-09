"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import {
  API_PATHS,
  type BillDto,
  type OrderDto,
  type ServiceRequestDto,
  type ServiceRequestType,
} from "@restaurant/shared";
import { ConnectionStatusBanner } from "@/components/ConnectionStatusBanner";
import { useRealtime } from "@/lib/realtime/useRealtime";

const REQUEST_LABELS: Array<{ type: ServiceRequestType; label: string }> = [
  { type: "call_waiter", label: "Call Waiter" },
  { type: "water", label: "Water" },
  { type: "tissues", label: "Tissues" },
  { type: "cutlery", label: "Cutlery" },
  { type: "cleaning", label: "Cleaning" },
];

export function TableOrdersPanel() {
  const [orders, setOrders] = useState<OrderDto[]>([]);
  const [bill, setBill] = useState<BillDto | null>(null);
  const [splitCount, setSplitCount] = useState(2);
  const [requests, setRequests] = useState<ServiceRequestDto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const loadData = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [ordRes, reqRes, billRes] = await Promise.all([
        fetch(API_PATHS.ORDERS_GUEST, { credentials: "include", cache: "no-store" }),
        fetch(API_PATHS.SERVICE_REQUESTS_GUEST, { credentials: "include", cache: "no-store" }),
        fetch(API_PATHS.BILLING_GUEST, { credentials: "include", cache: "no-store" }),
      ]);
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
    onEvent: () => {
      void loadData(true);
    },
  });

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

  return (
    <div style={{ display: "grid", gap: "1rem" }}>
      <ConnectionStatusBanner state={realtimeState} />
      <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
        <Link href="/table/menu" className="btn">
          &larr; Menu (Add-ons)
        </Link>
        <Link href="/table/cart" className="btn">
          Cart
        </Link>
      </div>

      {error && <p className="badge badge-warn">{error}</p>}
      {notice && <p className="badge badge-ok">{notice}</p>}

      <div className="card" style={{ display: "grid", gap: "0.6rem" }}>
        <h2>Quick Table Service</h2>
        <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
          {REQUEST_LABELS.map((r) => (
            <button
              key={r.type}
              type="button"
              className="btn"
              onClick={() => void handleServiceRequest(r.type)}
            >
              {r.label}
            </button>
          ))}
        </div>
        {requests.length > 0 && (
          <div style={{ fontSize: "0.85rem", color: "var(--muted)" }}>
            Recent requests:{" "}
            {requests
              .slice(0, 3)
              .map((r) => `${r.requestType} (${r.status})`)
              .join(" · ")}
          </div>
        )}
      </div>

      {bill && (
        <div className="card" style={{ display: "grid", gap: "0.6rem" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap" }}>
            <h2>Table Bill</h2>
            <span className={`badge ${bill.status === "paid" ? "badge-ok" : ""}`}>
              {bill.status === "paid" ? `PAID (${bill.paidMethod?.toUpperCase()})` : "OPEN"}
            </span>
          </div>
          <p>
            Subtotal: ₹{(bill.subtotalPaise / 100).toFixed(2)} · GST ({(bill.gstRateBps / 100).toFixed(1)}%{" "}
            <em>{bill.gstNotice}</em>): ₹{(bill.taxPaise / 100).toFixed(2)} ·{" "}
            <strong>Total: ₹{(bill.totalPaise / 100).toFixed(2)}</strong>
          </p>
          <div style={{ display: "flex", gap: "0.5rem", alignItems: "center", flexWrap: "wrap", fontSize: "0.9rem" }}>
            <label htmlFor="split-count">Equal split (display only):</label>
            <input
              id="split-count"
              type="number"
              min={1}
              max={20}
              value={splitCount}
              onChange={(e) => setSplitCount(Math.max(1, Math.min(20, Number(e.target.value) || 1)))}
              style={{ width: "4rem", padding: "0.25rem" }}
            />
            <span>
              ≈ ₹{(Math.ceil(bill.totalPaise / splitCount) / 100).toFixed(2)} per person
            </span>
          </div>
          {bill.status === "open" && bill.totalPaise > 0 && !bill.hasPendingOnlineAttempt && (
            <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void handleStartOnlinePayment("upi")}
              >
                Pay Full Bill via UPI (Test)
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => void handleStartOnlinePayment("card")}
              >
                Pay Full Bill via Card (Test)
              </button>
            </div>
          )}
          {bill.hasPendingOnlineAttempt && (
            <p className="badge badge-warn">
              Online payment pending confirmation. Bill edits and new attempts are paused.
            </p>
          )}
        </div>
      )}

      <div className="card">
        <h2>Your Table Orders ({orders.length})</h2>
        {loading ? (
          <p>Loading orders...</p>
        ) : orders.length === 0 ? (
          <p style={{ color: "var(--muted)" }}>No orders submitted yet.</p>
        ) : (
          <ul style={{ listStyle: "none", display: "grid", gap: "0.75rem", marginTop: "0.75rem" }}>
            {orders.map((order) => (
              <li
                key={order.id}
                style={{
                  border: "1px solid var(--border)",
                  borderRadius: "8px",
                  padding: "0.75rem",
                  display: "grid",
                  gap: "0.4rem",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "0.5rem" }}>
                  <strong>Order #{order.id.slice(0, 8)}</strong>
                  <span
                    className={`badge ${
                      order.status === "Cancelled" || order.status === "Allergy check pending"
                        ? "badge-warn"
                        : "badge-ok"
                    }`}
                  >
                    {order.status}
                  </span>
                </div>
                <ul style={{ paddingLeft: "1.1rem", fontSize: "0.9rem" }}>
                  {order.items.map((item) => (
                    <li key={item.id}>
                      {item.quantity}x {item.itemNameSnapshot}
                      {item.notes ? ` (${item.notes})` : ""}
                    </li>
                  ))}
                </ul>
                <div style={{ fontSize: "0.9rem", color: "var(--muted)" }}>
                  Total: ₹{(order.totalPaise / 100).toFixed(2)}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
