"use client";

import { apiFetch } from "@/lib/api-fetch";

import { useCallback, useEffect, useState } from "react";
import { API_PATHS, type MenuItemDto } from "@restaurant/shared";
import { CardListSkeleton } from "@/components/Skeletons";
import { useToast } from "@/components/Toast";

export function KitchenAllergensPanel() {
  const toast = useToast();
  const [items, setItems] = useState<MenuItemDto[]>([]);
  const [tagDrafts, setTagDrafts] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  const loadKitchenItems = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch(API_PATHS.KITCHEN_MENU_ITEMS, {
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
    if (busyKey) return;
    setBusyKey(`verify:${itemId}`);
    setError(null);
    setNotice(null);
    try {
      const allergenTags = (tagDrafts[itemId] ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);

      const res = await apiFetch(`${API_PATHS.KITCHEN_MENU_ITEMS}/${itemId}/allergens`, {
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
        const msg = data?.error?.message ?? "Failed to update allergen verification";
        setError(msg);
        toast.error(msg);
        return;
      }
      const msg = verified ? "Allergen tags verified." : "Marked unverified.";
      setNotice(msg);
      toast.success(msg);
      await loadKitchenItems();
    } finally {
      setBusyKey(null);
    }
  }

  async function handleToggleSoldOut(item: MenuItemDto) {
    if (busyKey) return;
    setBusyKey(`avail:${item.id}`);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch(`${API_PATHS.MENU_ITEMS_AVAILABILITY}/${item.id}/availability`, {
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
        const msg = data?.error?.message ?? "Failed to toggle availability";
        setError(msg);
        toast.error(msg);
        return;
      }
      toast.success(item.isAvailable ? `${item.nameEn} marked sold out.` : `${item.nameEn} back in stock.`);
      await loadKitchenItems();
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
      {error && <div className="alert alert-error">{error}</div>}
      {notice && <div className="alert alert-success">{notice}</div>}

      <section className="card" style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
        <h2>Kitchen Allergen Verification &amp; Availability ({items.length})</h2>
        {loading ? (
          <CardListSkeleton count={3} label="Loading dishes..." />
        ) : items.length === 0 ? (
          <p className="meta">No active menu items found.</p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
            {items.map((item) => (
              <div
                key={item.id}
                style={{
                  background: "var(--bg)",
                  border: "1px solid var(--border)",
                  borderRadius: "10px",
                  padding: "14px 16px",
                  display: "flex",
                  flexDirection: "column",
                  gap: "12px",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                    <strong style={{ fontSize: "15px" }}>{item.nameEn}</strong>
                    <span className={`pill ${item.allergenVerified ? "pill-green" : "pill-amber"}`}>
                      {item.allergenVerified
                        ? `Verified${item.allergenVerifiedByName ? ` by ${item.allergenVerifiedByName}` : ""}`
                        : "Unverified"}
                    </span>
                    <span className={`pill ${item.isAvailable ? "pill-green" : "pill-danger"}`}>
                      {item.isAvailable ? "Available" : "Sold Out"}
                    </span>
                  </div>
                  <button
                    type="button"
                    className={`btn btn-sm${!item.isAvailable ? " btn-primary" : ""}`}
                    disabled={Boolean(busyKey)}
                    onClick={() => void handleToggleSoldOut(item)}
                  >
                    {busyKey === `avail:${item.id}` ? (
                      <><span className="spinner" /> Sending...</>
                    ) : item.isAvailable ? (
                      "Mark Sold Out"
                    ) : (
                      "Mark Available"
                    )}
                  </button>
                </div>

                <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
                  <input
                    className="input"
                    type="text"
                    value={tagDrafts[item.id] ?? ""}
                    onChange={(e) =>
                      setTagDrafts((prev) => ({ ...prev, [item.id]: e.target.value }))
                    }
                    placeholder="Allergen tags (comma-separated, e.g. dairy, nuts)"
                    style={{ flex: "1 1 240px", padding: "8px 12px", fontSize: "14px" }}
                  />
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => void handleVerify(item.id, true)}
                  >
                    Verify Allergens
                  </button>
                  {item.allergenVerified && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void handleVerify(item.id, false)}
                    >
                      Mark Unverified
                    </button>
                  )}
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
