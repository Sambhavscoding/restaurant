"use client";

import { useCallback, useEffect, useState } from "react";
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

  useEffect(() => {
    function handleVisibilityChange() {
      if (document.visibilityState === "visible") {
        void loadData(true);
      }
    }
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, [loadData]);

  async function updateOrderItemQty(orderId: string, itemId: string, nextQty: number) {
    setError(null);
    setNotice(null);
    const url = `${API_PATHS.ORDERS_GUEST}/${orderId}/items/${itemId}`;
    const res =
      nextQty <= 0
        ? await fetch(url, {
            method: "DELETE",
            headers: { "X-Requested-With": "fetch" },
            credentials: "include",
          })
        : await fetch(url, {
            method: "PATCH",
            headers: {
              "Content-Type": "application/json",
              "X-Requested-With": "fetch",
            },
            credentials: "include",
            body: JSON.stringify({ quantity: nextQty }),
          });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data?.error?.message ?? "Failed to update order item");
      return;
    }
    setNotice("Order updated.");
    await loadData(true);
  }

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
    <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
      <ConnectionStatusBanner state={realtimeState} />
      {error && <div className="alert alert-error">{error}</div>}
      {notice && <div className="alert alert-success">{notice}</div>}

      {orders.some(
        (o) =>
          o.sessionAllergyHold &&
          (o.status === "Accepted" || o.status === "Preparing" || o.status === "Ready")
      ) && (
        <div className="alert alert-error" role="alert" style={{ flexDirection: "column", alignItems: "stretch", gap: "6px" }}>
          <strong>URGENT ALLERGY ALERT — Accepted / Preparing Order on Held Table</strong>
          {orders
            .filter(
              (o) =>
                o.sessionAllergyHold &&
                (o.status === "Accepted" || o.status === "Preparing" || o.status === "Ready")
            )
            .map((o) => (
              <span key={o.id} style={{ fontSize: "13px" }}>
                Table {o.tableNumber} (Order #{o.id.slice(0, 8)}, {o.status}):{" "}
                {o.status === "Preparing" || o.status === "Ready"
                  ? "Do not serve until the waiter confirms."
                  : "Check with guest & kitchen and update order before preparation."}
              </span>
            ))}
        </div>
      )}

      {requests.length > 0 && (
        <section className="card-compact" style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
          <h2 style={{ fontSize: "16px", fontWeight: 700 }}>Service Requests ({requests.length})</h2>
          {requests.map((r) => (
            <div
              key={r.id}
              style={{
                background: r.status === "escalated" ? "var(--warn-soft)" : "var(--bg)",
                border: `1px solid ${r.status === "escalated" ? "var(--warn)" : "var(--border)"}`,
                borderRadius: "10px",
                padding: "12px",
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: "10px",
                flexWrap: "wrap",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                <strong>Table {r.tableNumber}</strong>
                <span className="meta">— {r.requestType}</span>
                <span className={`pill ${r.status === "escalated" ? "pill-danger" : "pill-amber"}`}>
                  {r.status}
                </span>
              </div>
              <div style={{ display: "flex", gap: "8px" }}>
                {!r.acknowledgedAt && (
                  <button
                    type="button"
                    className="btn btn-sm"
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
                  className="btn btn-primary btn-sm"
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
        </section>
      )}

      <section style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
        <h2 style={{ fontSize: "16px", fontWeight: 700 }}>Active Table Orders ({orders.length})</h2>
        {loading ? (
          <div className="card-compact"><p className="meta">Loading orders...</p></div>
        ) : orders.length === 0 ? (
          <div className="card-compact"><p className="meta">No orders yet.</p></div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
            {orders.map((order) => (
              <article
                key={order.id}
                className="card-compact"
                style={{ display: "flex", flexDirection: "column", gap: "12px" }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                    <strong style={{ fontSize: "15px" }}>Table {order.tableNumber}</strong>
                    <span className="mono meta" style={{ fontSize: "12px" }}>
                      #{order.id.slice(0, 8)}
                    </span>
                    <span
                      className={`pill ${
                        order.status === "Allergy check pending" || order.status === "Cancelled"
                          ? "pill-danger"
                          : "pill-green"
                      }`}
                    >
                      {order.status}
                    </span>
                    {(order.sessionAllergyHold || order.allergyHold) && (
                      <span className="pill pill-danger">Allergy Hold</span>
                    )}
                  </div>
                  <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                    {order.status === "Sent" && (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={order.sessionAllergyHold}
                        onClick={() =>
                          void postAction(
                            `${API_PATHS.ORDERS_GUEST}/${order.id}/accept`,
                            `Accepted order for Table ${order.tableNumber}.`
                          )
                        }
                      >
                        {order.sessionAllergyHold
                          ? "Accept Disabled (Allergy Hold)"
                          : "Accept & Send to Kitchen"}
                      </button>
                    )}
                    {order.status === "Allergy check pending" && (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={order.sessionAllergyHold}
                        onClick={() =>
                          void postAction(
                            `${API_PATHS.ORDERS_GUEST}/${order.id}/allergy-check`,
                            `Recorded allergy check & accepted order for Table ${order.tableNumber}.`
                          )
                        }
                      >
                        {order.sessionAllergyHold
                          ? "Accept Disabled (Allergy Hold)"
                          : "Confirm Kitchen/Guest Allergy Check & Accept"}
                      </button>
                    )}
                  </div>
                </div>

                {order.sessionAllergyHold &&
                  (order.status === "Preparing" || order.status === "Ready") && (
                    <div className="alert alert-error" role="alert" style={{ fontSize: "12px", fontWeight: 700 }}>
                      Do not serve until the waiter confirms.
                    </div>
                  )}

                {order.allergyDetails && (
                  <div className="alert alert-amber" style={{ fontSize: "12px", fontWeight: 600 }}>
                    Allergy Note: {order.allergyDetails}
                  </div>
                )}

                <div style={{ display: "flex", flexDirection: "column", gap: "8px", fontSize: "14px", borderTop: "1px solid var(--border)", paddingTop: "10px" }}>
                  {order.items.map((item) => {
                    const editable =
                      order.status === "Sent" ||
                      order.status === "Allergy check pending" ||
                      order.status === "Accepted";
                    return (
                      <div
                        key={item.id}
                        style={{
                          display: "flex",
                          justifyContent: "space-between",
                          alignItems: "center",
                          gap: "8px",
                          flexWrap: "wrap",
                        }}
                      >
                        <span>
                          <strong>{item.quantity}x</strong> {item.itemNameSnapshot}
                          {item.notes ? <span className="meta"> ({item.notes})</span> : ""}
                        </span>
                        {editable && (
                          <div style={{ display: "flex", gap: "6px" }}>
                            <button
                              type="button"
                              className="btn btn-sm"
                              aria-label={`Decrease ${item.itemNameSnapshot}`}
                              onClick={() =>
                                void updateOrderItemQty(order.id, item.id, item.quantity - 1)
                              }
                            >
                              -
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm"
                              aria-label={`Increase ${item.itemNameSnapshot}`}
                              onClick={() =>
                                void updateOrderItemQty(order.id, item.id, item.quantity + 1)
                              }
                            >
                              +
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm"
                              aria-label={`Remove ${item.itemNameSnapshot}`}
                              onClick={() => void updateOrderItemQty(order.id, item.id, 0)}
                            >
                              Remove
                            </button>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
