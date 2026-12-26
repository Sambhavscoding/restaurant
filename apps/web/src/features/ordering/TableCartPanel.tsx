"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { motion, useReducedMotion } from "motion/react";
import { Bell, BellRing, Check, Minus, Plus } from "lucide-react";
import {
  API_PATHS,
  type OrderDto,
  type TableCartDto,
  type TableCartItemDto,
} from "@restaurant/shared";
import { AllergenStatusBadge } from "@/components/AllergenStatusBadge";
import { ConnectionStatusBanner } from "@/components/ConnectionStatusBanner";
import {
  IconMorph,
  MaskReveal,
  PulseButton,
  SPRING_SNAPPY,
  triggerHaptic,
} from "@/components/motion/primitives";
import { useRealtime } from "@/lib/realtime/useRealtime";
import { apiFetch, isTimeoutError } from "@/lib/api-fetch";

export function TableCartPanel() {
  const prefersReduced = useReducedMotion();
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
  const [waiterConfirmed, setWaiterConfirmed] = useState(false);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [updatingItemId, setUpdatingItemId] = useState<string | null>(null);
  const latestCartRef = useRef<TableCartDto | null>(null);
  const cartQueueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingMutationsRef = useRef(0);
  const lastMutationFailedRef = useRef(false);
  const [pendingMutations, setPendingMutations] = useState(0);

  const applyServerCart = useCallback((next: TableCartDto, force = false) => {
    const current = latestCartRef.current;
    if (!force && current && next.version < current.version) {
      return;
    }
    latestCartRef.current = next;
    setCart(next);
  }, []);

  const enqueueCartMutation = useCallback((task: () => Promise<boolean>) => {
    pendingMutationsRef.current += 1;
    setPendingMutations(pendingMutationsRef.current);
    const wrapped = async () => {
      try {
        const ok = await task();
        if (!ok) {
          lastMutationFailedRef.current = true;
        }
      } finally {
        pendingMutationsRef.current = Math.max(0, pendingMutationsRef.current - 1);
        setPendingMutations(pendingMutationsRef.current);
      }
    };
    const next = cartQueueRef.current.then(wrapped, wrapped);
    cartQueueRef.current = next;
    return next;
  }, []);

  const loadCart = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch(API_PATHS.CART_CURRENT, {
        credentials: "include",
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error?.message ?? "Table controller session required.");
      }
      const loadedCart = data.cart as TableCartDto;
      applyServerCart(loadedCart);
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
      const res = await apiFetch(API_PATHS.SERVICE_REQUESTS_GUEST, {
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
      setWaiterConfirmed(true);
      triggerHaptic(18);
      setNotice("Waiter notified! They will be right with you.");
      setTimeout(() => setWaiterConfirmed(false), 1800);
    } finally {
      setCallingWaiter(false);
    }
  }

  async function handleUpdateQty(item: TableCartItemDto, delta: number) {
    if (!latestCartRef.current) return;
    setUpdatingItemId(item.id);
    setError(null);

    await enqueueCartMutation(async () => {
      const baseCart = latestCartRef.current;
      if (!baseCart) return false;
      const currentItem = baseCart.items.find((ci) => ci.id === item.id);
      if (!currentItem) {
        setUpdatingItemId(null);
        return true;
      }
      const nextQty = currentItem.quantity + delta;

      // Optimistic update with rollback on error
      setCart({
        ...baseCart,
        items:
          nextQty <= 0
            ? baseCart.items.filter((ci) => ci.id !== currentItem.id)
            : baseCart.items.map((ci) =>
                ci.id === currentItem.id ? { ...ci, quantity: nextQty } : ci
              ),
        subtotalPaise: Math.max(0, baseCart.subtotalPaise + delta * currentItem.unitPricePaise),
        estimatedTotalPaise: Math.max(
          0,
          baseCart.estimatedTotalPaise + delta * currentItem.unitPricePaise
        ),
      });

      try {
        const url = `${API_PATHS.CART_ITEMS}/${currentItem.id}`;
        const res =
          nextQty <= 0
            ? await apiFetch(url, {
                method: "DELETE",
                headers: {
                  "Content-Type": "application/json",
                  "X-Requested-With": "fetch",
                },
                credentials: "include",
                body: JSON.stringify({ expectedVersion: baseCart.version }),
              })
            : await apiFetch(url, {
                method: "PATCH",
                headers: {
                  "Content-Type": "application/json",
                  "X-Requested-With": "fetch",
                },
                credentials: "include",
                body: JSON.stringify({
                  quantity: nextQty,
                  expectedVersion: baseCart.version,
                }),
              });

        const data = await res.json().catch(() => ({}));
        if (res.status === 409 && data.latestCart) {
          applyServerCart(data.latestCart as TableCartDto, true);
          setError(data?.error?.message ?? "The cart changed. Review it and try again.");
          return false;
        }
        if (!res.ok) {
          setCart(baseCart);
          setError(data?.error?.message ?? "Could not update cart");
          return false;
        }
        applyServerCart(data.cart as TableCartDto);
        return true;
      } catch {
        setCart(baseCart);
        setError("Network error. Cart reverted.");
        return false;
      } finally {
        setUpdatingItemId(null);
      }
    });
  }

  async function handleSubmitOrder() {
    if (submitting || pendingMutationsRef.current > 0) return;
    lastMutationFailedRef.current = false;
    await cartQueueRef.current;
    if (lastMutationFailedRef.current) {
      lastMutationFailedRef.current = false;
      setError("A cart update failed. Please review your updated cart before sending the order.");
      return;
    }
    const currentCart = latestCartRef.current;
    if (!currentCart || currentCart.items.length === 0) return;
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiFetch(API_PATHS.CART_SUBMIT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
        },
        credentials: "include",
        body: JSON.stringify({
          expectedVersion: currentCart.version,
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
      // Never show success before server confirmation
      setSubmittedOrder(data.order as OrderDto);
      setAllergyText("");
      triggerHaptic([18, 40, 22]);
      setIdempotencyKey(
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `${Date.now()}-${Math.random().toString(36).slice(2)}`
      );
      await loadCart();
    } catch (err) {
      if (isTimeoutError(err)) {
        // Never claim failure after a timeout until we check order status on the server.
        try {
          const checkRes = await apiFetch(API_PATHS.ORDERS_GUEST, {
            credentials: "include",
          });
          if (checkRes.ok) {
            const checkData = (await checkRes.json().catch(() => ({}))) as {
              orders?: OrderDto[];
            };
            const matched = (checkData.orders ?? []).find(
              (o) =>
                currentCart.id &&
                o.cartId === currentCart.id &&
                o.cartVersion === currentCart.version
            );
            if (matched) {
              setSubmittedOrder(matched);
              setAllergyText("");
              setNotice("Your order was received by the kitchen.");
              setIdempotencyKey(
                typeof crypto !== "undefined" && "randomUUID" in crypto
                  ? crypto.randomUUID()
                  : `${Date.now()}-${Math.random().toString(36).slice(2)}`
              );
              await loadCart();
              return;
            }
          }
        } catch {
          // Status check itself failed; keep the same idempotencyKey and do not claim failure.
        }
        setNotice(
          "Request timed out while checking your order status. Tap Submit / Retry to safely check again without creating a duplicate."
        );
        return;
      }
      setError(err instanceof Error ? err.message : "Submit failed");
    } finally {
      setSubmitting(false);
    }
  }

  if (loading && !cart) {
    return (
      <div className="card-compact" style={{ display: "flex", flexDirection: "column", gap: "12px" }} aria-busy="true">
        <div className="skeleton" style={{ width: "45%", height: "20px" }} />
        <div className="skeleton" style={{ width: "100%", height: "72px" }} />
        <div className="skeleton" style={{ width: "100%", height: "48px" }} />
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
      <ConnectionStatusBanner state={realtimeState} />
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
        {cart ? <span className="pill pill-neutral mono">Cart v{cart.version}</span> : <span />}
        {!cart?.allergyHold && (
          <PulseButton
            className="btn btn-sm"
            confirmed={waiterConfirmed}
            disabled={callingWaiter}
            onClick={() => void handleCallWaiter()}
            style={{ minHeight: "44px" }}
          >
            <IconMorph iconKey={waiterConfirmed ? "bell-ring" : "bell"}>
              {waiterConfirmed ? <BellRing size={15} /> : <Bell size={15} />}
            </IconMorph>
            <span>
              {callingWaiter ? "Sending..." : waiterConfirmed ? "Waiter Notified" : "Call Waiter"}
            </span>
          </PulseButton>
        )}
      </div>

      {notice && (
        <div
          className="alert alert-success"
          style={{ justifyContent: "space-between", flexWrap: "wrap", alignItems: "center" }}
        >
          <span>{notice}</span>
          {notice.includes("Retry") && (
            <button
              type="button"
              className="btn btn-sm"
              disabled={submitting}
              onClick={() => void handleSubmitOrder()}
            >
              Retry
            </button>
          )}
        </div>
      )}

      {cart?.allergyHold && (
        <div
          className="alert alert-error"
          role="alert"
          style={{ justifyContent: "space-between", flexWrap: "wrap" }}
        >
          <span>
            <strong>Table Allergy Hold Active:</strong> New orders will be held as Allergy check pending until your waiter confirms with the kitchen.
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
        <MaskReveal direction="up">
          <motion.div
            layoutId={prefersReduced ? undefined : "order-submit-to-status"}
            transition={SPRING_SNAPPY}
            className="card-compact"
            style={{
              background: "var(--primary-soft)",
              borderColor: "var(--primary)",
              display: "flex",
              flexDirection: "column",
              gap: "8px",
            }}
          >
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <span className="pill pill-green">
                <Check size={13} />
                Order Submitted ({submittedOrder.status})
              </span>
              <strong className="mono">₹{(submittedOrder.totalPaise / 100).toFixed(2)}</strong>
            </div>
            <p className="meta mono" style={{ fontSize: "12px", color: "var(--primary-ink)" }}>
              Order #{submittedOrder.id.slice(0, 8)}
            </p>
            {submittedOrder.allergyHold && (
              <div className="alert alert-amber" role="alert" style={{ fontSize: "12px" }}>
                Held for waiter &amp; kitchen allergy check before preparation starts.
              </div>
            )}
            <Link href="/table/orders" className="btn btn-sm" style={{ alignSelf: "flex-start", minHeight: "44px" }}>
              View Live Order Status
            </Link>
          </motion.div>
        </MaskReveal>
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
                        onClick={() => void handleUpdateQty(item, -1)}
                        style={{ minWidth: "48px", minHeight: "48px", padding: 0 }}
                        aria-label={`Decrease ${item.nameEn}`}
                      >
                        <Minus size={16} />
                      </button>
                      <strong
                        data-testid={`cart-qty-${item.menuItemId}`}
                        className="mono"
                        style={{ minWidth: "24px", textAlign: "center" }}
                      >
                        {updatingItemId === item.id ? <span className="spinner" /> : item.quantity}
                      </strong>
                      <button
                        type="button"
                        data-testid={`cart-inc-${item.menuItemId}`}
                        className="btn btn-sm"
                        onClick={() => void handleUpdateQty(item, 1)}
                        style={{ minWidth: "48px", minHeight: "48px", padding: 0 }}
                        aria-label={`Increase ${item.nameEn}`}
                      >
                        <Plus size={16} />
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

              <motion.div
                layoutId={prefersReduced || submittedOrder ? undefined : "order-submit-to-status"}
                transition={SPRING_SNAPPY}
              >
                <PulseButton
                  className="btn btn-primary btn-lg btn-full"
                  disabled={submitting || pendingMutations > 0}
                  onClick={() => void handleSubmitOrder()}
                >
                  {submitting ? (
                    <><span className="spinner" /> Sending...</>
                  ) : pendingMutations > 0 ? (
                    <><span className="spinner" /> Updating cart...</>
                  ) : (
                    "Send Order to Waiter"
                  )}
                </PulseButton>
              </motion.div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
