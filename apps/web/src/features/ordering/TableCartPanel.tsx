"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  API_PATHS,
  type OrderDto,
  type TableCartDto,
  type TableCartItemDto,
} from "@restaurant/shared";
import { AllergenStatusBadge } from "@/components/AllergenStatusBadge";
import { ConnectionStatusBanner } from "@/components/ConnectionStatusBanner";
import { useRealtime } from "@/lib/realtime/useRealtime";

export function TableCartPanel() {
  const [cart, setCart] = useState<TableCartDto | null>(null);
  const [submittedOrder, setSubmittedOrder] = useState<OrderDto | null>(null);
  const [allergyText, setAllergyText] = useState("");
  const [idempotencyKey, setIdempotencyKey] = useState(() =>
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [callingWaiter, setCallingWaiter] = useState(false);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [updatingItemId, setUpdatingItemId] = useState<string | null>(null);

  const loadCart = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(API_PATHS.CART_CURRENT, {
        credentials: "include",
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error?.message ?? "Table controller session required.");
      }
      const loadedCart = data.cart as TableCartDto;
      setCart(loadedCart);
      return { cartVersion: loadedCart.version };
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load cart");
    } finally {
      setLoading(false);
    }
  }, []);

  const realtimeState = useRealtime({
    actorType: "guest",
    onFetchSnapshot: loadCart,
    onEvent: (event) => {
      if (
        event.type === "cart.updated" ||
        event.type === "order.submitted" ||
        event.type === "table.moved" ||
        event.type === "table.allergy_hold_changed"
      ) {
        void loadCart();
      }
    },
  });

  useEffect(() => {
    void loadCart();
  }, [loadCart]);

  useEffect(() => {
    function handleVisibilityChange() {
      if (document.visibilityState === "visible") {
        void loadCart();
      }
    }
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, [loadCart]);

  async function handleCallWaiter() {
    if (callingWaiter) return;
    setCallingWaiter(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(API_PATHS.SERVICE_REQUESTS_GUEST, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
        },
        credentials: "include",
        body: JSON.stringify({ requestType: "call_waiter" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error?.message ?? "Could not notify waiter.");
        return;
      }
      setNotice("Waiter notified! They will be right with you.");
    } finally {
      setCallingWaiter(false);
    }
  }

  async function handleUpdateQty(item: TableCartItemDto, nextQty: number) {
    if (!cart || updatingItemId) return;
    setUpdatingItemId(item.id);
    setError(null);
    try {
      const url = `${API_PATHS.CART_ITEMS}/${item.id}`;
      const res =
        nextQty <= 0
          ? await fetch(url, {
              method: "DELETE",
              headers: {
                "Content-Type": "application/json",
                "X-Requested-With": "fetch",
              },
              credentials: "include",
              body: JSON.stringify({ expectedVersion: cart.version }),
            })
          : await fetch(url, {
              method: "PATCH",
              headers: {
                "Content-Type": "application/json",
                "X-Requested-With": "fetch",
              },
              credentials: "include",
              body: JSON.stringify({
                quantity: nextQty,
                expectedVersion: cart.version,
              }),
            });

      const data = await res.json().catch(() => ({}));
      if (res.status === 409 && data.latestCart) {
        setCart(data.latestCart as TableCartDto);
        setError(data?.error?.message ?? "The cart changed. Review it and try again.");
        return;
      }
      if (!res.ok) {
        setError(data?.error?.message ?? "Could not update cart");
        return;
      }
      setCart(data.cart as TableCartDto);
    } finally {
      setUpdatingItemId(null);
    }
  }

  async function handleSubmitOrder() {
    if (!cart || cart.items.length === 0) return;
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch(API_PATHS.CART_SUBMIT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
        },
        credentials: "include",
        body: JSON.stringify({
          expectedVersion: cart.version,
          idempotencyKey,
          allergyText: allergyText.trim() || undefined,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.status === 409 && data.latestCart) {
        setCart(data.latestCart as TableCartDto);
        setError(data?.error?.message ?? "The cart changed. Review it and try again.");
        return;
      }
      if (!res.ok) {
        throw new Error(data?.error?.message ?? "Failed to submit order");
      }
      setSubmittedOrder(data.order as OrderDto);
      setAllergyText("");
      setIdempotencyKey(
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2)}`
      );
      await loadCart();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Submit failed");
    } finally {
      setSubmitting(false);
    }
  }

  if (loading && !cart) {
    return (
      <div className="card-compact">
        <p className="meta">Loading cart...</p>
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
      <ConnectionStatusBanner state={realtimeState} />
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
        {cart ? <span className="pill pill-neutral mono">Cart v{cart.version}</span> : <span />}
        <button
          type="button"
          className="btn btn-sm"
          disabled={callingWaiter}
          onClick={() => void handleCallWaiter()}
        >
          {callingWaiter ? "Calling..." : "Call Waiter"}
        </button>
      </div>

      {notice && <div className="alert alert-success">{notice}</div>}

      {cart?.allergyHold && (
        <div
          className="alert alert-error"
          role="alert"
          style={{ justifyContent: "space-between", flexWrap: "wrap" }}
        >
          <span>
            <strong>Allergy Check Hold Active:</strong> Order submission is paused until your waiter confirms with the kitchen.
          </span>
          <button
            type="button"
            className="btn btn-sm"
            disabled={callingWaiter}
            onClick={() => void handleCallWaiter()}
          >
            {callingWaiter ? "Calling..." : "Call Waiter"}
          </button>
        </div>
      )}

      {error && (
        <div className="alert alert-error" style={{ justifyContent: "space-between", flexWrap: "wrap" }}>
          <span>{error}</span>
          <button type="button" className="btn btn-sm" onClick={() => void loadCart()}>
            Reload Cart
          </button>
        </div>
      )}

      {submittedOrder && (
        <div className="card-compact" style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <span className="pill pill-green">Order Submitted ({submittedOrder.status})</span>
            <strong className="mono">₹{(submittedOrder.totalPaise / 100).toFixed(2)}</strong>
          </div>
          <p className="meta mono" style={{ fontSize: "12px" }}>
            Order #{submittedOrder.id.slice(0, 8)}
          </p>
          {submittedOrder.allergyHold && (
            <div className="alert alert-amber" style={{ fontSize: "12px" }}>
              Held for waiter &amp; kitchen allergy check before preparation starts.
            </div>
          )}
        </div>
      )}

      {cart && (
        <div className="card-compact" style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
          <h2 style={{ fontSize: "16px", fontWeight: 700 }}>Current Order Batch</h2>
          {cart.items.length === 0 ? (
            <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
              <p className="meta">Your cart is empty. Add items from the menu.</p>
              <Link href="/table/menu" className="btn btn-primary btn-sm" style={{ alignSelf: "flex-start" }}>
                Browse Menu
              </Link>
            </div>
          ) : (
            <>
              <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                {cart.items.map((item) => (
                  <div
                    key={item.id}
                    data-testid={`cart-item-${item.menuItemId}`}
                    style={{
                      background: "var(--bg)",
                      border: "1px solid var(--border)",
                      borderRadius: "10px",
                      padding: "12px",
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: "10px",
                      flexWrap: "wrap",
                    }}
                  >
                    <div>
                      <strong style={{ fontSize: "14px" }}>{item.nameEn}</strong>
                      <div className="meta" style={{ fontSize: "12px" }}>
                        ₹{(item.unitPricePaise / 100).toFixed(0)} each
                      </div>
                      <div style={{ marginTop: "4px" }}>
                        <AllergenStatusBadge
                          allergenVerified={Boolean(item.allergenVerified)}
                          verifiedAllergenTags={item.verifiedAllergenTags ?? []}
                        />
                      </div>
                      {item.notes && (
                        <div className="meta" style={{ fontSize: "12px", marginTop: "2px" }}>
                          Note: {item.notes}
                        </div>
                      )}
                    </div>
                    <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                      <button
                        type="button"
                        data-testid={`cart-dec-${item.menuItemId}`}
                        className="btn btn-sm"
                        disabled={updatingItemId === item.id}
                        onClick={() => void handleUpdateQty(item, item.quantity - 1)}
                      >
                        -
                      </button>
                      <strong
                        data-testid={`cart-qty-${item.menuItemId}`}
                        className="mono"
                        style={{ minWidth: "20px", textAlign: "center" }}
                      >
                        {updatingItemId === item.id ? <span className="spinner" /> : item.quantity}
                      </strong>
                      <button
                        type="button"
                        data-testid={`cart-inc-${item.menuItemId}`}
                        className="btn btn-sm"
                        disabled={updatingItemId === item.id}
                        onClick={() => void handleUpdateQty(item, item.quantity + 1)}
                      >
                        +
                      </button>
                    </div>
                  </div>
                ))}
              </div>

              <div style={{ borderTop: "1px solid var(--border)", paddingTop: "12px", display: "flex", flexDirection: "column", gap: "6px", fontSize: "14px" }}>
                <div style={{ display: "flex", justifyContent: "space-between", color: "var(--muted)" }}>
                  <span>Subtotal</span>
                  <span className="mono">₹{(cart.subtotalPaise / 100).toFixed(2)}</span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", color: "var(--muted)" }}>
                  <span>GST ({(cart.gstRateBps / 100).toFixed(1)}% · {cart.gstNotice})</span>
                  <span className="mono">₹{(cart.estimatedTaxPaise / 100).toFixed(2)}</span>
                </div>
                <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700, fontSize: "16px", paddingTop: "4px" }}>
                  <span>Estimated Total</span>
                  <span className="mono">₹{(cart.estimatedTotalPaise / 100).toFixed(2)}</span>
                </div>
              </div>

              <label className="field">
                <span className="field-label" style={{ fontSize: "13px" }}>
                  Does anyone at the table have allergies? (optional)
                </span>
                <input
                  className="input"
                  type="text"
                  value={allergyText}
                  onChange={(e) => setAllergyText(e.target.value)}
                  placeholder="Describe any allergies — waiter will check with kitchen"
                  style={{ fontSize: "14px" }}
                />
              </label>

              <p className="meta" style={{ fontSize: "12px" }}>
                Once preparation starts, your order cannot be cancelled.
              </p>

              <button
                type="button"
                className="btn btn-primary btn-lg btn-full"
                disabled={submitting || Boolean(cart?.allergyHold)}
                onClick={() => void handleSubmitOrder()}
              >
                {cart?.allergyHold
                  ? "Paused — Allergy Hold Active"
                  : submitting
                    ? "Submitting..."
                    : "Send Order to Waiter"}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
}
