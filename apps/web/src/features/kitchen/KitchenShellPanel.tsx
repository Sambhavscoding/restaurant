"use client";

import { apiFetch } from "@/lib/api-fetch";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { API_PATHS, type KitchenTicketDto } from "@restaurant/shared";
import { ConnectionStatusBanner } from "@/components/ConnectionStatusBanner";
import { GridCardsSkeleton } from "@/components/Skeletons";
import { useToast } from "@/components/Toast";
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
  const toast = useToast();
  const [tickets, setTickets] = useState<KitchenTicketDto[]>([]);
  const [loading, setLoading] = useState(true);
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
      const res = await apiFetch(API_PATHS.KITCHEN_TICKETS, {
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
    } finally {
      setLoading(false);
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
    void loadSnapshot();
  }, [loadSnapshot]);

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
      const res = await apiFetch(`${API_PATHS.KITCHEN_TICKETS}/${ticketId}/${action}`, {
        method: "POST",
        headers: { "X-Requested-With": "fetch" },
        credentials: "include",
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = body?.error?.message ?? "Ticket update failed.";
        setError(msg);
        toast.error(msg);
        return;
      }
      toast.success(
        action === "start"
          ? "Ticket started."
          : action === "ready"
            ? "Ticket marked ready."
            : "Cancellation acknowledged."
      );
      await loadSnapshot();
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
      <ConnectionStatusBanner state={realtimeState} />
      <div style={{ display: "flex", gap: "10px", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" }}>
        <span className="pill pill-neutral">Active Tickets: {tickets.length}</span>
        <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
          <Link href="/kitchen/allergens" className="btn btn-sm">
            Allergen Verification &amp; 86 Controls
          </Link>
          <button type="button" className="btn btn-sm" onClick={() => void loadSnapshot()}>
            Refresh Queue
          </button>
        </div>
      </div>

      {error && <div className="alert alert-error">{error}</div>}
      {notice && <div className="alert alert-success">{notice}</div>}

      <section className="card" style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
        <h2>Shared Kitchen Queue ({tickets.length})</h2>
        {loading ? (
          <GridCardsSkeleton count={3} minWidth="290px" label="Loading kitchen queue..." />
        ) : tickets.length === 0 ? (
          <p className="meta">No active kitchen tickets.</p>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(290px, 1fr))", gap: "16px" }}>
            {tickets.map((ticket) => {
              const countdown =
                ticket.state === "preparing" && ticket.expectedReadyAt
                  ? formatCountdown(ticket.expectedReadyAt, nowMs)
                  : null;
              const isCancelled = ticket.state === "cancelled";

              return (
                <article
                  key={ticket.id}
                  className={
                    isCancelled
                      ? "staff-highlight-urgent"
                      : ticket.state === "queued"
                        ? "staff-highlight-pending"
                        : undefined
                  }
                  style={{
                    background: isCancelled ? "var(--warn-soft)" : "var(--bg)",
                    border: `1px solid ${isCancelled ? "var(--warn)" : "var(--border)"}`,
                    borderRadius: "10px",
                    padding: "16px",
                    display: "flex",
                    flexDirection: "column",
                    gap: "12px",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "flex-start",
                      flexWrap: "wrap",
                      gap: "8px",
                    }}
                  >
                    <div>
                      <strong style={{ fontSize: "16px" }}>Table {ticket.tableNumber}</strong>
                      <div className="mono meta" style={{ fontSize: "12px" }}>
                        {new Date(ticket.createdAt).toLocaleTimeString()}
                      </div>
                    </div>
                    <div style={{ display: "flex", gap: "6px", flexWrap: "wrap" }}>
                      <span className={`pill ${isCancelled ? "pill-danger" : ticket.state === "ready" ? "pill-green" : "pill-amber"}`}>
                        {ticket.state.toUpperCase()}
                      </span>
                      {ticket.isUpdated && <span className="pill pill-neutral">UPDATED</span>}
                      {(ticket.allergyHold || ticket.sessionAllergyHold) && (
                        <span className="pill pill-danger">ALLERGY HOLD</span>
                      )}
                      {countdown && (
                        <span className={`pill ${countdown.overdue ? "pill-danger" : "pill-green"}`}>
                          {countdown.text}
                        </span>
                      )}
                    </div>
                  </div>

                  {ticket.sessionAllergyHold && (
                    <div className="alert alert-error" role="alert" style={{ fontWeight: 700, fontSize: "12px" }}>
                      {ticket.state === "preparing" || ticket.state === "ready"
                        ? "TABLE ALLERGY HOLD — Do not serve until the waiter confirms."
                        : "TABLE ALLERGY HOLD — Wait for waiter to check with guest and clear hold."}
                    </div>
                  )}

                  {ticket.allergyHold && (
                    <div className="alert alert-amber" style={{ fontWeight: 600, fontSize: "12px" }}>
                      Allergy Alert: {ticket.allergyDetails ?? "Waiter-verified allergy order"}
                    </div>
                  )}

                  {isCancelled && (
                    <div className="alert alert-error" style={{ fontWeight: 700, fontSize: "12px" }}>
                      CANCELLED BY ADMIN — Do not prepare. Acknowledge to clear from queue.
                    </div>
                  )}

                  <ul style={{ paddingLeft: "18px", fontSize: "14px", display: "flex", flexDirection: "column", gap: "4px" }}>
                    {ticket.items.map((item) => (
                      <li key={item.id}>
                        <strong>
                          {item.quantity}x {item.itemNameSnapshot}
                        </strong>
                        {item.notes && (
                          <span className="meta" style={{ marginLeft: "6px" }}>
                            — {item.notes}
                          </span>
                        )}
                      </li>
                    ))}
                  </ul>

                  <div style={{ display: "flex", gap: "8px", marginTop: "auto", paddingTop: "4px" }}>
                    {ticket.state === "queued" && (
                      <button
                        type="button"
                        className="btn btn-primary btn-full btn-lg"
                        disabled={busyId === ticket.id || ticket.sessionAllergyHold}
                        onClick={() => void postTicketAction(ticket.id, "start")}
                      >
                        {busyId === ticket.id ? (
                          <><span className="spinner" /> Sending...</>
                        ) : ticket.sessionAllergyHold ? (
                          "Held (Allergy Check)"
                        ) : (
                          "Start Preparing"
                        )}
                      </button>
                    )}
                    {ticket.state === "preparing" && (
                      <button
                        type="button"
                        className="btn btn-primary btn-full btn-lg"
                        disabled={busyId === ticket.id}
                        onClick={() => void postTicketAction(ticket.id, "ready")}
                      >
                        {busyId === ticket.id ? (
                          <><span className="spinner" /> Sending...</>
                        ) : (
                          "Mark Ready"
                        )}
                      </button>
                    )}
                    {isCancelled && (
                      <button
                        type="button"
                        className="btn btn-danger btn-full btn-lg"
                        disabled={busyId === ticket.id}
                        onClick={() => void postTicketAction(ticket.id, "acknowledge-cancel")}
                      >
                        {busyId === ticket.id ? (
                          <><span className="spinner" /> Sending...</>
                        ) : (
                          "Acknowledge Cancel"
                        )}
                      </button>
                    )}
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>
    </div>
  );
}
