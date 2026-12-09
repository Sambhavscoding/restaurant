"use client";

import { useCallback, useState } from "react";
import Link from "next/link";
import {
  API_PATHS,
  type ServiceRequestDto,
  type WaiterOrderDto,
} from "@restaurant/shared";
import { ConnectionStatusBanner } from "@/components/ConnectionStatusBanner";
import { useRealtime } from "@/lib/realtime/useRealtime";

export function WaiterOrdersPanel() {
  const [orders, setOrders] = useState<WaiterOrderDto[]>([]);
  const [requests, setRequests] = useState<ServiceRequestDto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const loadData = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [ordRes, reqRes] = await Promise.all([
        fetch(API_PATHS.ORDERS_WAITER, { credentials: "include", cache: "no-store" }),
        fetch(API_PATHS.SERVICE_REQUESTS_STAFF, { credentials: "include", cache: "no-store" }),
      ]);
      const ordData = await ordRes.json();
      if (!ordRes.ok) {
        throw new Error(ordData?.error?.message ?? "Waiter sign-in required");
      }
      setOrders(ordData.orders as WaiterOrderDto[]);
      if (reqRes.ok) {
        const reqData = await reqRes.json();
        setRequests(reqData.requests as ServiceRequestDto[]);
      }
      setError(null);
    } catch (err) {
      if (!silent) setError(err instanceof Error ? err.message : "Failed to load orders");
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  const realtimeState = useRealtime({
    actorType: "staff",
    onFetchSnapshot: () => loadData(orders.length > 0),
    onEvent: (event) => {
      if (event.type === "menu.availability_changed") {
        const nameEn = String(event.payload.nameEn ?? "Menu item");
        const isAvailable = Boolean(event.payload.isAvailable);
        setNotice(
          isAvailable
            ? `Menu item available again: ${nameEn}`
            : `Kitchen marked item SOLD OUT: ${nameEn}`
        );
      }
      void loadData(true);
    },
  });

  async function postAction(url: string, msg: string) {
    setError(null);
    setNotice(null);
    const res = await fetch(url, {
      method: "POST",
      headers: { "X-Requested-With": "fetch" },
      credentials: "include",
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data?.error?.message ?? "Action failed");
      return;
    }
    setNotice(msg);
    await loadData(true);
  }

  return (
    <div style={{ display: "grid", gap: "1rem" }}>
      <ConnectionStatusBanner state={realtimeState} />
      <div>
        <Link href="/waiter" className="btn">
          &larr; Tables &amp; Sessions
        </Link>
      </div>

      {error && <p className="badge badge-warn">{error}</p>}
      {notice && <p className="badge badge-ok">{notice}</p>}

      {requests.length > 0 && (
        <div className="card" style={{ display: "grid", gap: "0.6rem" }}>
          <h2>Service Requests ({requests.length})</h2>
          {requests.map((r) => (
            <div
              key={r.id}
              className={r.status === "escalated" ? "banner" : ""}
              style={{
                border: "1px solid var(--border)",
                borderRadius: "8px",
                padding: "0.65rem",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: "0.5rem",
                flexWrap: "wrap",
              }}
            >
              <div>
                <strong>Table {r.tableNumber}</strong> — {r.requestType}{" "}
                <span className={`badge ${r.status === "escalated" ? "badge-warn" : "badge-ok"}`}>
                  {r.status}
                </span>
              </div>
              <div style={{ display: "flex", gap: "0.4rem" }}>
                {!r.acknowledgedAt && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() =>
                      void postAction(
                        `${API_PATHS.SERVICE_REQUESTS_STAFF}/${r.id}/acknowledge`,
                        `Acknowledged ${r.requestType} for Table ${r.tableNumber}.`
                      )
                    }
                  >
                    Acknowledge
                  </button>
                )}
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    void postAction(
                      `${API_PATHS.SERVICE_REQUESTS_STAFF}/${r.id}/resolve`,
                      `Resolved ${r.requestType} for Table ${r.tableNumber}.`
                    )
                  }
                >
                  Resolve
                </button>
              </div>
            </div>
          ))}
        </div>
      )}

      <div className="card">
        <h2>Active Table Orders ({orders.length})</h2>
        {loading ? (
          <p>Loading orders...</p>
        ) : orders.length === 0 ? (
          <p style={{ color: "var(--muted)" }}>No orders yet.</p>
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
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "0.5rem" }}>
                  <div>
                    <strong>Table {order.tableNumber}</strong> · Order #{order.id.slice(0, 8)}{" "}
                    <span
                      className={`badge ${
                        order.status === "Allergy check pending" || order.status === "Cancelled"
                          ? "badge-warn"
                          : "badge-ok"
                      }`}
                    >
                      {order.status}
                    </span>
                  </div>
                  <div style={{ display: "flex", gap: "0.4rem" }}>
                    {order.status === "Sent" && (
                      <button
                        type="button"
                        className="btn"
                        onClick={() =>
                          void postAction(
                            `${API_PATHS.ORDERS_GUEST}/${order.id}/accept`,
                            `Accepted order for Table ${order.tableNumber}.`
                          )
                        }
                      >
                        Accept &amp; Send to Kitchen
                      </button>
                    )}
                    {order.status === "Allergy check pending" && (
                      <button
                        type="button"
                        className="btn"
                        onClick={() =>
                          void postAction(
                            `${API_PATHS.ORDERS_GUEST}/${order.id}/allergy-check`,
                            `Recorded allergy check & accepted order for Table ${order.tableNumber}.`
                          )
                        }
                      >
                        Confirm Kitchen/Guest Allergy Check &amp; Accept
                      </button>
                    )}
                  </div>
                </div>

                {order.allergyDetails && (
                  <p className="badge badge-warn">
                    Allergy Note: {order.allergyDetails}
                  </p>
                )}

                <ul style={{ paddingLeft: "1.1rem", fontSize: "0.9rem" }}>
                  {order.items.map((item) => (
                    <li key={item.id}>
                      {item.quantity}x {item.itemNameSnapshot}
                      {item.notes ? ` (${item.notes})` : ""}
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
