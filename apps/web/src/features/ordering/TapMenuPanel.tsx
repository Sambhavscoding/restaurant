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
    if (!cart) return;
    setError(null);
    setNotice(null);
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
  }

  const cartCount = cart?.items.reduce((sum, i) => sum + i.quantity, 0) ?? 0;
  const visibleItems = items.filter((item) => {
    if (selectedCategory !== "all" && item.categoryId !== selectedCategory) return false;
    if (dietaryFilter !== "all" && item.dietaryTag !== dietaryFilter) return false;
    return true;
  });

  if (loading && !session) {
    return (
      <div className="card">
        <p>Loading menu...</p>
      </div>
    );
  }

  if (!session && error) {
    return (
      <div className="card" style={{ display: "grid", gap: "0.75rem" }}>
        <p className="badge badge-warn">{error}</p>
        <p style={{ color: "var(--muted)" }}>
          Only the table&apos;s controlling guest can browse and order. Scan the table QR at <code>/join</code> or ask your waiter.
        </p>
      </div>
    );
  }

  return (
    <div style={{ display: "grid", gap: "1rem" }}>
      <ConnectionStatusBanner state={realtimeState} />
      <div className="card" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "0.75rem" }}>
        <div>
          <strong>Table {session?.tableNumber}</strong>{" "}
          <span className="badge badge-ok">Controller</span>
        </div>
        <div style={{ display: "flex", gap: "0.5rem", alignItems: "center", flexWrap: "wrap" }}>
          <select
            value={lang}
            onChange={(e) => setLang(e.target.value as UiLang)}
            style={{ padding: "0.4rem" }}
            aria-label="Language"
          >
            <option value="en">English</option>
            <option value="hi">हिन्दी</option>
            <option value="bn">বাংলা</option>
          </select>
          <Link href="/table/chat" className="btn">
            Ask Menu Chat
          </Link>
          <Link href="/table/cart" className="btn">
            View Cart ({cartCount}) &rarr;
          </Link>
        </div>
      </div>

      {error && <p className="badge badge-warn">{error}</p>}
      {notice && <p className="badge badge-ok">{notice}</p>}

      <div className="card" style={{ display: "grid", gap: "0.6rem" }}>
        <div style={{ display: "flex", flexWrap: "wrap", gap: "0.4rem" }}>
          <button type="button" className="btn" onClick={() => setSelectedCategory("all")}>
            All Categories
          </button>
          {categories.map((c) => (
            <button key={c.id} type="button" className="btn" onClick={() => setSelectedCategory(c.id)}>
              {pickText(lang, c.nameEn, c.nameHi, c.nameBn)}
            </button>
          ))}
        </div>

        <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", alignItems: "center" }}>
          <select
            value={dietaryFilter}
            onChange={(e) => setDietaryFilter(e.target.value as DietaryTag | "all")}
            style={{ padding: "0.4rem" }}
          >
            <option value="all">All Dietary</option>
            <option value="veg">Veg</option>
            <option value="non_veg">Non-Veg</option>
            <option value="jain">Jain</option>
          </select>
          <input
            type="text"
            value={excludeAllergens}
            onChange={(e) => setExcludeAllergens(e.target.value)}
            placeholder="Exclude verified allergens (e.g. dairy, nuts)"
            style={{ padding: "0.4rem", flex: "1 1 220px" }}
          />
        </div>
      </div>

      <div style={{ display: "grid", gap: "0.75rem" }}>
        {visibleItems.length === 0 ? (
          <div className="card">
            <p style={{ color: "var(--muted)" }}>No matching available dishes.</p>
          </div>
        ) : (
          visibleItems.map((item) => (
            <div key={item.id} className="card" style={{ display: "grid", gap: "0.5rem" }}>
              <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: "0.5rem", flexWrap: "wrap" }}>
                <div>
                  <strong>{pickText(lang, item.nameEn, item.nameHi, item.nameBn)}</strong>{" "}
                  <span className="badge">{item.dietaryTag}</span>{" "}
                  <span className="badge">~{item.prepMinutes} min</span>
                  {item.allergenVerified && item.verifiedAllergenTags.length > 0 && (
                    <span className="badge badge-warn" style={{ marginLeft: "0.3rem" }}>
                      Contains: {item.verifiedAllergenTags.join(", ")}
                    </span>
                  )}
                </div>
                <strong>₹{(item.pricePaise / 100).toFixed(0)}</strong>
              </div>

              {(item.descriptionEn || item.descriptionHi || item.descriptionBn) && (
                <p style={{ fontSize: "0.9rem", color: "var(--muted)" }}>
                  {pickText(
                    lang,
                    item.descriptionEn ?? "",
                    item.descriptionHi,
                    item.descriptionBn
                  )}
                </p>
              )}

              <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                <input
                  type="text"
                  value={notesByItem[item.id] ?? ""}
                  onChange={(e) =>
                    setNotesByItem((prev) => ({ ...prev, [item.id]: e.target.value }))
                  }
                  placeholder="Special note (e.g. no onion)"
                  style={{ padding: "0.4rem", flex: "1 1 180px" }}
                />
                <button type="button" className="btn" onClick={() => void handleAdd(item)}>
                  + Add
                </button>
              </div>
            </div>
          ))
        )}
      </div>
    </div>
  );
}
