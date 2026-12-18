"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import {
  API_PATHS,
  type DietaryTag,
  type GuestSessionDto,
  type MenuCategoryDto,
  type PublicMenuItemDto,
  type PublicMenuResponse,
  type TableCartDto,
} from "@restaurant/shared";
import { AllergenStatusBadge } from "@/components/AllergenStatusBadge";
import { ConnectionStatusBanner } from "@/components/ConnectionStatusBanner";
import { useRealtime } from "@/lib/realtime/useRealtime";

type UiLang = "en" | "hi" | "bn";

function pickText(lang: UiLang, en: string, hi: string | null, bn: string | null): string {
  if (lang === "hi" && hi) return hi;
  if (lang === "bn" && bn) return bn;
  return en;
}

export function TapMenuPanel() {
  const [session, setSession] = useState<GuestSessionDto | null>(null);
  const [categories, setCategories] = useState<MenuCategoryDto[]>([]);
  const [items, setItems] = useState<PublicMenuItemDto[]>([]);
  const [cart, setCart] = useState<TableCartDto | null>(null);
  const [lang, setLang] = useState<UiLang>("en");
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const [dietaryFilter, setDietaryFilter] = useState<DietaryTag | "all">("all");
  const [excludeAllergens, setExcludeAllergens] = useState("");
  const [notesByItem, setNotesByItem] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [addingItemId, setAddingItemId] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const meRes = await fetch(API_PATHS.GUEST_ME, {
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
        fetch(
          `${API_PATHS.MENU_PUBLIC}?restaurantId=${encodeURIComponent(guest.restaurantId)}${excludeParam}`,
          { credentials: "include", cache: "no-store" }
        ),
        fetch(API_PATHS.CART_CURRENT, { credentials: "include", cache: "no-store" }),
      ]);

      const menuData = (await menuRes.json()) as PublicMenuResponse;
      if (!menuRes.ok) throw new Error("Failed to load menu");
      setCategories(menuData.categories);
      setItems(menuData.items);

      const cartData = await cartRes.json();
      if (cartRes.ok) {
        const loadedCart = cartData.cart as TableCartDto;
        setCart(loadedCart);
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
      if (event.type === "cart.updated" || event.type === "table.moved") {
        void loadAll();
      }
    },
  });

  async function handleAdd(item: PublicMenuItemDto) {
    if (!cart || addingItemId) return;
    setAddingItemId(item.id);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(API_PATHS.CART_ITEMS, {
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
        setError(data?.error?.message ?? "Could not add item");
        return;
      }
      setCart(data.cart as TableCartDto);
      setNotesByItem((prev) => ({ ...prev, [item.id]: "" }));
      setNotice(`Added ${pickText(lang, item.nameEn, item.nameHi, item.nameBn)} to cart.`);
    } finally {
      setAddingItemId(null);
    }
  }

  const cartCount = cart?.items.reduce((sum, i) => sum + i.quantity, 0) ?? 0;
  const visibleItems = items.filter((item) => {
    if (selectedCategory !== "all" && item.categoryId !== selectedCategory) return false;
    if (dietaryFilter !== "all" && item.dietaryTag !== dietaryFilter) return false;
    return true;
  });

  if (loading && !session) {
    return (
      <div className="card-compact">
        <p className="meta">Loading menu...</p>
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
    <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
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
        <div style={{ display: "flex", gap: "8px", alignItems: "center", flexWrap: "wrap" }}>
          <select
            className="select"
            value={lang}
            onChange={(e) => setLang(e.target.value as UiLang)}
            style={{ width: "auto", padding: "6px 10px", fontSize: "13px" }}
            aria-label="Language"
          >
            <option value="en">English</option>
            <option value="hi">हिन्दी</option>
            <option value="bn">বাংলা</option>
          </select>
          <Link href="/table/cart" className="btn btn-primary btn-sm">
            Cart ({cartCount})
          </Link>
        </div>
      </div>

      {error && <div className="alert alert-error">{error}</div>}
      {notice && <div className="alert alert-success">{notice}</div>}

      <div className="card-compact" style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
        <div style={{ display: "flex", gap: "6px", overflowX: "auto", paddingBottom: "2px" }}>
          <button
            type="button"
            className={`btn btn-sm${selectedCategory === "all" ? " btn-primary" : ""}`}
            onClick={() => setSelectedCategory("all")}
            style={{ flexShrink: 0 }}
          >
            All Categories
          </button>
          {categories.map((c) => (
            <button
              key={c.id}
              type="button"
              className={`btn btn-sm${selectedCategory === c.id ? " btn-primary" : ""}`}
              onClick={() => setSelectedCategory(c.id)}
              style={{ flexShrink: 0 }}
            >
              {pickText(lang, c.nameEn, c.nameHi, c.nameBn)}
            </button>
          ))}
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center" }}>
          <select
            className="select"
            value={dietaryFilter}
            onChange={(e) => setDietaryFilter(e.target.value as DietaryTag | "all")}
            style={{ width: "auto", padding: "7px 10px", fontSize: "13px" }}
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
            placeholder="Exclude verified allergens (e.g. dairy, nuts)"
            style={{ flex: "1 1 200px", padding: "7px 12px", fontSize: "13px" }}
          />
        </div>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
        {visibleItems.length === 0 ? (
          <div className="card-compact">
            <p className="meta">No matching available dishes.</p>
          </div>
        ) : (
          visibleItems.map((item) => (
            <article
              key={item.id}
              data-testid={`menu-item-${item.id}`}
              className="card-compact"
              style={{ display: "flex", flexDirection: "column", gap: "10px" }}
            >
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "10px" }}>
                <div style={{ display: "flex", flexDirection: "column", gap: "4px" }}>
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

              <div style={{ display: "flex", gap: "8px" }}>
                <input
                  className="input"
                  type="text"
                  value={notesByItem[item.id] ?? ""}
                  onChange={(e) =>
                    setNotesByItem((prev) => ({ ...prev, [item.id]: e.target.value }))
                  }
                  placeholder="Special note (e.g. no onion)"
                  style={{ flex: 1, padding: "7px 12px", fontSize: "13px" }}
                />
                <button
                  type="button"
                  data-testid={`menu-add-${item.id}`}
                  className="btn btn-primary btn-sm"
                  disabled={addingItemId === item.id}
                  onClick={() => void handleAdd(item)}
                >
                  {addingItemId === item.id ? (
                    <><span className="spinner" /> Adding...</>
                  ) : (
                    "+ Add"
                  )}
                </button>
              </div>
            </article>
          ))
        )}
      </div>
    </div>
  );
}
