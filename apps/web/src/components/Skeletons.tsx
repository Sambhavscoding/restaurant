"use client";

export function CardListSkeleton({
  count = 3,
  label = "Loading...",
}: {
  count?: number;
  label?: string;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      aria-label={label}
      style={{ display: "flex", flexDirection: "column", gap: "12px" }}
    >
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className="card-compact"
          style={{ display: "flex", flexDirection: "column", gap: "10px" }}
        >
          <div style={{ display: "flex", justifyContent: "space-between", gap: "12px" }}>
            <div className="skeleton" style={{ height: "18px", width: "35%" }} />
            <div className="skeleton" style={{ height: "22px", width: "22%", borderRadius: "9999px" }} />
          </div>
          <div className="skeleton" style={{ height: "14px", width: "75%" }} />
          <div className="skeleton" style={{ height: "14px", width: "55%" }} />
        </div>
      ))}
    </div>
  );
}

export function GridCardsSkeleton({
  count = 4,
  label = "Loading...",
  minWidth = "220px",
}: {
  count?: number;
  label?: string;
  minWidth?: string;
}) {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-busy="true"
      aria-label={label}
      style={{
        display: "grid",
        gridTemplateColumns: `repeat(auto-fill, minmax(${minWidth}, 1fr))`,
        gap: "12px",
      }}
    >
      {Array.from({ length: count }).map((_, idx) => (
        <div
          key={idx}
          className="card-compact"
          style={{ display: "flex", flexDirection: "column", gap: "10px" }}
        >
          <div className="skeleton" style={{ height: "18px", width: "50%" }} />
          <div className="skeleton" style={{ height: "14px", width: "80%" }} />
          <div className="skeleton" style={{ height: "34px", width: "100%", borderRadius: "8px" }} />
        </div>
      ))}
    </div>
  );
}
