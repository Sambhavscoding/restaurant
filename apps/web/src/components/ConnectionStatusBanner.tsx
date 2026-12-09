"use client";

import type { RealtimeClientState } from "@/lib/realtime/realtime-client";

export interface ConnectionStatusBannerProps {
  state: RealtimeClientState;
}

export function ConnectionStatusBanner({ state }: ConnectionStatusBannerProps) {
  if (state.status === "connected") {
    return null;
  }

  if (state.status === "revoked") {
    return (
      <div
        role="status"
        aria-live="polite"
        style={{
          background: "var(--warn-soft, #ffdad6)",
          border: "1px solid var(--warn, #ba1a1a)",
          color: "#7f1d1d",
          borderRadius: "10px",
          padding: "0.75rem 1rem",
          fontSize: "0.9rem",
          fontWeight: 600,
          marginBottom: "1rem",
        }}
      >
        {state.revokedMessage ?? "Session ended. Please refresh or sign in again."}
      </div>
    );
  }

  const label =
    state.status === "connecting"
      ? "Connecting to live updates…"
      : "Live updates disconnected. Reconnecting automatically (polling every 10s)…";

  return (
    <div
      role="status"
      aria-live="polite"
      style={{
        background: "var(--accent-soft, #fff3cd)",
        border: "1px solid #f59e0b",
        color: "#78350f",
        borderRadius: "10px",
        padding: "0.75rem 1rem",
        fontSize: "0.9rem",
        fontWeight: 600,
        marginBottom: "1rem",
      }}
    >
      {label}
    </div>
  );
}
