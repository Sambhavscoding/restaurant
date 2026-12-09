"use client";

import { useCallback, useState } from "react";
import { API_PATHS, type WaiterOrderDto } from "@restaurant/shared";
import { ConnectionStatusBanner } from "@/components/ConnectionStatusBanner";
import { useRealtime } from "@/lib/realtime/useRealtime";

export function AdminOrdersCancelPanel() {
  const [orders, setOrders] = useState<WaiterOrderDto[]>([]);
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const loadOrders = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(API_PATHS.ORDERS_ADMIN, {
        credentials: "include",
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message ?? "Admin sign-in required");
      setOrders(data.orders as WaiterOrderDto[]);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load orders");
    } finally {
      setLoading(false);
    }
  }, []);

  const realtimeState = useRealtime({
    actorType: "staff",
    onFetchSnapshot: loadOrders,
    onEvent: () => {
      void loadOrders();
    },
  });

  async function handleCancel(order: WaiterOrderDto) {
    setError(null);
    setNotice(null);
    const reason = reasons[order.id] ?? "";
    const res = await fetch(`${API_PATHS.ORDERS_GUEST}/${order.id}/cancel`, {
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
    await loadOrders();
  }

  return (
    <div style={{ display: "grid", gap: "1rem" }}>
      <ConnectionStatusBanner state={realtimeState} />
      {error && <p className="badge badge-warn">{error}</p>}
      {notice && <p className="badge badge-ok">{notice}</p>}

      <div className="card">
        <h2>Orders &amp; Cancellations ({orders.length})</h2>
        {loading ? (
          <p>Loading orders...</p>
        ) : orders.length === 0 ? (
          <p style={{ color: "var(--muted)" }}>No active session orders.</p>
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
                  gap: "0.5rem",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap" }}>
                  <div>
                    <strong>Table {order.tableNumber}</strong> · Order #{order.id.slice(0, 8)} · ₹
                    {(order.totalPaise / 100).toFixed(2)}
                  </div>
                  <span className={`badge ${order.status === "Cancelled" ? "badge-warn" : "badge-ok"}`}>
                    {order.status}
                  </span>
                </div>

                {order.status !== "Cancelled" && (
                  <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                    <input
                      type="text"
                      value={reasons[order.id] ?? ""}
                      onChange={(e) =>
                        setReasons((prev) => ({ ...prev, [order.id]: e.target.value }))
                      }
                      placeholder="Cancellation reason (required)"
                      style={{ padding: "0.4rem", flex: "1 1 220px" }}
                    />
                    <button
                      type="button"
                      className="btn"
                      onClick={() => void handleCancel(order)}
                    >
                      Cancel Order (Admin)
                    </button>
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
