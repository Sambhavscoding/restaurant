"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { API_PATHS, type KitchenTicketDto } from "@restaurant/shared";
import { ConnectionStatusBanner } from "@/components/ConnectionStatusBanner";
import { useRealtime } from "@/lib/realtime/useRealtime";

function formatCountdown(expectedReadyAt: string, nowMs: number): { text: string; overdue: boolean } {
  const diffSec = Math.round((new Date(expectedReadyAt).getTime() - nowMs) / 1000);
  const abs = Math.abs(diffSec);
  const mins = Math.floor(abs / 60);
  const secs = abs % 60;
  const formatted = `${mins}m ${String(secs).padStart(2, "0")}s`;
  if (diffSec < 0) {
    return { text: `OVERDUE +${formatted}`, overdue: true };
  }
  return { text: `Due in ${formatted}`, overdue: false };
}

export function KitchenShellPanel() {
  const [tickets, setTickets] = useState<KitchenTicketDto[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);

  const loadSnapshot = useCallback(async () => {
    try {
      const res = await fetch(API_PATHS.KITCHEN_TICKETS, {
        credentials: "include",
        cache: "no-store",
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(body?.error?.message ?? "Sign in with a kitchen or admin account to view the live queue.");
        return;
      }
      setTickets((body.tickets ?? []) as KitchenTicketDto[]);
      setError(null);
    } catch {
      setError("Network error while loading kitchen queue.");
    }
  }, []);

  const realtimeState = useRealtime({
    actorType: "staff",
    onFetchSnapshot: loadSnapshot,
    onEvent: (event) => {
      if (event.type === "menu.availability_changed") {
        const nameEn = String(event.payload.nameEn ?? "Menu item");
        const isAvailable = Boolean(event.payload.isAvailable);
        setNotice(
          isAvailable
            ? `Item back in stock: ${nameEn}`
            : `Sold-out alert sent to waiters: ${nameEn}`
        );
      }
      void loadSnapshot();
    },
  });

  useEffect(() => {
    function handleVisibilityChange() {
      if (document.visibilityState === "visible") {
        void loadSnapshot();
      }
    }
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, [loadSnapshot]);

  async function postTicketAction(ticketId: string, action: "start" | "ready" | "acknowledge-cancel") {
    setBusyId(ticketId);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`${API_PATHS.KITCHEN_TICKETS}/${ticketId}/${action}`, {
        method: "POST",
        headers: { "X-Requested-With": "fetch" },
        credentials: "include",
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(body?.error?.message ?? "Ticket update failed.");
        return;
      }
      await loadSnapshot();
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div style={{ display: "grid", gap: "1rem" }}>
      <ConnectionStatusBanner state={realtimeState} />
      <div style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap", alignItems: "center" }}>
        <Link href="/kitchen/allergens" className="btn">
          Allergen Verification &amp; 86 Controls
        </Link>
        <button type="button" className="btn" onClick={() => void loadSnapshot()}>
          Refresh Queue
        </button>
      </div>

      {error && <p className="badge badge-warn">{error}</p>}
      {notice && <p className="badge badge-ok">{notice}</p>}

      <section className="card">
        <h2>Shared Kitchen Queue ({tickets.length})</h2>
        {tickets.length === 0 ? (
          <p style={{ color: "var(--muted)" }}>No active kitchen tickets.</p>
        ) : (
          <ul style={{ listStyle: "none", display: "grid", gap: "0.85rem", marginTop: "0.75rem" }}>
            {tickets.map((ticket) => {
              const countdown =
                ticket.state === "preparing" && ticket.expectedReadyAt
                  ? formatCountdown(ticket.expectedReadyAt, nowMs)
                  : null;
              const isCancelled = ticket.state === "cancelled";

              return (
                <li
                  key={ticket.id}
                  className="card"
                  style={{
                    borderColor: isCancelled ? "var(--warn, #ba1a1a)" : undefined,
                    background: isCancelled ? "var(--warn-soft, #ffdad6)" : undefined,
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: "0.5rem",
                    }}
                  >
                    <div>
                      <strong>Table {ticket.tableNumber}</strong>{" "}
                      <span style={{ color: "var(--muted)", fontSize: "0.85rem" }}>
                        ({new Date(ticket.createdAt).toLocaleTimeString()})
                      </span>
                    </div>
                    <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                      <span className={`badge ${isCancelled ? "badge-warn" : ""}`}>
                        {ticket.state.toUpperCase()}
                      </span>
                      {ticket.isUpdated && <span className="badge">UPDATED</span>}
                      {(ticket.allergyHold || ticket.sessionAllergyHold) && (
                        <span className="badge badge-warn">ALLERGY HOLD</span>
                      )}
                      {countdown && (
                        <span className={`badge ${countdown.overdue ? "badge-warn" : "badge-ok"}`}>
                          {countdown.text}
                        </span>
                      )}
                    </div>
                  </div>

                  {ticket.sessionAllergyHold && (
                    <p
                      role="alert"
                      style={{
                        marginTop: "0.5rem",
                        padding: "0.45rem 0.6rem",
                        borderRadius: "6px",
                        background: "var(--warn-soft, #ffdad6)",
                        color: "var(--warn, #ba1a1a)",
                        fontSize: "0.85rem",
                        fontWeight: 700,
                      }}
                    >
                      {ticket.state === "preparing" || ticket.state === "ready"
                        ? "TABLE ALLERGY HOLD — Do not serve until the waiter confirms."
                        : "TABLE ALLERGY HOLD — Wait for waiter to check with guest and clear hold."}
                    </p>
                  )}

                  {ticket.allergyHold && (
                    <p
                      style={{
                        marginTop: "0.5rem",
                        padding: "0.4rem 0.6rem",
                        borderRadius: "6px",
                        background: "var(--accent-soft, #fff3cd)",
                        fontSize: "0.85rem",
                        fontWeight: 600,
                      }}
                    >
                      Allergy Alert: {ticket.allergyDetails ?? "Waiter-verified allergy order"}
                    </p>
                  )}

                  {isCancelled && (
                    <p style={{ marginTop: "0.5rem", fontWeight: 700, color: "#7f1d1d" }}>
                      CANCELLED BY ADMIN — Do not prepare. Acknowledge to clear from queue.
                    </p>
                  )}

                  <ul style={{ marginTop: "0.6rem", paddingLeft: "1.2rem" }}>
                    {ticket.items.map((item) => (
                      <li key={item.id} style={{ marginBottom: "0.25rem" }}>
                        <strong>
                          {item.quantity}x {item.itemNameSnapshot}
                        </strong>
                        {item.notes && (
                          <span style={{ color: "var(--muted)", marginLeft: "0.5rem" }}>
                            — {item.notes}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>

                  <div style={{ display: "flex", gap: "0.5rem", marginTop: "0.75rem" }}>
                    {ticket.state === "queued" && (
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={busyId === ticket.id || ticket.sessionAllergyHold}
                        onClick={() => void postTicketAction(ticket.id, "start")}
                      >
                        {ticket.sessionAllergyHold ? "Held (Allergy Check)" : "Start Preparing"}
                      </button>
                    )}
                    {ticket.state === "preparing" && (
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={busyId === ticket.id}
                        onClick={() => void postTicketAction(ticket.id, "ready")}
                      >
                        Mark Ready
                      </button>
                    )}
                    {isCancelled && (
                      <button
                        type="button"
                        className="btn"
                        disabled={busyId === ticket.id}
                        onClick={() => void postTicketAction(ticket.id, "acknowledge-cancel")}
                      >
                        Acknowledge Cancel
                      </button>
                    )}
                  </div>
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}
