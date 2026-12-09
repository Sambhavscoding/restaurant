"use client";

import { useCallback, useEffect, useState } from "react";
import { API_PATHS, type MenuItemDto } from "@restaurant/shared";

export function KitchenAllergensPanel() {
  const [items, setItems] = useState<MenuItemDto[]>([]);
  const [tagDrafts, setTagDrafts] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const loadKitchenItems = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(API_PATHS.KITCHEN_MENU_ITEMS, {
        credentials: "include",
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error?.message ?? "Kitchen sign-in required");
      }
      const loaded = data.items as MenuItemDto[];
      setItems(loaded);
      const drafts: Record<string, string> = {};
      for (const item of loaded) {
        drafts[item.id] = item.allergenTags.join(", ");
      }
      setTagDrafts(drafts);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load kitchen items");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadKitchenItems();
  }, [loadKitchenItems]);

  async function handleVerify(itemId: string, verified: boolean) {
    setError(null);
    setNotice(null);
    const allergenTags = (tagDrafts[itemId] ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);

    const res = await fetch(`${API_PATHS.KITCHEN_MENU_ITEMS}/${itemId}/allergens`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "fetch",
      },
      credentials: "include",
      body: JSON.stringify({ allergenTags, verified }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setError(data?.error?.message ?? "Failed to update allergen verification");
      return;
    }
    setNotice(verified ? "Allergen tags verified." : "Marked unverified.");
    await loadKitchenItems();
  }

  async function handleToggleSoldOut(item: MenuItemDto) {
    setError(null);
    setNotice(null);
    const res = await fetch(`${API_PATHS.MENU_ITEMS_AVAILABILITY}/${item.id}/availability`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "fetch",
      },
      credentials: "include",
      body: JSON.stringify({ isAvailable: !item.isAvailable }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setError(data?.error?.message ?? "Failed to toggle availability");
      return;
    }
    await loadKitchenItems();
  }

  return (
    <div style={{ display: "grid", gap: "1rem" }}>
      {error && <p className="badge badge-warn">{error}</p>}
      {notice && <p className="badge badge-ok">{notice}</p>}

      <div className="card">
        <h2>Kitchen Allergen Verification &amp; Availability ({items.length})</h2>
        {loading ? (
          <p>Loading dishes...</p>
        ) : items.length === 0 ? (
          <p style={{ color: "var(--muted)" }}>No active menu items found.</p>
        ) : (
          <ul style={{ listStyle: "none", display: "grid", gap: "0.75rem", marginTop: "0.75rem" }}>
            {items.map((item) => (
              <li
                key={item.id}
                style={{
                  border: "1px solid var(--border)",
                  borderRadius: "8px",
                  padding: "0.75rem",
                  display: "grid",
                  gap: "0.5rem",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
                  <div>
                    <strong>{item.nameEn}</strong>{" "}
                    <span className={`badge ${item.allergenVerified ? "badge-ok" : "badge-warn"}`}>
                      {item.allergenVerified
                        ? `Verified${item.allergenVerifiedByName ? ` by ${item.allergenVerifiedByName}` : ""}`
                        : "Unverified"}
                    </span>{" "}
                    <span className={`badge ${item.isAvailable ? "badge-ok" : "badge-warn"}`}>
                      {item.isAvailable ? "Available" : "Sold Out"}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void handleToggleSoldOut(item)}
                  >
                    {item.isAvailable ? "Mark Sold Out" : "Mark Available"}
                  </button>
                </div>

                <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", alignItems: "center" }}>
                  <input
                    type="text"
                    value={tagDrafts[item.id] ?? ""}
                    onChange={(e) =>
                      setTagDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))
                    }
                    placeholder="Allergen tags (comma-separated, e.g. dairy, nuts)"
                    style={{ padding: "0.45rem", flex: "1 1 240px" }}
                  />
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void handleVerify(item.id, true)}
                  >
                    Verify Allergens
                  </button>
                  {item.allergenVerified && (
                    <button
                      type="button"
                      className="btn"
                      onClick={() => void handleVerify(item.id, false)}
                    >
                      Mark Unverified
                    </button>
                  )}
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
