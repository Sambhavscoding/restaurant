"use client";

interface AllergenStatusBadgeProps {
  allergenVerified: boolean;
  verifiedAllergenTags: string[];
}

export function AllergenStatusBadge({
  allergenVerified,
  verifiedAllergenTags,
}: AllergenStatusBadgeProps) {
  if (!allergenVerified) {
    const label = "Allergen info not confirmed - ask staff";
    return (
      <span
        className="pill pill-amber"
        data-testid="allergen-status-badge"
        data-allergen-status="unverified"
        aria-label={`Allergen status: ${label}`}
      >
        {label}
      </span>
    );
  }

  if (verifiedAllergenTags.length > 0) {
    const label = `Contains: ${verifiedAllergenTags.join(", ")}`;
    return (
      <span
        className="pill pill-amber"
        data-testid="allergen-status-badge"
        data-allergen-status="verified-tags"
        aria-label={`Allergen status: ${label}`}
      >
        {label}
      </span>
    );
  }

  const label = "No listed allergens";
  return (
    <span
      className="pill pill-green"
      data-testid="allergen-status-badge"
      data-allergen-status="verified-none"
      aria-label={`Allergen status: ${label}`}
    >
      {label}
    </span>
  );
}
