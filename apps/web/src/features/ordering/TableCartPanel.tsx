"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  API_PATHS,
  type OrderDto,
  type TableCartDto,
  type TableCartItemDto,
} from "@restaurant/shared";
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
    if (!cart) return;
    setError(null);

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
      <div className="card">
        <p>Loading cart...</p>
      </div>
    );
  }

  return (
    <div style={{ display: "grid", gap: "1rem" }}>
      <ConnectionStatusBanner state={realtimeState} />
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
        <Link href="/table/menu" className="btn">
          &larr; Back to Menu
        </Link>
        <div style={{ display: "flex", gap: "0.5rem", alignItems: "center" }}>
          <button
            type="button"
            className="btn"
            disabled={callingWaiter}
            onClick={() => void handleCallWaiter()}
          >
            {callingWaiter ? "Calling..." : "Call Waiter"}
          </button>
          {cart && <span className="badge">Cart v{cart.version}</span>}
        </div>
      </div>

      {notice && <p className="badge badge-ok">{notice}</p>}

      {cart?.allergyHold && (
        <div
          className="banner"
          role="alert"
          style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "0.5rem" }}
        >
          <span>
            <strong>Allergy Check Hold Active:</strong> Order submission is paused until your waiter confirms with the kitchen.
          </span>
          <button
            type="button"
            className="btn"
            disabled={callingWaiter}
            onClick={() => void handleCallWaiter()}
          >
            {callingWaiter ? "Calling..." : "Call Waiter"}
          </button>
        </div>
      )}

      {error && (
        <div className="banner" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem" }}>
          <span>{error}</span>
          <button type="button" className="btn" onClick={() => void loadCart()}>
            Reload Cart
          </button>
        </div>
      )}

      {submittedOrder && (
        <div className="card" style={{ display: "grid", gap: "0.4rem" }}>
          <span className="badge badge-ok">Order Submitted ({submittedOrder.status})</span>
          <p>
            Order #{submittedOrder.id.slice(0, 8)} total: ₹{(submittedOrder.totalPaise / 100).toFixed(2)}
          </p>
          {submittedOrder.allergyHold && (
            <p className="badge badge-warn">
              Held for waiter &amp; kitchen allergy check before preparation starts.
            </p>
          )}
        </div>
      )}

      {cart && (
        <div className="card" style={{ display: "grid", gap: "0.75rem" }}>
          <h2>Current Order Batch</h2>
          {cart.items.length === 0 ? (
            <p style={{ color: "var(--muted)" }}>Your cart is empty. Add items from the menu.</p>
          ) : (
            <>
              <ul style={{ listStyle: "none", display: "grid", gap: "0.6rem" }}>
                {cart.items.map((item) => (
                  <li
                    key={item.id}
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
                      <strong>{item.nameEn}</strong> — ₹{(item.unitPricePaise / 100).toFixed(0)} each
                      {item.notes && (
                        <div style={{ fontSize: "0.85rem", color: "var(--muted)" }}>
                          Note: {item.notes}
                        </div>
                      )}
                    </div>
                    <div style={{ display: "flex", gap: "0.4rem", alignItems: "center" }}>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => void handleUpdateQty(item, item.quantity - 1)}
                      >
                        -
                      </button>
                      <strong>{item.quantity}</strong>
                      <button
                        type="button"
                        className="btn"
                        onClick={() => void handleUpdateQty(item, item.quantity + 1)}
                      >
                        +
                      </button>
                    </div>
                  </li>
                ))}
              </ul>

              <div style={{ borderTop: "1px solid var(--border)", paddingTop: "0.65rem", display: "grid", gap: "0.25rem", fontSize: "0.95rem" }}>
                <div>Subtotal: ₹{(cart.subtotalPaise / 100).toFixed(2)}</div>
                <div>
                  GST ({(cart.gstRateBps / 100).toFixed(1)}% — {cart.gstNotice}): ₹
                  {(cart.estimatedTaxPaise / 100).toFixed(2)}
                </div>
                <strong>Estimated Total: ₹{(cart.estimatedTotalPaise / 100).toFixed(2)}</strong>
              </div>

              <label style={{ display: "grid", gap: "0.3rem" }}>
                <span>Does anyone at the table have allergies? (optional)</span>
                <input
                  type="text"
                  value={allergyText}
                  onChange={(e) => setAllergyText(e.target.value)}
                  placeholder="Describe any allergies — waiter will check with kitchen before cooking"
                  style={{ padding: "0.5rem" }}
                />
              </label>

              <p style={{ fontSize: "0.85rem", color: "var(--muted)" }}>
                Once preparation starts, your order cannot be cancelled.
              </p>

              <button
                type="button"
                className="btn"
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
