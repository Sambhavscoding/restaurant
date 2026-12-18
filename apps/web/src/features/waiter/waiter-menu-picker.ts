import type { MenuCategoryDto, PublicMenuItemDto } from "@restaurant/shared";

export const MAX_WAITER_ADD_QUANTITY = 20;

export interface MenuCategoryGroup {
  category: MenuCategoryDto;
  items: PublicMenuItemDto[];
}

export function clampAddItemQuantity(raw: number): number {
  if (!Number.isFinite(raw)) return 1;
  return Math.max(1, Math.min(MAX_WAITER_ADD_QUANTITY, Math.trunc(raw)));
}

/**
 * Filters available menu items by dish name or alias and groups them by
 * category sort order, omitting categories with no matching dishes.
 */
export function groupAndFilterMenuItems(
  categories: MenuCategoryDto[],
  items: PublicMenuItemDto[],
  searchQuery: string
): MenuCategoryGroup[] {
  const q = searchQuery.trim().toLowerCase();
  const matching = q
    ? items.filter(
        (item) =>
          item.nameEn.toLowerCase().includes(q) ||
          item.searchAliases.some((a) => a.toLowerCase().includes(q))
      )
    : items;

  const byCategory = new Map<string, PublicMenuItemDto[]>();
  for (const item of matching) {
    const list = byCategory.get(item.categoryId);
    if (list) {
      list.push(item);
    } else {
      byCategory.set(item.categoryId, [item]);
    }
  }

  const sortedCategories = [...categories].sort(
    (a, b) => a.sortOrder - b.sortOrder || a.nameEn.localeCompare(b.nameEn)
  );

  const groups: MenuCategoryGroup[] = [];
  for (const category of sortedCategories) {
    const catItems = byCategory.get(category.id);
    if (catItems && catItems.length > 0) {
      groups.push({ category, items: catItems });
    }
  }
  return groups;
}
