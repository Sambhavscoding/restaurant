"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  API_PATHS,
  type DietaryTag,
  type MenuCategoryDto,
  type MenuItemDto,
} from "@restaurant/shared";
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
      const res = await fetch(API_PATHS.ADMIN_MENU_ITEMS, {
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
      const res = await fetch(API_PATHS.ADMIN_MENU_CATEGORIES, {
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
      const res = await fetch(url, {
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
    <div style={{ display: "grid", gap: "1rem" }}>
      {error && <p className="badge badge-warn">{error}</p>}
      {notice && <p className="badge badge-ok">{notice}</p>}

      <AdminMenuImportSection
        categories={categories}
        existingItems={items}
        onPublished={loadMenu}
      />

      <div className="card">
        <h2>Categories ({categories.length})</h2>
        <form
          onSubmit={handleCreateCategory}
          style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(160px, 1fr))", gap: "0.5rem", marginTop: "0.5rem" }}
        >
          <input
            type="text"
            required
            value={catNameEn}
            onChange={(e) => setCatNameEn(e.target.value)}
            placeholder="Category (English)"
            style={{ padding: "0.5rem" }}
          />
          <input
            type="text"
            value={catNameHi}
            onChange={(e) => setCatNameHi(e.target.value)}
            placeholder="Hindi (optional)"
            style={{ padding: "0.5rem" }}
          />
          <input
            type="text"
            value={catNameBn}
            onChange={(e) => setCatNameBn(e.target.value)}
            placeholder="Bengali (optional)"
            style={{ padding: "0.5rem" }}
          />
          <input
            type="number"
            value={catSort}
            onChange={(e) => setCatSort(e.target.value)}
            placeholder="Sort order"
            style={{ padding: "0.5rem" }}
          />
          <button type="submit" className="btn">
            Add Category
          </button>
        </form>

        <div style={{ display: "flex", flexWrap: "wrap", gap: "0.5rem", marginTop: "0.75rem" }}>
          <button
            type="button"
            className="btn"
            onClick={() => setSelectedCategory("all")}
          >
            All ({items.length})
          </button>
          {categories.map((cat) => (
            <button
              key={cat.id}
              type="button"
              className="btn"
              onClick={() => setSelectedCategory(cat.id)}
            >
              {cat.nameEn}
            </button>
          ))}
        </div>
      </div>

      <div className="card">
        <h2>{editingItemId ? "Edit Menu Item" : "Add Menu Item"}</h2>
        <form onSubmit={handleSaveItem} style={{ display: "grid", gap: "0.6rem", marginTop: "0.5rem" }}>
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "0.5rem" }}>
            <select
              required
              value={itemCategoryId}
              onChange={(e) => setItemCategoryId(e.target.value)}
              style={{ padding: "0.5rem" }}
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
              value={dietaryTag}
              onChange={(e) => setDietaryTag(e.target.value as DietaryTag)}
              style={{ padding: "0.5rem" }}
            >
              <option value="veg">Veg</option>
              <option value="non_veg">Non-Veg</option>
              <option value="jain">Jain</option>
            </select>
            <input
              type="number"
              min="0"
              required
              value={priceRupees}
              onChange={(e) => setPriceRupees(e.target.value)}
              placeholder="Price (INR)"
              style={{ padding: "0.5rem" }}
            />
            <input
              type="number"
              min="1"
              required
              value={prepMinutes}
              onChange={(e) => setPrepMinutes(e.target.value)}
              placeholder="Prep mins"
              style={{ padding: "0.5rem" }}
            />
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "0.5rem" }}>
            <input
              type="text"
              required
              value={nameEn}
              onChange={(e) => setNameEn(e.target.value)}
              placeholder="Dish name (English)"
              style={{ padding: "0.5rem" }}
            />
            <input
              type="text"
              value={nameHi}
              onChange={(e) => setNameHi(e.target.value)}
              placeholder="Dish name (Hindi)"
              style={{ padding: "0.5rem" }}
            />
            <input
              type="text"
              value={nameBn}
              onChange={(e) => setNameBn(e.target.value)}
              placeholder="Dish name (Bengali)"
              style={{ padding: "0.5rem" }}
            />
          </div>

          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))", gap: "0.5rem" }}>
            <input
              type="text"
              value={descriptionEn}
              onChange={(e) => setDescriptionEn(e.target.value)}
              placeholder="Description (English)"
              style={{ padding: "0.5rem" }}
            />
            <input
              type="text"
              value={descriptionHi}
              onChange={(e) => setDescriptionHi(e.target.value)}
              placeholder="Description (Hindi)"
              style={{ padding: "0.5rem" }}
            />
            <input
              type="text"
              value={descriptionBn}
              onChange={(e) => setDescriptionBn(e.target.value)}
              placeholder="Description (Bengali)"
              style={{ padding: "0.5rem" }}
            />
          </div>

          <input
            type="text"
            value={aliasesCsv}
            onChange={(e) => setAliasesCsv(e.target.value)}
            placeholder="Hinglish search aliases (comma-separated, max 15, max 40 chars each)"
            style={{ padding: "0.5rem" }}
          />
          <input
            type="text"
            value={allergenCsv}
            onChange={(e) => setAllergenCsv(e.target.value)}
            placeholder="Allergen tags (comma-separated — saved as Unverified until kitchen verifies)"
            style={{ padding: "0.5rem" }}
          />

          <div style={{ display: "flex", gap: "0.5rem" }}>
            <button type="submit" className="btn">
              {editingItemId ? "Save Changes" : "Add Menu Item"}
            </button>
            {editingItemId && (
              <button type="button" className="btn" onClick={resetItemForm}>
                Cancel Edit
              </button>
            )}
          </div>
        </form>
      </div>

      <div className="card">
        <h2>Menu Items ({filteredItems.length})</h2>
        {loading ? (
          <p>Loading menu...</p>
        ) : (
          <ul style={{ listStyle: "none", display: "grid", gap: "0.75rem", marginTop: "0.75rem" }}>
            {filteredItems.map((item) => (
              <li
                key={item.id}
                style={{
                  border: "1px solid var(--border)",
                  borderRadius: "8px",
                  padding: "0.75rem",
                  display: "grid",
                  gap: "0.4rem",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
                  <div>
                    <strong>{item.nameEn}</strong> — ₹{(item.pricePaise / 100).toFixed(0)} · {item.prepMinutes} min ·{" "}
                    <span className="badge">{item.dietaryTag}</span>{" "}
                    <span className={`badge ${item.isAvailable ? "badge-ok" : "badge-warn"}`}>
                      {item.isAvailable ? "Available" : "Sold Out"}
                    </span>{" "}
                    <span className={`badge ${item.allergenVerified ? "badge-ok" : "badge-warn"}`}>
                      {item.allergenVerified ? "Allergens Verified" : "Allergens Unverified"}
                    </span>
                  </div>
                  <div style={{ display: "flex", gap: "0.5rem" }}>
                    <button type="button" className="btn" onClick={() => startEditItem(item)}>
                      Edit
                    </button>
                    <button type="button" className="btn" onClick={() => void handleToggleSoldOut(item)}>
                      {item.isAvailable ? "Mark Sold Out" : "Mark Available"}
                    </button>
                  </div>
                </div>
                {item.allergenTags.length > 0 && (
                  <div style={{ fontSize: "0.85rem", color: "var(--muted)" }}>
                    Allergens: {item.allergenTags.join(", ")}
                  </div>
                )}
                {item.searchAliases.length > 0 && (
                  <div style={{ fontSize: "0.85rem", color: "var(--muted)" }}>
                    Hinglish aliases: {item.searchAliases.join(", ")}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
