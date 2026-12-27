"use client";

import { apiFetch } from "@/lib/api-fetch";

import { useCallback, useEffect, useState } from "react";
import { API_PATHS, type WaiterOrderDto } from "@restaurant/shared";
import { ConnectionStatusBanner } from "@/components/ConnectionStatusBanner";
import { useRealtime } from "@/lib/realtime/useRealtime";

export function AdminOrdersCancelPanel() {
  const [orders, setOrders] = useState<WaiterOrderDto[]>([]);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [cancellingId, setCancellingId] = useState<string | null>(null);

  const loadOrders = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await apiFetch(API_PATHS.ORDERS_ADMIN, {
        credentials: "include",
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message ?? "Admin sign-in required");
      setOrders(data.orders as WaiterOrderDto[]);
      setError(null);
    } catch (err) {
      if (!silent) {
        setError(err instanceof Error ? err.message : "Failed to load orders");
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOrders(false);
  }, [loadOrders]);

  const realtimeState = useRealtime({
    actorType: "staff",
    onFetchSnapshot: () => loadOrders(true),
    onEvent: () => {
      void loadOrders(true);
    },
  });

  async function handleCancel(order: WaiterOrderDto) {
    if (cancellingId) return;
    setCancellingId(order.id);
    setError(null);
    setNotice(null);
    try {
      const reason = reasons[order.id] ?? "";
      const res = await apiFetch(`${API_PATHS.ORDERS_GUEST}/${order.id}/cancel`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
        },
        credentials: "include",
        body: JSON.stringify({ reason }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error?.message ?? "Cancellation blocked");
        return;
      }
      setNotice(`Order #${order.id.slice(0, 8)} cancelled.`);
      await loadOrders(true);
    } finally {
      setCancellingId(null);
    }
  }

  return (
    <section className="card" style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
      <h2>Orders &amp; Cancellations ({orders.length})</h2>
      <ConnectionStatusBanner state={realtimeState} />
      {error && <div className="alert alert-error">{error}</div>}
      {notice && <div className="alert alert-success">{notice}</div>}

      {loading ? (
        <p className="meta">Loading orders...</p>
      ) : orders.length === 0 ? (
        <p className="meta">No active session orders.</p>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
          {orders.map((order) => (
            <div
              key={order.id}
              style={{
                background: "var(--bg)",
                border: "1px solid var(--border)",
                borderRadius: "10px",
                padding: "14px 16px",
                display: "flex",
                flexDirection: "column",
                gap: "10px",
              }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
                <div style={{ fontSize: "14px" }}>
                  <strong>Table {order.tableNumber}</strong> ·{" "}
                  <span className="mono">Order #{order.id.slice(0, 8)}</span> ·{" "}
                  <strong>₹{(order.totalPaise / 100).toFixed(2)}</strong>
                </div>
                <span className={`pill ${order.status === "Cancelled" ? "pill-danger" : "pill-green"}`}>
                  {order.status}
                </span>
              </div>

              {order.status !== "Cancelled" && (
                <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
                  <input
                    className="input"
                    type="text"
                    value={reasons[order.id] ?? ""}
                    onChange={(e) =>
                      setReasons((prev) => ({ ...prev, [order.id]: e.target.value }))
                    }
                    placeholder="Cancellation reason (required)"
                    style={{ flex: "1 1 220px", padding: "8px 12px", fontSize: "14px" }}
                  />
                  <button
                    type="button"
                    className="btn btn-danger btn-sm"
                    disabled={Boolean(cancellingId)}
                    onClick={() => void handleCancel(order)}
                    style={{ marginLeft: "auto" }}
                  >
                    {cancellingId === order.id ? (
                      <><span className="spinner" /> Sending...</>
                    ) : (
                      "Cancel Order (Admin)"
                    )}
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
