"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  Check,
  Minus,
  Plus,
  ShoppingBag,
  SlidersHorizontal,
} from "lucide-react";
import {
  API_PATHS,
  type DietaryTag,
  type GuestSessionDto,
  type MenuCategoryDto,
  type OrderDto,
  type PublicMenuItemDto,
  type PublicMenuResponse,
  type TableCartDto,
  type TableCartItemDto,
} from "@restaurant/shared";
import { AllergenStatusBadge } from "@/components/AllergenStatusBadge";
import { ConnectionStatusBanner } from "@/components/ConnectionStatusBanner";
import {
  BottomSheet,
  IconMorph,
  MaskReveal,
  PulseButton,
  RubberScrollStrip,
  SPRING_SNAPPY,
  triggerHaptic,
} from "@/components/motion/primitives";
import { useRealtime } from "@/lib/realtime/useRealtime";
import { apiFetch, isTimeoutError } from "@/lib/api-fetch";

type UiLang = "en" | "hi" | "bn";

function pickText(lang: UiLang, en: string, hi: string | null, bn: string | null): string {
  if (lang === "hi" && hi) return hi;
  if (lang === "bn" && bn) return bn;
  return en;
}

export function TapMenuPanel() {
  const prefersReduced = useReducedMotion();
  const [session, setSession] = useState<GuestSessionDto | null>(null);
  const [categories, setCategories] = useState<MenuCategoryDto[]>([]);
  const [items, setItems] = useState<PublicMenuItemDto[]>([]);
  const [cart, setCart] = useState<TableCartDto | null>(null);
  const [lang, setLang] = useState<UiLang>("en");
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const [dietaryFilter, setDietaryFilter] = useState<DietaryTag | "all">("all");
  const [excludeAllergens, setExcludeAllergens] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [notesByItem, setNotesByItem] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [submitNotice, setSubmitNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [addingItemId, setAddingItemId] = useState<string | null>(null);
  const [confirmedItemId, setConfirmedItemId] = useState<string | null>(null);
  const [, setUpdatingCartItemId] = useState<string | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [allergyText, setAllergyText] = useState("");
  const [submittingOrder, setSubmittingOrder] = useState(false);
  const [submittedOrder, setSubmittedOrder] = useState<OrderDto | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState(() =>
    typeof crypto !== "undefined" && "randomUUID" in crypto
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2)}`
  );
  const hasLoadedMenuOnce = useRef(false);
  const confirmTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latestCartRef = useRef<TableCartDto | null>(null);
  const cartQueueRef = useRef<Promise<void>>(Promise.resolve());
  const pendingMutationsRef = useRef(0);
  const lastMutationFailedRef = useRef(false);
  const [pendingMutations, setPendingMutations] = useState(0);

  const applyServerCart = useCallback((next: TableCartDto, force = false) => {
    const current = latestCartRef.current;
    if (!force && current && next.version < current.version) {
      // Ignore stale out-of-order responses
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

  useEffect(() => {
    return () => {
      if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current);
    };
  }, []);

  const flashItemConfirm = useCallback((itemId: string) => {
    setConfirmedItemId(itemId);
    triggerHaptic(16);
    if (confirmTimerRef.current) clearTimeout(confirmTimerRef.current);
    confirmTimerRef.current = setTimeout(() => {
      setConfirmedItemId((prev) => (prev === itemId ? null : prev));
    }, 900);
  }, []);

  const loadAll = useCallback(async () => {
    if (!hasLoadedMenuOnce.current) setLoading(true);
    setError(null);
    try {
      const meRes = await apiFetch(API_PATHS.GUEST_ME, {
        credentials: "include",
        cache: "no-store",
      });
      const meData = await meRes.json();
      if (!meRes.ok) {
        throw new Error(meData?.error?.message ?? "Table controller session required.");
      }
      const guest = meData.guestSession as GuestSessionDto;
      setSession(guest);

      const excludeParam = excludeAllergens.trim()
        ? `&excludeAllergens=${encodeURIComponent(excludeAllergens.trim())}`
        : "";
      const [menuRes, cartRes] = await Promise.all([
        apiFetch(
          `${API_PATHS.MENU_PUBLIC}?restaurantId=${encodeURIComponent(guest.restaurantId)}${excludeParam}`,
          { credentials: "include", cache: "no-store" }
        ),
        apiFetch(API_PATHS.CART_CURRENT, { credentials: "include", cache: "no-store" }),
      ]);

      const menuData = (await menuRes.json()) as PublicMenuResponse;
      if (!menuRes.ok) throw new Error("Failed to load menu");
      setCategories(menuData.categories);
      setItems(menuData.items);
      hasLoadedMenuOnce.current = true;

      const cartData = await cartRes.json();
      if (cartRes.ok) {
        const loadedCart = cartData.cart as TableCartDto;
        applyServerCart(loadedCart);
        return { cartVersion: loadedCart.version };
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load menu");
    } finally {
      setLoading(false);
    }
  }, [excludeAllergens]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const realtimeState = useRealtime({
    actorType: "guest",
    onFetchSnapshot: loadAll,
    onEvent: (event) => {
      if (
        event.type === "cart.updated" ||
        event.type === "table.moved" ||
        event.type === "table.allergy_hold_changed"
      ) {
        void loadAll();
      }
    },
  });

  function getCartItemForMenu(menuItemId: string): TableCartItemDto | undefined {
    return cart?.items.find((ci) => ci.menuItemId === menuItemId);
  }

  async function handleAdd(item: PublicMenuItemDto) {
    if (!latestCartRef.current) return;
    setAddingItemId(item.id);
    setError(null);

    await enqueueCartMutation(async () => {
      const baseCart = latestCartRef.current;
      if (!baseCart) return false;

      // Optimistic update (allowed for cart edits; rolled back on error)
      const existingIdx = baseCart.items.findIndex((ci) => ci.menuItemId === item.id);
      const optimisticItems =
        existingIdx >= 0
          ? baseCart.items.map((ci, idx) =>
              idx === existingIdx ? { ...ci, quantity: ci.quantity + 1 } : ci
            )
          : [
              ...baseCart.items,
              {
                id: `temp-${item.id}`,
                menuItemId: item.id,
                nameEn: item.nameEn,
                unitPricePaise: item.pricePaise,
                quantity: 1,
                notes: notesByItem[item.id] ?? "",
                allergenVerified: item.allergenVerified,
                verifiedAllergenTags: item.verifiedAllergenTags,
              } as TableCartItemDto,
            ];
      setCart({
        ...baseCart,
        items: optimisticItems,
        subtotalPaise: baseCart.subtotalPaise + item.pricePaise,
        estimatedTotalPaise: baseCart.estimatedTotalPaise + item.pricePaise,
      });

      try {
        const res = await apiFetch(API_PATHS.CART_ITEMS, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Requested-With": "fetch",
          },
          credentials: "include",
          body: JSON.stringify({
            menuItemId: item.id,
            quantity: 1,
            notes: notesByItem[item.id] ?? "",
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
          setError(data?.error?.message ?? "Could not add item");
          return false;
        }
        applyServerCart(data.cart as TableCartDto);
        setNotesByItem((prev) => ({ ...prev, [item.id]: "" }));
        flashItemConfirm(item.id);
        return true;
      } catch {
        setCart(baseCart);
        setError("Network error. Could not add item — reverted.");
        return false;
      } finally {
        setAddingItemId(null);
      }
    });
  }

  async function handleUpdateQty(cartItem: TableCartItemDto, delta: number) {
    if (!latestCartRef.current || cartItem.id.startsWith("temp-")) return;
    setUpdatingCartItemId(cartItem.id);
    setError(null);

    await enqueueCartMutation(async () => {
      const baseCart = latestCartRef.current;
      if (!baseCart) return false;
      const currentItem =
        baseCart.items.find((ci) => ci.id === cartItem.id) ??
        baseCart.items.find((ci) => ci.menuItemId === cartItem.menuItemId);
      if (!currentItem) {
        setUpdatingCartItemId(null);
        return true;
      }
      const nextQty = currentItem.quantity + delta;

      // Optimistic update with rollback on error
      const nextItems =
        nextQty <= 0
          ? baseCart.items.filter((ci) => ci.id !== currentItem.id)
          : baseCart.items.map((ci) =>
              ci.id === currentItem.id ? { ...ci, quantity: nextQty } : ci
            );
      setCart({
        ...baseCart,
        items: nextItems,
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
        if (delta > 0) {
          flashItemConfirm(currentItem.menuItemId);
        }
        return true;
      } catch {
        setCart(baseCart);
        setError("Network error. Cart reverted.");
        return false;
      } finally {
        setUpdatingCartItemId(null);
      }
    });
  }

  async function handleSubmitOrderFromSheet() {
    if (submittingOrder || pendingMutationsRef.current > 0) return;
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
    setSubmitNotice(null);
    setSubmittingOrder(true);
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
      await loadAll();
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
              setIdempotencyKey(
                typeof crypto !== "undefined" && "randomUUID" in crypto
                  ? crypto.randomUUID()
                  : `${Date.now()}-${Math.random().toString(36).slice(2)}`
              );
              await loadAll();
              return;
            }
          }
        } catch {
          // Status check itself failed; keep the same idempotencyKey.
        }
        setError(null);
        setSubmitNotice(
          "Request timed out while checking your order status. Tap Retry to safely check again without creating a duplicate."
        );
        return;
      }
      setError(err instanceof Error ? err.message : "Submit failed");
    } finally {
      setSubmittingOrder(false);
    }
  }

  const cartCount = cart?.items.reduce((sum, i) => sum + i.quantity, 0) ?? 0;
  const activeFilterCount =
    (dietaryFilter !== "all" ? 1 : 0) + (excludeAllergens.trim() ? 1 : 0);

  const visibleItems = items.filter((item) => {
    if (selectedCategory !== "all" && item.categoryId !== selectedCategory) return false;
    if (dietaryFilter !== "all" && item.dietaryTag !== dietaryFilter) return false;
    return true;
  });

  if (loading && !session) {
    return (
      <div style={{ display: "flex", flexDirection: "column", gap: "12px" }} aria-busy="true" aria-label="Loading menu">
        <div className="skeleton" style={{ height: "54px", borderRadius: "12px" }} />
        <div style={{ display: "flex", gap: "8px" }}>
          <div className="skeleton" style={{ width: "92px", height: "38px", borderRadius: "9999px" }} />
          <div className="skeleton" style={{ width: "84px", height: "38px", borderRadius: "9999px" }} />
          <div className="skeleton" style={{ width: "98px", height: "38px", borderRadius: "9999px" }} />
        </div>
        {[0, 1, 2].map((i) => (
          <div key={i} className="card-compact" style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", gap: "12px" }}>
              <div className="skeleton" style={{ width: "60%", height: "20px" }} />
              <div className="skeleton" style={{ width: "44px", height: "20px" }} />
            </div>
            <div className="skeleton" style={{ width: "80%", height: "16px" }} />
            <div className="skeleton" style={{ width: "100%", height: "42px" }} />
          </div>
        ))}
      </div>
    );
  }

  if (!session && error) {
    return (
      <div className="card-compact" style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
        <div className="alert alert-error">{error}</div>
        <p className="meta">
          Only the table&apos;s controlling guest can browse and order. Scan the table QR at{" "}
          <Link href="/join" className="mono" style={{ color: "var(--primary)", fontWeight: 600 }}>
            /join
          </Link>{" "}
          or ask your waiter.
        </p>
      </div>
    );
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "16px", paddingBottom: cartCount > 0 ? "68px" : "8px" }}>
      <ConnectionStatusBanner state={realtimeState} />

      <div
        className="card-compact"
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          flexWrap: "wrap",
          gap: "10px",
        }}
      >
        <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
          <strong style={{ fontSize: "15px" }}>Table {session?.tableNumber}</strong>
          <span className="pill pill-green">Controller</span>
        </div>
        <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
          <select
            className="select"
            value={lang}
            onChange={(e) => setLang(e.target.value as UiLang)}
            style={{ width: "auto", minHeight: "40px", padding: "6px 10px", fontSize: "13px" }}
            aria-label="Language"
          >
            <option value="en">English</option>
            <option value="hi">हिन्दी</option>
            <option value="bn">বাংলা</option>
          </select>
          <button
            type="button"
            className={`btn btn-sm${activeFilterCount > 0 ? " btn-primary" : ""}`}
            onClick={() => setFiltersOpen((o) => !o)}
            aria-expanded={filtersOpen}
            style={{ minHeight: "40px" }}
          >
            <SlidersHorizontal size={14} />
            <span>Filters{activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}</span>
          </button>
        </div>
      </div>

      {cart?.allergyHold && (
        <div className="alert alert-error" role="alert">
          <span>
            <strong>Table Allergy Hold Active:</strong> New orders will be held until your waiter confirms with the kitchen.
          </span>
        </div>
      )}

      {error && <div className="alert alert-error" role="alert">{error}</div>}

      <div className="card-compact" style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
        <RubberScrollStrip ariaLabel="Menu categories">
          <button
            type="button"
            className={`btn btn-sm${selectedCategory === "all" ? " btn-primary" : ""}`}
            onClick={() => setSelectedCategory("all")}
            style={{ flexShrink: 0, minHeight: "40px" }}
          >
            All
          </button>
          {categories.map((c) => (
            <button
              key={c.id}
              type="button"
              className={`btn btn-sm${selectedCategory === c.id ? " btn-primary" : ""}`}
              onClick={() => setSelectedCategory(c.id)}
              style={{ flexShrink: 0, minHeight: "40px" }}
            >
              {pickText(lang, c.nameEn, c.nameHi, c.nameBn)}
            </button>
          ))}
        </RubberScrollStrip>

        <AnimatePresence initial={false}>
          {filtersOpen && (
            <motion.div
              initial={{ opacity: 0, y: prefersReduced ? 0 : -4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0 }}
              transition={{ duration: prefersReduced ? 0.1 : 0.16 }}
              style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center", paddingTop: "4px", borderTop: "1px solid var(--border)" }}
            >
              <select
                className="select"
                value={dietaryFilter}
                onChange={(e) => setDietaryFilter(e.target.value as DietaryTag | "all")}
                style={{ width: "auto", minHeight: "44px", padding: "7px 10px", fontSize: "13px" }}
                aria-label="Dietary filter"
              >
                <option value="all">All Dietary</option>
                <option value="veg">Veg</option>
                <option value="non_veg">Non-Veg</option>
                <option value="jain">Jain</option>
              </select>
              <input
                className="input"
                type="text"
                value={excludeAllergens}
                onChange={(e) => setExcludeAllergens(e.target.value)}
                placeholder="Exclude verified allergens (e.g. dairy)"
                style={{ flex: "1 1 180px", minHeight: "44px", padding: "7px 12px", fontSize: "13px" }}
              />
            </motion.div>
          )}
        </AnimatePresence>
      </div>

      {/* Principle 5: Mask reveal ONLY on real entrance (first menu load) */}
      <MaskReveal direction="up">
        <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
          {visibleItems.length === 0 ? (
            <div className="card-compact">
              <p className="meta">No matching available dishes.</p>
            </div>
          ) : (
            visibleItems.map((item) => {
              const cartItem = getCartItemForMenu(item.id);
              const isAdding = addingItemId === item.id;
              const isConfirmed = confirmedItemId === item.id;

              return (
                <article
                  key={item.id}
                  data-testid={`menu-item-${item.id}`}
                  className="card-compact"
                  style={{ display: "flex", flexDirection: "column", gap: "10px" }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "10px" }}>
                    <div style={{ display: "flex", flexDirection: "column", gap: "4px", minWidth: 0 }}>
                      <div style={{ display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" }}>
                        <strong style={{ fontSize: "15px" }}>
                          {pickText(lang, item.nameEn, item.nameHi, item.nameBn)}
                        </strong>
                        <span
                          className={`pill ${
                            item.dietaryTag === "veg"
                              ? "pill-green"
                              : item.dietaryTag === "non_veg"
                                ? "pill-danger"
                                : "pill-amber"
                          }`}
                        >
                          {item.dietaryTag === "non_veg" ? "Non-Veg" : item.dietaryTag}
                        </span>
                        <span className="pill pill-neutral">~{item.prepMinutes} min</span>
                      </div>
                      <div>
                        <AllergenStatusBadge
                          allergenVerified={item.allergenVerified}
                          verifiedAllergenTags={item.verifiedAllergenTags}
                        />
                      </div>
                    </div>
                    <strong className="mono" style={{ fontSize: "15px", flexShrink: 0 }}>
                      ₹{(item.pricePaise / 100).toFixed(0)}
                    </strong>
                  </div>

                  {(item.descriptionEn || item.descriptionHi || item.descriptionBn) && (
                    <p className="meta" style={{ fontSize: "13px" }}>
                      {pickText(
                        lang,
                        item.descriptionEn ?? "",
                        item.descriptionHi,
                        item.descriptionBn
                      )}
                    </p>
                  )}

                  <div style={{ display: "flex", gap: "8px", alignItems: "center" }}>
                    <input
                      className="input"
                      type="text"
                      value={notesByItem[item.id] ?? ""}
                      onChange={(e) =>
                        setNotesByItem((prev) => ({ ...prev, [item.id]: e.target.value }))
                      }
                      placeholder="Note (e.g. no onion)"
                      style={{ flex: 1, minWidth: 0, minHeight: "48px", padding: "8px 12px", fontSize: "13px" }}
                    />

                    {/* Principle 2: Same element grows from "+ Add" into "- 1 +" stepper */}
                    <motion.div
                      layout={!prefersReduced}
                      transition={SPRING_SNAPPY}
                      style={{ flexShrink: 0 }}
                    >
                      {cartItem && cartItem.quantity > 0 ? (
                        <div
                          data-testid={`menu-stepper-${item.id}`}
                          style={{
                            display: "inline-flex",
                            alignItems: "center",
                            borderRadius: "10px",
                            background: "var(--primary)",
                            color: "#ffffff",
                            minHeight: "48px",
                            overflow: "hidden",
                          }}
                        >
                          <button
                            type="button"
                            aria-label={`Remove one ${item.nameEn}`}
                            disabled={cartItem.id.startsWith("temp-")}
                            onClick={() => void handleUpdateQty(cartItem, -1)}
                            style={{
                              width: "40px",
                              height: "48px",
                              background: "transparent",
                              border: "none",
                              color: "#ffffff",
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              cursor: "pointer",
                            }}
                          >
                            <Minus size={16} />
                          </button>
                          <span
                            className="mono"
                            style={{
                              minWidth: "24px",
                              textAlign: "center",
                              fontSize: "14px",
                              fontWeight: 700,
                            }}
                          >
                            {isConfirmed ? (
                              <IconMorph iconKey={`ok-${item.id}`}>
                                <Check size={16} />
                              </IconMorph>
                            ) : (
                              cartItem.quantity
                            )}
                          </span>
                          <button
                            type="button"
                            aria-label={`Add one more ${item.nameEn}`}
                            disabled={cartItem.id.startsWith("temp-")}
                            onClick={() => void handleUpdateQty(cartItem, 1)}
                            style={{
                              width: "40px",
                              height: "48px",
                              background: "transparent",
                              border: "none",
                              color: "#ffffff",
                              display: "inline-flex",
                              alignItems: "center",
                              justifyContent: "center",
                              cursor: "pointer",
                            }}
                          >
                            <Plus size={16} />
                          </button>
                        </div>
                      ) : (
                        <PulseButton
                          data-testid={`menu-add-${item.id}`}
                          className="btn btn-primary"
                          confirmed={isConfirmed}
                          disabled={isAdding}
                          onClick={() => void handleAdd(item)}
                          style={{ minHeight: "48px", minWidth: "92px" }}
                        >
                          {isAdding ? (
                            <><span className="spinner" /> Adding...</>
                          ) : (
                            <>
                              <IconMorph iconKey={isConfirmed ? "check" : "plus"}>
                                {isConfirmed ? <Check size={16} /> : <Plus size={16} />}
                              </IconMorph>
                              <span>{isConfirmed ? "Added" : "Add"}</span>
                            </>
                          )}
                        </PulseButton>
                      )}
                    </motion.div>
                  </div>
                </article>
              );
            })
          )}
        </div>
      </MaskReveal>

      {/* Principle 2, 6, 8: Fixed thumb-zone cart bar that grows into the Cart Sheet */}
      <AnimatePresence>
        {(cartCount > 0 || submittedOrder) && !sheetOpen && (
          <motion.div
            className="floating-cart-bar-wrap"
            initial={{ opacity: 0, y: prefersReduced ? 0 : 18 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: prefersReduced ? 0 : 18 }}
            transition={prefersReduced ? { duration: 0.12 } : SPRING_SNAPPY}
          >
            <motion.button
              type="button"
              className="floating-cart-bar"
              onClick={() => {
                setSheetOpen(true);
              }}
              aria-label="Open cart sheet"
              whileTap={prefersReduced ? undefined : { scale: 0.98 }}
            >
              <span style={{ display: "inline-flex", alignItems: "center", gap: "8px" }}>
                <ShoppingBag size={18} />
                <span>
                  {cartCount > 0
                    ? `${cartCount} item${cartCount === 1 ? "" : "s"} in cart`
                    : `Order #${submittedOrder?.id.slice(0, 8)} sent`}
                </span>
              </span>
              <span className="mono" style={{ fontWeight: 700 }}>
                {cartCount > 0
                  ? `₹${((cart?.estimatedTotalPaise ?? 0) / 100).toFixed(0)} · View`
                  : "View status"}
              </span>
            </motion.button>
          </motion.div>
        )}
      </AnimatePresence>

      {/* Cart Bottom Sheet with dimmed & locked background + rubber-band drag */}
      <BottomSheet
        open={sheetOpen}
        onClose={() => setSheetOpen(false)}
        title={submittedOrder && cartCount === 0 ? "Order Status" : "Your Table Cart"}
        layoutId="cart-bar-to-sheet"
      >
        {submittedOrder && (
          <MaskReveal direction="up">
            <div
              className="card-compact"
              style={{
                background: "var(--primary-soft)",
                borderColor: "var(--primary)",
                display: "flex",
                flexDirection: "column",
                gap: "8px",
              }}
            >
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px" }}>
                <span className="pill pill-green">
                  <Check size={13} />
                  {submittedOrder.status}
                </span>
                <strong className="mono">₹{(submittedOrder.totalPaise / 100).toFixed(2)}</strong>
              </div>
              <p className="meta mono" style={{ fontSize: "12px", color: "var(--primary-ink)" }}>
                Order #{submittedOrder.id.slice(0, 8)} confirmed by server
              </p>
              {submittedOrder.allergyHold && (
                <div className="alert alert-amber" role="alert" style={{ fontSize: "12px" }}>
                  Held for waiter &amp; kitchen allergy check before preparation starts.
                </div>
              )}
              <Link href="/table/orders" className="btn btn-sm" style={{ alignSelf: "flex-start", minHeight: "44px" }}>
                View Live Order Status
              </Link>
            </div>
          </MaskReveal>
        )}

        {cart?.allergyHold && (
          <div className="alert alert-error" role="alert" style={{ fontSize: "13px" }}>
            <strong>Table Allergy Hold Active:</strong> New orders will be held until your waiter confirms with the kitchen.
          </div>
        )}

        {submitNotice && (
          <div
            className="alert alert-success"
            role="status"
            style={{ fontSize: "13px", justifyContent: "space-between", flexWrap: "wrap", alignItems: "center" }}
          >
            <span>{submitNotice}</span>
            <button
              type="button"
              className="btn btn-sm"
              disabled={submittingOrder}
              onClick={() => void handleSubmitOrderFromSheet()}
            >
              Retry
            </button>
          </div>
        )}

        {error && (
          <div
            className="alert alert-error"
            role="alert"
            style={{ fontSize: "13px", justifyContent: "space-between", flexWrap: "wrap", alignItems: "center" }}
          >
            <span>{error}</span>
            <button
              type="button"
              className="btn btn-sm"
              disabled={submittingOrder}
              onClick={() => void handleSubmitOrderFromSheet()}
            >
              Retry
            </button>
          </div>
        )}

        {cart && cart.items.length > 0 ? (
          <>
            <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
              {cart.items.map((ci) => (
                <div
                  key={ci.id}
                  style={{
                    background: "var(--bg)",
                    border: "1px solid var(--border)",
                    borderRadius: "10px",
                    padding: "10px 12px",
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: "10px",
                  }}
                >
                  <div style={{ minWidth: 0 }}>
                    <strong style={{ fontSize: "14px" }}>{ci.nameEn}</strong>
                    <div className="meta mono" style={{ fontSize: "12px" }}>
                      ₹{(ci.unitPricePaise / 100).toFixed(0)} each
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: "6px", flexShrink: 0 }}>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={ci.id.startsWith("temp-")}
                      onClick={() => void handleUpdateQty(ci, -1)}
                      style={{ minWidth: "40px", minHeight: "40px", padding: 0 }}
                      aria-label={`Decrease ${ci.nameEn}`}
                    >
                      <Minus size={14} />
                    </button>
                    <strong className="mono" style={{ minWidth: "20px", textAlign: "center" }}>
                      {ci.quantity}
                    </strong>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={ci.id.startsWith("temp-")}
                      onClick={() => void handleUpdateQty(ci, 1)}
                      style={{ minWidth: "40px", minHeight: "40px", padding: 0 }}
                      aria-label={`Increase ${ci.nameEn}`}
                    >
                      <Plus size={14} />
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <div style={{ borderTop: "1px solid var(--border)", paddingTop: "10px", display: "flex", flexDirection: "column", gap: "4px", fontSize: "14px" }}>
              <div style={{ display: "flex", justifyContent: "space-between", color: "var(--muted)" }}>
                <span>Subtotal</span>
                <span className="mono">₹{(cart.subtotalPaise / 100).toFixed(2)}</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", color: "var(--muted)" }}>
                <span>GST ({(cart.gstRateBps / 100).toFixed(1)}%)</span>
                <span className="mono">₹{(cart.estimatedTaxPaise / 100).toFixed(2)}</span>
              </div>
              <div style={{ display: "flex", justifyContent: "space-between", fontWeight: 700, fontSize: "16px", paddingTop: "4px" }}>
                <span>Estimated Total</span>
                <span className="mono">₹{(cart.estimatedTotalPaise / 100).toFixed(2)}</span>
              </div>
            </div>

            <label className="field">
              <span className="field-label" style={{ fontSize: "13px" }}>
                Any allergies at the table? (optional)
              </span>
              <input
                className="input"
                type="text"
                value={allergyText}
                onChange={(e) => setAllergyText(e.target.value)}
                placeholder="Describe allergies — waiter will confirm"
                style={{ fontSize: "14px", minHeight: "48px" }}
              />
            </label>

            <p className="meta" style={{ fontSize: "12px", fontWeight: 500 }}>
              Once preparation starts, your order cannot be cancelled.
            </p>

            <PulseButton
              className="btn btn-primary btn-lg btn-full"
              disabled={submittingOrder || pendingMutations > 0}
              onClick={() => void handleSubmitOrderFromSheet()}
            >
              {submittingOrder ? (
                <><span className="spinner" /> Sending...</>
              ) : pendingMutations > 0 ? (
                <><span className="spinner" /> Updating cart...</>
              ) : (
                "Send Order to Waiter"
              )}
            </PulseButton>
          </>
        ) : (
          !submittedOrder && <p className="meta">Your cart is empty.</p>
        )}
      </BottomSheet>
    </div>
  );
}
