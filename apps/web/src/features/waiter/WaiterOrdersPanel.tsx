"use client";

import { apiFetch } from "@/lib/api-fetch";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  API_PATHS,
  type BillDto,
  type MenuCategoryDto,
  type PublicMenuItemDto,
  type PublicMenuResponse,
  type ServiceRequestDto,
  type WaiterOrderDto,
} from "@restaurant/shared";
import { AllergenStatusBadge } from "@/components/AllergenStatusBadge";
import { ConnectionStatusBanner } from "@/components/ConnectionStatusBanner";
import { CardListSkeleton } from "@/components/Skeletons";
import { useToast } from "@/components/Toast";
import { useRealtime } from "@/lib/realtime/useRealtime";
import {
  clampAddItemQuantity,
  groupAndFilterMenuItems,
  MAX_WAITER_ADD_QUANTITY,
} from "./waiter-menu-picker";

export function WaiterOrdersPanel() {
  const toast = useToast();
  const [orders, setOrders] = useState<WaiterOrderDto[]>([]);
  const [requests, setRequests] = useState<ServiceRequestDto[]>([]);
  const [bills, setBills] = useState<BillDto[]>([]);
  const [menuCategories, setMenuCategories] = useState<MenuCategoryDto[]>([]);
  const [menuItems, setMenuItems] = useState<PublicMenuItemDto[]>([]);
  const [menuLoading, setMenuLoading] = useState(false);
  const [openPickerOrderId, setOpenPickerOrderId] = useState<string | null>(null);
  const [pickerSearch, setPickerSearch] = useState("");
  const [pickerQtyByItem, setPickerQtyByItem] = useState<Record<string, number>>({});
  const [addingKey, setAddingKey] = useState<string | null>(null);
  const [busyActionUrl, setBusyActionUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [sessionEnded, setSessionEnded] = useState(false);
  const sessionEndedRef = useRef(false);

  const endSession = useCallback((message?: string) => {
    if (sessionEndedRef.current) return;
    sessionEndedRef.current = true;
    setSessionEnded(true);
    setLoading(false);
    setError(
      message
        ? `${message} Please sign in again.`
        : "Session ended. Please sign in again."
    );
  }, []);

  const loadData = useCallback(async (silent = false) => {
    if (sessionEndedRef.current) return;
    if (!silent) setLoading(true);
    try {
      const ordRes = await apiFetch(API_PATHS.ORDERS_WAITER, {
        credentials: "include",
        cache: "no-store",
      });
      if (sessionEndedRef.current) return;
      if (ordRes.status === 401) {
        const ordErr = await ordRes.json().catch(() => ({}));
        endSession(ordErr?.error?.message);
        return;
      }
      const ordData = await ordRes.json();
      if (sessionEndedRef.current) return;
      if (!ordRes.ok) {
        throw new Error(ordData?.error?.message ?? "Waiter sign-in required");
      }
      setOrders(ordData.orders as WaiterOrderDto[]);

      const [reqRes, billRes] = await Promise.all([
        apiFetch(API_PATHS.SERVICE_REQUESTS_STAFF, {
          credentials: "include",
          cache: "no-store",
        }),
        apiFetch(API_PATHS.BILLING_WAITER, {
          credentials: "include",
          cache: "no-store",
        }),
      ]);
      if (sessionEndedRef.current) return;
      if (reqRes.status === 401 || billRes.status === 401) {
        endSession();
        return;
      }
      if (reqRes.ok) {
        const reqData = await reqRes.json();
        if (sessionEndedRef.current) return;
        setRequests(reqData.requests as ServiceRequestDto[]);
      }
      if (billRes.ok) {
        const billData = await billRes.json();
        if (sessionEndedRef.current) return;
        setBills(billData.bills as BillDto[]);
      }
      setError(null);
    } catch (err) {
      if (sessionEndedRef.current) return;
      if (!silent) setError(err instanceof Error ? err.message : "Failed to load orders");
    } finally {
      if (!silent && !sessionEndedRef.current) {
        setLoading(false);
      }
    }
  }, [endSession]);

  const realtimeState = useRealtime({
    actorType: "staff",
    enabled: !sessionEnded,
    onFetchSnapshot: () => loadData(orders.length > 0),
    onEvent: (event) => {
      if (sessionEndedRef.current) return;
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
    void loadData(false);
  }, [loadData]);

  useEffect(() => {
    if (realtimeState.status === "revoked") {
      endSession(realtimeState.revokedMessage ?? undefined);
    }
  }, [realtimeState.status, realtimeState.revokedMessage, endSession]);

  useEffect(() => {
    function handleVisibilityChange() {
      if (document.visibilityState === "visible" && !sessionEndedRef.current) {
        void loadData(true);
      }
    }
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, [loadData]);

  const loadMenuForRestaurant = useCallback(async (restaurantId: string) => {
    setMenuLoading(true);
    try {
      const res = await apiFetch(
        `${API_PATHS.MENU_PUBLIC}?restaurantId=${encodeURIComponent(restaurantId)}`,
        { credentials: "include", cache: "no-store" }
      );
      const data = (await res.json()) as PublicMenuResponse;
      if (res.ok) {
        setMenuCategories(data.categories);
        setMenuItems(data.items);
      }
    } finally {
      setMenuLoading(false);
    }
  }, []);

  async function toggleOrderPicker(order: WaiterOrderDto) {
    if (openPickerOrderId === order.id) {
      setOpenPickerOrderId(null);
      return;
    }
    setOpenPickerOrderId(order.id);
    setPickerSearch("");
    if (menuItems.length === 0) {
      await loadMenuForRestaurant(order.restaurantId);
    }
  }

  async function handleAddNewOrderItem(orderId: string, item: PublicMenuItemDto) {
    const qty = clampAddItemQuantity(pickerQtyByItem[item.id] ?? 1);
    const key = `${orderId}:${item.id}`;
    setAddingKey(key);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch(`${API_PATHS.ORDERS_GUEST}/${orderId}/items`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
        },
        credentials: "include",
        body: JSON.stringify({ menuItemId: item.id, quantity: qty }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data?.error?.message ?? "Failed to add item to order";
        setError(msg);
        toast.error(msg);
        return;
      }
      const successMsg = `Added ${qty}x ${item.nameEn} to order.`;
      setNotice(successMsg);
      toast.success(successMsg);
      setOpenPickerOrderId(null);
      await loadData(true);
    } finally {
      setAddingKey(null);
    }
  }

  async function updateOrderItemQty(orderId: string, itemId: string, nextQty: number) {
    setError(null);
    setNotice(null);
    const url = `${API_PATHS.ORDERS_GUEST}/${orderId}/items/${itemId}`;
    const res =
      nextQty <= 0
        ? await apiFetch(url, {
            method: "DELETE",
            headers: { "X-Requested-With": "fetch" },
            credentials: "include",
          })
        : await apiFetch(url, {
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
      const msg = data?.error?.message ?? "Failed to update order item";
      setError(msg);
      toast.error(msg);
      return;
    }
    setNotice("Order updated.");
    toast.success("Order updated.");
    await loadData(true);
  }

  async function postAction(url: string, msg: string) {
    if (busyActionUrl) return;
    setBusyActionUrl(url);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch(url, {
        method: "POST",
        headers: { "X-Requested-With": "fetch" },
        credentials: "include",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const errMsg = data?.error?.message ?? "Action failed";
        setError(errMsg);
        toast.error(errMsg);
        return;
      }
      setNotice(msg);
      toast.success(msg);
      await loadData(true);
    } finally {
      setBusyActionUrl(null);
    }
  }

  if (sessionEnded) {
    return (
      <div className="card-compact" role="alert" data-testid="waiter-session-ended">
        <div className="alert alert-error">
          {error ?? "Session ended. Please sign in again."}
        </div>
      </div>
    );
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

      {bills.some(
        (b) =>
          b.status === "open" &&
          b.totalPaise > 0 &&
          (b.billRequestedAt || b.hasPendingCashAttempt || b.cashCollectedAt)
      ) && (
        <section
          className="card-compact"
          style={{ display: "flex", flexDirection: "column", gap: "12px" }}
          data-testid="waiter-collect-cash-section"
        >
          <h2 style={{ fontSize: "16px", fontWeight: 700 }}>Collect Cash</h2>
          {bills
            .filter(
              (b) =>
                b.status === "open" &&
                b.totalPaise > 0 &&
                (b.billRequestedAt || b.hasPendingCashAttempt || b.cashCollectedAt)
            )
            .map((b) => (
              <div
                key={b.id}
                style={{
                  background: "var(--bg)",
                  border: "1px solid var(--border)",
                  borderRadius: "10px",
                  padding: "12px",
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  flexWrap: "wrap",
                  gap: "8px",
                }}
              >
                <div>
                  <strong>Table {b.tableNumber ?? b.tableSessionId.slice(0, 8)}</strong>{" "}
                  <span className="mono" style={{ fontSize: "13px" }}>
                    · ₹{(b.totalPaise / 100).toFixed(2)}
                  </span>
                  {b.hasPendingCashAttempt && !b.cashCollectedAt && (
                    <span className="pill pill-amber" style={{ marginLeft: "8px" }}>
                      Cash selected
                    </span>
                  )}
                </div>
                {b.cashCollectedAt ? (
                  <span
                    className="pill pill-green"
                    data-testid={`waiter-cash-collected-badge-${b.id}`}
                  >
                    Cash collected - awaiting admin verification
                  </span>
                ) : (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    data-testid={`waiter-cash-collected-btn-${b.id}`}
                    disabled={b.hasPendingOnlineAttempt}
                    onClick={() =>
                      void postAction(
                        `${API_PATHS.PAYMENTS_CASH_COLLECTED}/${b.id}/cash-collected`,
                        `Cash marked collected for Table ${b.tableNumber ?? ""}`
                      )
                    }
                  >
                    Cash Collected
                  </button>
                )}
              </div>
            ))}
        </section>
      )}

      {requests.length > 0 && (
        <section className="card-compact" style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
          <h2 style={{ fontSize: "16px", fontWeight: 700 }}>Service Requests ({requests.length})</h2>
          {requests.map((r) => (
            <div
              key={r.id}
              className={
                r.status === "escalated"
                  ? "staff-highlight-urgent"
                  : !r.acknowledgedAt
                    ? "staff-highlight-pending"
                    : undefined
              }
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
                    disabled={Boolean(busyActionUrl)}
                    onClick={() =>
                      void postAction(
                        `${API_PATHS.SERVICE_REQUESTS_STAFF}/${r.id}/acknowledge`,
                        `Acknowledged ${r.requestType} for Table ${r.tableNumber}.`
                      )
                    }
                  >
                    {busyActionUrl === `${API_PATHS.SERVICE_REQUESTS_STAFF}/${r.id}/acknowledge` ? (
                      <><span className="spinner" /> Sending...</>
                    ) : (
                      "Acknowledge"
                    )}
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={Boolean(busyActionUrl)}
                  onClick={() =>
                    void postAction(
                      `${API_PATHS.SERVICE_REQUESTS_STAFF}/${r.id}/resolve`,
                      `Resolved ${r.requestType} for Table ${r.tableNumber}.`
                    )
                  }
                >
                  {busyActionUrl === `${API_PATHS.SERVICE_REQUESTS_STAFF}/${r.id}/resolve` ? (
                    <><span className="spinner" /> Sending...</>
                  ) : (
                    "Resolve"
                  )}
                </button>
              </div>
            </div>
          ))}
        </section>
      )}

      <section style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
        <h2 style={{ fontSize: "16px", fontWeight: 700 }}>Active Table Orders ({orders.length})</h2>
        {loading ? (
          <CardListSkeleton count={3} label="Loading orders..." />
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
                  <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
                    {(order.status === "Sent" ||
                      order.status === "Allergy check pending" ||
                      order.status === "Accepted") ? (
                      <button
                        type="button"
                        data-testid={`waiter-add-item-toggle-${order.id}`}
                        className="btn btn-sm"
                        onClick={() => void toggleOrderPicker(order)}
                      >
                        {openPickerOrderId === order.id ? "Close Menu" : "+ Add Item"}
                      </button>
                    ) : (
                      <span
                        className="meta"
                        data-testid={`waiter-edits-locked-${order.id}`}
                        style={{ fontSize: "12px" }}
                      >
                        {order.status === "Cancelled"
                          ? "Edits locked — order cancelled."
                          : "Edits locked — preparation started."}
                      </span>
                    )}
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
                    {order.status === "Ready" && (
                      <button
                        type="button"
                        data-testid={`waiter-mark-served-${order.id}`}
                        className="btn btn-primary btn-sm"
                        onClick={() =>
                          void postAction(
                            `${API_PATHS.ORDERS_GUEST}/${order.id}/served`,
                            `Marked order for Table ${order.tableNumber} as Served.`
                          )
                        }
                      >
                        Mark Served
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

                {openPickerOrderId === order.id && (
                  <div
                    data-testid={`waiter-add-picker-${order.id}`}
                    style={{
                      borderTop: "1px solid var(--border)",
                      paddingTop: "12px",
                      display: "flex",
                      flexDirection: "column",
                      gap: "10px",
                    }}
                  >
                    <input
                      type="text"
                      className="input"
                      data-testid={`waiter-add-search-${order.id}`}
                      value={pickerSearch}
                      onChange={(e) => setPickerSearch(e.target.value)}
                      placeholder="Search available dishes..."
                      style={{ fontSize: "13px", padding: "7px 12px" }}
                    />
                    {menuLoading ? (
                      <p className="meta" style={{ fontSize: "13px" }}>Loading menu...</p>
                    ) : (
                      (() => {
                        const groups = groupAndFilterMenuItems(menuCategories, menuItems, pickerSearch);
                        if (groups.length === 0) {
                          return <p className="meta" style={{ fontSize: "13px" }}>No matching available dishes.</p>;
                        }
                        return groups.map(({ category, items }) => (
                          <div key={category.id} style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                            <strong style={{ fontSize: "12px", color: "var(--muted)", textTransform: "uppercase" }}>
                              {category.nameEn}
                            </strong>
                            {items.map((menuItem) => {
                              const qty = clampAddItemQuantity(pickerQtyByItem[menuItem.id] ?? 1);
                              const busy = addingKey === `${order.id}:${menuItem.id}`;
                              return (
                                <div
                                  key={menuItem.id}
                                  data-testid={`waiter-picker-item-${order.id}-${menuItem.id}`}
                                  style={{
                                    background: "var(--bg)",
                                    border: "1px solid var(--border)",
                                    borderRadius: "8px",
                                    padding: "8px 10px",
                                    display: "flex",
                                    justifyContent: "space-between",
                                    alignItems: "center",
                                    gap: "8px",
                                    flexWrap: "wrap",
                                  }}
                                >
                                  <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
                                    <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                                      <strong style={{ fontSize: "13px" }}>{menuItem.nameEn}</strong>
                                      <span className="mono" style={{ fontSize: "13px" }}>
                                        ₹{(menuItem.pricePaise / 100).toFixed(0)}
                                      </span>
                                    </div>
                                    <div>
                                      <AllergenStatusBadge
                                        allergenVerified={menuItem.allergenVerified}
                                        verifiedAllergenTags={menuItem.verifiedAllergenTags}
                                      />
                                    </div>
                                  </div>
                                  <div style={{ display: "flex", alignItems: "center", gap: "6px" }}>
                                    <input
                                      type="number"
                                      min={1}
                                      max={MAX_WAITER_ADD_QUANTITY}
                                      className="input mono"
                                      data-testid={`waiter-add-qty-${order.id}-${menuItem.id}`}
                                      aria-label={`Quantity for ${menuItem.nameEn}`}
                                      value={qty}
                                      onChange={(e) =>
                                        setPickerQtyByItem((prev) => ({
                                          ...prev,
                                          [menuItem.id]: clampAddItemQuantity(Number(e.target.value)),
                                        }))
                                      }
                                      style={{ width: "60px", padding: "4px 6px", fontSize: "13px", textAlign: "center" }}
                                    />
                                    <button
                                      type="button"
                                      className="btn btn-primary btn-sm"
                                      data-testid={`waiter-add-submit-${order.id}-${menuItem.id}`}
                                      disabled={busy}
                                      onClick={() => void handleAddNewOrderItem(order.id, menuItem)}
                                    >
                                      {busy ? "Adding..." : "Add"}
                                    </button>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        ));
                      })()
                    )}
                  </div>
                )}
              </article>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
