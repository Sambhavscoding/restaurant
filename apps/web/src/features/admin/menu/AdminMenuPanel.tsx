"use client";

import { apiFetch } from "@/lib/api-fetch";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  API_PATHS,
  type DietaryTag,
  type MenuCategoryDto,
  type MenuItemDto,
} from "@restaurant/shared";
import { CardListSkeleton } from "@/components/Skeletons";
import { AdminMenuImportSection } from "./AdminMenuImportSection";

function splitCsv(raw: string): string[] {
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

export function AdminMenuPanel() {
  const [categories, setCategories] = useState<MenuCategoryDto[]>([]);
  const [items, setItems] = useState<MenuItemDto[]>([]);
  const [selectedCategory, setSelectedCategory] = useState<string>("all");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // Category form state
  const [catNameEn, setCatNameEn] = useState("");
  const [catNameHi, setCatNameHi] = useState("");
  const [catNameBn, setCatNameBn] = useState("");
  const [catSort, setCatSort] = useState("1");

  // Item form state (create or edit)
  const [editingItemId, setEditingItemId] = useState<string | null>(null);
  const [itemCategoryId, setItemCategoryId] = useState("");
  const [nameEn, setNameEn] = useState("");
  const [nameHi, setNameHi] = useState("");
  const [nameBn, setNameBn] = useState("");
  const [descriptionEn, setDescriptionEn] = useState("");
  const [descriptionHi, setDescriptionHi] = useState("");
  const [descriptionBn, setDescriptionBn] = useState("");
  const [priceRupees, setPriceRupees] = useState("250");
  const [prepMinutes, setPrepMinutes] = useState("15");
  const [dietaryTag, setDietaryTag] = useState<DietaryTag>("veg");
  const [allergenCsv, setAllergenCsv] = useState("");
  const [aliasesCsv, setAliasesCsv] = useState("");

  const loadMenu = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch(API_PATHS.ADMIN_MENU_ITEMS, {
        credentials: "include",
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error?.message ?? "Admin sign-in required");
      }
      const cats = data.categories as MenuCategoryDto[];
      setCategories(cats);
      setItems(data.items as MenuItemDto[]);
      if (!itemCategoryId && cats.length > 0) {
        setItemCategoryId(cats[0].id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load menu");
    } finally {
      setLoading(false);
    }
  }, [itemCategoryId]);

  useEffect(() => {
    void loadMenu();
  }, [loadMenu]);

  function resetItemForm() {
    setEditingItemId(null);
    setNameEn("");
    setNameHi("");
    setNameBn("");
    setDescriptionEn("");
    setDescriptionHi("");
    setDescriptionBn("");
    setPriceRupees("250");
    setPrepMinutes("15");
    setDietaryTag("veg");
    setAllergenCsv("");
    setAliasesCsv("");
  }

  function startEditItem(item: MenuItemDto) {
    setEditingItemId(item.id);
    setItemCategoryId(item.categoryId);
    setNameEn(item.nameEn);
    setNameHi(item.nameHi ?? "");
    setNameBn(item.nameBn ?? "");
    setDescriptionEn(item.descriptionEn ?? "");
    setDescriptionHi(item.descriptionHi ?? "");
    setDescriptionBn(item.descriptionBn ?? "");
    setPriceRupees(String(Math.round(item.pricePaise / 100)));
    setPrepMinutes(String(item.prepMinutes));
    setDietaryTag(item.dietaryTag);
    setAllergenCsv(item.allergenTags.join(", "));
    setAliasesCsv(item.searchAliases.join(", "));
  }

  async function handleCreateCategory(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch(API_PATHS.ADMIN_MENU_CATEGORIES, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
        },
        credentials: "include",
        body: JSON.stringify({
          nameEn: catNameEn,
          nameHi: catNameHi || null,
          nameBn: catNameBn || null,
          sortOrder: Number(catSort) || 0,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message ?? "Failed to create category");
      setCatNameEn("");
      setCatNameHi("");
      setCatNameBn("");
      setNotice("Category created.");
      await loadMenu();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Category create failed");
    }
  }

  async function handleSaveItem(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);

    const searchAliases = splitCsv(aliasesCsv);
    if (searchAliases.length > 15) {
      setError("At most 15 Hinglish search aliases are allowed per item.");
      return;
    }
    if (searchAliases.some((a) => a.length > 40)) {
      setError("Each Hinglish search alias must be 40 characters or fewer.");
      return;
    }

    const payload = {
      categoryId: itemCategoryId,
      nameEn,
      nameHi: nameHi || null,
      nameBn: nameBn || null,
      descriptionEn: descriptionEn || null,
      descriptionHi: descriptionHi || null,
      descriptionBn: descriptionBn || null,
      pricePaise: Math.round(Number(priceRupees) * 100),
      prepMinutes: Number(prepMinutes) || 15,
      dietaryTag,
      allergenTags: splitCsv(allergenCsv),
      searchAliases,
    };

    try {
      const url = editingItemId
        ? `${API_PATHS.ADMIN_MENU_ITEMS}/${editingItemId}`
        : API_PATHS.ADMIN_MENU_ITEMS;
      const res = await apiFetch(url, {
        method: editingItemId ? "PATCH" : "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
        },
        credentials: "include",
        body: JSON.stringify(payload),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message ?? "Failed to save item");
      setNotice(
        editingItemId
          ? "Item updated (kitchen allergen verification reset if name, description, or tags changed)."
          : "Item created as Unverified — kitchen staff must verify allergens."
      );
      resetItemForm();
      await loadMenu();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed");
    }
  }

  async function handleToggleSoldOut(item: MenuItemDto) {
    setError(null);
    setNotice(null);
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
      setError(data?.error?.message ?? "Failed to update availability");
      return;
    }
    await loadMenu();
  }

  const filteredItems =
    selectedCategory === "all"
      ? items
      : items.filter((item) => item.categoryId === selectedCategory);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "24px", minWidth: 0 }}>
      {error && <div className="alert alert-error">{error}</div>}
      {notice && <div className="alert alert-success">{notice}</div>}

      <AdminMenuImportSection
        categories={categories}
        existingItems={items}
        onPublished={loadMenu}
      />

      <section className="card" style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
        <h2>Categories ({categories.length})</h2>
        <form
          onSubmit={handleCreateCategory}
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(auto-fit, minmax(150px, 1fr))",
            gap: "10px",
            alignItems: "center",
          }}
        >
          <input
            className="input"
            type="text"
            required
            value={catNameEn}
            onChange={(e) => setCatNameEn(e.target.value)}
            placeholder="Category (English)"
          />
          <input
            className="input"
            type="text"
            value={catNameHi}
            onChange={(e) => setCatNameHi(e.target.value)}
            placeholder="Hindi (optional)"
          />
          <input
            className="input"
            type="text"
            value={catNameBn}
            onChange={(e) => setCatNameBn(e.target.value)}
            placeholder="Bengali (optional)"
          />
          <input
            className="input"
            type="number"
            value={catSort}
            onChange={(e) => setCatSort(e.target.value)}
            placeholder="Sort order"
          />
          <button type="submit" className="btn btn-primary" style={{ height: "44px" }}>
            Add Category
          </button>
        </form>

        <div style={{ display: "flex", flexWrap: "wrap", gap: "8px", paddingTop: "4px" }}>
          <button
            type="button"
            className={`btn btn-sm${selectedCategory === "all" ? " btn-primary" : ""}`}
            onClick={() => setSelectedCategory("all")}
          >
            All ({items.length})
          </button>
          {categories.map((cat) => (
            <button
              key={cat.id}
              type="button"
              className={`btn btn-sm${selectedCategory === cat.id ? " btn-primary" : ""}`}
              onClick={() => setSelectedCategory(cat.id)}
            >
              {cat.nameEn}
            </button>
          ))}
        </div>
      </section>

      <section className="card" style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
        <h2>{editingItemId ? "Edit Menu Item" : "Add Menu Item"}</h2>
        <form onSubmit={handleSaveItem} style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(170px, 1fr))", gap: "10px" }}>
            <select
              className="select"
              required
              value={itemCategoryId}
              onChange={(e) => setItemCategoryId(e.target.value)}
            >
              <option value="" disabled>
                Select category
              </option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.nameEn}
                </option>
              ))}
            </select>
            <select
              className="select"
              value={dietaryTag}
              onChange={(e) => setDietaryTag(e.target.value as DietaryTag)}
            >
              <option value="veg">Veg</option>
              <option value="non_veg">Non-Veg</option>
              <option value="jain">Jain</option>
            </select>
            <input
              className="input"
              type="number"
              min="0"
              required
              value={priceRupees}
              onChange={(e) => setPriceRupees(e.target.value)}
              placeholder="Price (INR)"
            />
            <input
              className="input"
              type="number"
              min="1"
              required
              value={prepMinutes}
              onChange={(e) => setPrepMinutes(e.target.value)}
              placeholder="Prep mins"
            />
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "10px" }}>
            <input
              className="input"
              type="text"
              required
              value={nameEn}
              onChange={(e) => setNameEn(e.target.value)}
              placeholder="Dish name (English)"
            />
            <input
              className="input"
              type="text"
              value={nameHi}
              onChange={(e) => setNameHi(e.target.value)}
              placeholder="Dish name (Hindi)"
            />
            <input
              className="input"
              type="text"
              value={nameBn}
              onChange={(e) => setNameBn(e.target.value)}
              placeholder="Dish name (Bengali)"
            />
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "10px" }}>
            <input
              className="input"
              type="text"
              value={descriptionEn}
              onChange={(e) => setDescriptionEn(e.target.value)}
              placeholder="Description (English)"
            />
            <input
              className="input"
              type="text"
              value={descriptionHi}
              onChange={(e) => setDescriptionHi(e.target.value)}
              placeholder="Description (Hindi)"
            />
            <input
              className="input"
              type="text"
              value={descriptionBn}
              onChange={(e) => setDescriptionBn(e.target.value)}
              placeholder="Description (Bengali)"
            />
          </div>

          <input
            className="input"
            type="text"
            value={aliasesCsv}
            onChange={(e) => setAliasesCsv(e.target.value)}
            placeholder="Hinglish search aliases (comma-separated, max 15, max 40 chars each)"
          />
          <input
            className="input"
            type="text"
            value={allergenCsv}
            onChange={(e) => setAllergenCsv(e.target.value)}
            placeholder="Allergen tags (comma-separated — saved as Unverified until kitchen verifies)"
          />

          <div style={{ display: "flex", gap: "10px", paddingTop: "4px" }}>
            <button type="submit" className="btn btn-primary">
              {editingItemId ? "Save Changes" : "Add Menu Item"}
            </button>
            {editingItemId && (
              <button type="button" className="btn" onClick={resetItemForm}>
                Cancel Edit
              </button>
            )}
          </div>
        </form>
      </section>

      <section className="card" style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h2>Menu Items ({filteredItems.length})</h2>
        </div>
        {loading ? (
          <CardListSkeleton count={3} label="Loading menu..." />
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
            {filteredItems.map((item) => (
              <div
                key={item.id}
                style={{
                  background: "var(--bg)",
                  border: "1px solid var(--border)",
                  borderRadius: "10px",
                  padding: "14px 16px",
                  display: "flex",
                  flexDirection: "column",
                  gap: "8px",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                    <strong style={{ fontSize: "15px" }}>{item.nameEn}</strong>
                    <span className="mono" style={{ fontSize: "13px", fontWeight: 600 }}>
                      ₹{(item.pricePaise / 100).toFixed(0)}
                    </span>
                    <span className="meta">· {item.prepMinutes} min</span>
                    <span className="pill pill-neutral">{item.dietaryTag}</span>
                    <span className={`pill ${item.isAvailable ? "pill-green" : "pill-danger"}`}>
                      {item.isAvailable ? "Available" : "Sold Out"}
                    </span>
                    <span className={`pill ${item.allergenVerified ? "pill-green" : "pill-amber"}`}>
                      {item.allergenVerified ? "Allergens Verified" : "Allergens Unverified"}
                    </span>
                  </div>
                  <div style={{ display: "flex", gap: "8px" }}>
                    <button type="button" className="btn btn-sm" onClick={() => startEditItem(item)}>
                      Edit
                    </button>
                    <button type="button" className="btn btn-sm" onClick={() => void handleToggleSoldOut(item)}>
                      {item.isAvailable ? "Mark Sold Out" : "Mark Available"}
                    </button>
                  </div>
                </div>
                {item.allergenTags.length > 0 && (
                  <div className="meta" style={{ fontSize: "13px" }}>
                    Allergens: {item.allergenTags.join(", ")}
                  </div>
                )}
                {item.searchAliases.length > 0 && (
                  <div className="meta" style={{ fontSize: "13px" }}>
                    Hinglish aliases: {item.searchAliases.join(", ")}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
