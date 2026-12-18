import test from "node:test";
import assert from "node:assert/strict";
import type { MenuCategoryDto, PublicMenuItemDto } from "@restaurant/shared";
import {
  clampAddItemQuantity,
  groupAndFilterMenuItems,
} from "./waiter-menu-picker.js";

const CAT_BIRYANI: MenuCategoryDto = {
  id: "cat-1",
  restaurantId: "rest-1",
  nameEn: "Biryani",
  nameHi: null,
  nameBn: null,
  sortOrder: 1,
  isActive: true,
  createdAt: "2026-01-01T00:00:00.000Z",
};

const CAT_SIDES: MenuCategoryDto = {
  id: "cat-2",
  restaurantId: "rest-1",
  nameEn: "Side Dishes",
  nameHi: null,
  nameBn: null,
  sortOrder: 2,
  isActive: true,
  createdAt: "2026-01-01T00:00:00.000Z",
};

const ITEMS: PublicMenuItemDto[] = [
  {
    id: "item-2",
    restaurantId: "rest-1",
    categoryId: "cat-2",
    nameEn: "Mutton Kasha (2Pc.)",
    nameHi: null,
    nameBn: null,
    descriptionEn: null,
    descriptionHi: null,
    descriptionBn: null,
    pricePaise: 13000,
    prepMinutes: 15,
    dietaryTag: "non_veg",
    verifiedAllergenTags: ["mustard"],
    allergenVerified: true,
    searchAliases: ["mutton kosha"],
  },
  {
    id: "item-1",
    restaurantId: "rest-1",
    categoryId: "cat-1",
    nameEn: "Aloo Biryani",
    nameHi: null,
    nameBn: null,
    descriptionEn: null,
    descriptionHi: null,
    descriptionBn: null,
    pricePaise: 7000,
    prepMinutes: 15,
    dietaryTag: "veg",
    verifiedAllergenTags: [],
    allergenVerified: true,
    searchAliases: ["veg biryani"],
  },
];

test("groupAndFilterMenuItems groups by category sortOrder and filters by name/alias", () => {
  const allGroups = groupAndFilterMenuItems([CAT_SIDES, CAT_BIRYANI], ITEMS, "");
  assert.equal(allGroups.length, 2);
  assert.equal(allGroups[0]!.category.nameEn, "Biryani");
  assert.equal(allGroups[1]!.category.nameEn, "Side Dishes");

  const filtered = groupAndFilterMenuItems([CAT_SIDES, CAT_BIRYANI], ITEMS, "kosha");
  assert.equal(filtered.length, 1);
  assert.equal(filtered[0]!.category.nameEn, "Side Dishes");
  assert.equal(filtered[0]!.items[0]!.nameEn, "Mutton Kasha (2Pc.)");
});

test("clampAddItemQuantity clamps values to 1..20", () => {
  assert.equal(clampAddItemQuantity(0), 1);
  assert.equal(clampAddItemQuantity(-5), 1);
  assert.equal(clampAddItemQuantity(Number.NaN), 1);
  assert.equal(clampAddItemQuantity(3.9), 3);
  assert.equal(clampAddItemQuantity(25), 20);
});
