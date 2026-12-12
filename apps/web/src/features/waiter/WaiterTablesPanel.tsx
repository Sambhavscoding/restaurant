"use client";

import { useCallback, useEffect, useState } from "react";
import { API_PATHS, type WaiterTableSummaryDto } from "@restaurant/shared";
import { ConnectionStatusBanner } from "@/components/ConnectionStatusBanner";
import { useRealtime } from "@/lib/realtime/useRealtime";

export function WaiterTablesPanel() {
  const [summaries, setSummaries] = useState<WaiterTableSummaryDto[]>([]);
  const [moveTargets, setMoveTargets] = useState<Record<string, string>>({});
  const [replaceReasons, setReplaceReasons] = useState<Record<string, string>>({});
  const [disconnectFlags, setDisconnectFlags] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const loadTables = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await fetch(API_PATHS.WAITER_TABLES, {
        credentials: "include",
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error?.message ?? "Waiter sign-in required");
      }
      setSummaries(data.tables as WaiterTableSummaryDto[]);
      setError(null);
    } catch (err) {
      if (!silent) {
        setError(err instanceof Error ? err.message : "Failed to load tables");
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  const realtimeState = useRealtime({
    actorType: "staff",
    onFetchSnapshot: () => loadTables(summaries.length > 0),
    onEvent: (event) => {
      if (event.type === "menu.availability_changed") {
        const nameEn = String(event.payload.nameEn ?? "Menu item");
        const isAvailable = Boolean(event.payload.isAvailable);
        setNotice(
          isAvailable
            ? `Menu item available again: ${nameEn}`
            : `Kitchen marked item SOLD OUT: ${nameEn}`
        );
      }
      void loadTables(true);
    },
  });

  useEffect(() => {
    function handleVisibilityChange() {
      if (document.visibilityState === "visible") {
        void loadTables(true);
      }
    }
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, [loadTables]);

  async function postAction(
    url: string,
    body?: unknown,
    onSuccess?: (data: Record<string, unknown>) => string
  ) {
    setError(null);
    setNotice(null);
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "fetch",
      },
      credentials: "include",
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
    if (!res.ok) {
      const errObj = data?.error as { message?: string } | undefined;
      setError(errObj?.message ?? "Action failed");
      return;
    }
    if (onSuccess) setNotice(onSuccess(data));
    await loadTables(true);
  }

  const emptyTables = summaries.filter((s) => s.table.status === "Empty" && s.table.isActive);
  const lockedSessions = summaries.filter((s) => s.activeSession?.joinLockedAt);

  return (
    <div style={{ display: "grid", gap: "1rem" }}>
      <ConnectionStatusBanner state={realtimeState} />
      {error && <p className="badge badge-warn">{error}</p>}
      {notice && <p className="badge badge-ok">{notice}</p>}

      {lockedSessions.length > 0 && (
        <div className="banner" style={{ display: "grid", gap: "0.5rem" }}>
          <strong>Join Lockout Alerts ({lockedSessions.length})</strong>
          {lockedSessions.map(({ table, activeSession }) => (
            <div
              key={table.id}
              style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}
            >
              <span>
                Table {table.tableNumber}: locked after 15 wrong join attempts.{" "}
                {activeSession?.joinAlertAcknowledgedAt
                  ? `Acknowledged by ${activeSession.joinAlertAcknowledgedByName ?? "staff"}`
                  : "Needs acknowledgement or code replacement."}
              </span>
              {!activeSession?.joinAlertAcknowledgedAt && (
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    void postAction(
                      `${API_PATHS.WAITER_TABLES}/${table.id}/acknowledge-alert`,
                      undefined,
                      () => `Alert acknowledged for Table ${table.tableNumber}.`
                    )
                  }
                >
                  Acknowledge
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      <div className="card">
        <h2>Assigned Tables ({summaries.length})</h2>
        {loading ? (
          <p>Loading tables...</p>
        ) : summaries.length === 0 ? (
          <p style={{ color: "var(--muted)" }}>No active tables assigned to you.</p>
        ) : (
          <ul style={{ listStyle: "none", display: "grid", gap: "0.85rem", marginTop: "0.75rem" }}>
            {summaries.map(({ table, activeSession }) => {
              const waitingForController =
                activeSession &&
                !activeSession.hasController &&
                activeSession.controlClaimExpiresAt !== null &&
                new Date(activeSession.controlClaimExpiresAt).getTime() > Date.now();

              return (
                <li
                  key={table.id}
                  style={{
                    border: "1px solid var(--border)",
                    borderRadius: "8px",
                    padding: "0.85rem",
                    display: "grid",
                    gap: "0.6rem",
                  }}
                >
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "0.5rem" }}>
                    <div>
                      <strong>Table {table.tableNumber}</strong>{" "}
                      <span className={`badge ${table.status === "Empty" ? "badge-ok" : "badge-warn"}`}>
                        {table.status}
                      </span>
                      {activeSession && (
                        <>
                          {" "}
                          <span className="badge badge-ok">
                            Code: {activeSession.joinCode}
                          </span>{" "}
                          <span className={`badge ${activeSession.hasController ? "badge-ok" : "badge-warn"}`}>
                            {activeSession.hasController
                              ? "Controller Active"
                              : waitingForController
                                ? "Waiting for new controller"
                                : "No controller"}
                          </span>
                          {activeSession.allergyHold && (
                            <>
                              {" "}
                              <span className="badge badge-warn">Allergy Hold</span>
                            </>
                          )}
                        </>
                      )}
                    </div>

                    <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                      {table.status === "Empty" && !activeSession && (
                        <button
                          type="button"
                          className="btn"
                          onClick={() =>
                            void postAction(
                              `${API_PATHS.WAITER_TABLES}/${table.id}/open-session`,
                              undefined,
                              () => `Opened session for Table ${table.tableNumber}.`
                            )
                          }
                        >
                          Seat Guests (Open Session)
                        </button>
                      )}

                      {table.status === "Needs cleaning" && (
                        <button
                          type="button"
                          className="btn"
                          onClick={() =>
                            void postAction(
                              `${API_PATHS.WAITER_TABLES}/${table.id}/mark-clean`,
                              undefined,
                              () => `Table ${table.tableNumber} marked Empty.`
                            )
                          }
                        >
                          Mark Clean (Empty)
                        </button>
                      )}

                      {activeSession && (
                        <>
                          {activeSession.allergyHold && (
                            <button
                              type="button"
                              className="btn"
                              onClick={() => {
                                if (
                                  window.confirm(
                                    "Checked with the kitchen and updated the order?"
                                  )
                                ) {
                                  void postAction(
                                    `${API_PATHS.WAITER_TABLES}/${table.id}/clear-allergy-hold`,
                                    undefined,
                                    () => `Allergy hold cleared for Table ${table.tableNumber}.`
                                  );
                                }
                              }}
                            >
                              Clear Allergy Hold
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn"
                            onClick={() =>
                              void postAction(
                                `${API_PATHS.WAITER_TABLES}/${table.id}/transfer-control`,
                                { reason: "Waiter opened 10-min controller transfer" },
                                (d) =>
                                  d.warnLoyaltyChanges
                                    ? `Transfer window opened (10 min) for Table ${table.tableNumber}. Warning: no order placed yet, so loyalty stamps will go to the new controller's phone.`
                                    : `Transfer window opened (10 min) for Table ${table.tableNumber}.`
                              )
                            }
                          >
                            Transfer Control (10m)
                          </button>
                          <button
                            type="button"
                            className="btn"
                            onClick={() =>
                              void postAction(
                                `${API_PATHS.WAITER_TABLES}/${table.id}/disconnect-guests`,
                                { reason: "Waiter revoked controller" },
                                () => `Revoked controller access at Table ${table.tableNumber}.`
                              )
                            }
                          >
                            Revoke Control
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {activeSession && (
                    <div style={{ display: "grid", gap: "0.5rem", paddingTop: "0.4rem", borderTop: "1px dashed var(--border)" }}>
                      <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", alignItems: "center" }}>
                        <input
                          type="text"
                          value={replaceReasons[table.id] ?? ""}
                          onChange={(e) =>
                            setReplaceReasons((prev) => ({ ...prev, [table.id]: e.target.value }))
                          }
                          placeholder="Emergency replace reason (e.g. code exposed)"
                          style={{ padding: "0.4rem", flex: "1 1 200px" }}
                        />
                        <label style={{ display: "flex", alignItems: "center", gap: "0.3rem", fontSize: "0.85rem" }}>
                          <input
                            type="checkbox"
                            checked={Boolean(disconnectFlags[table.id])}
                            onChange={(e) =>
                              setDisconnectFlags((prev) => ({
                                ...prev,
                                [table.id]: e.target.checked,
                              }))
                            }
                          />
                          Revoke current controller
                        </label>
                        <button
                          type="button"
                          className="btn"
                          onClick={() =>
                            void postAction(
                              `${API_PATHS.WAITER_TABLES}/${table.id}/replace-code`,
                              {
                                reason: replaceReasons[table.id] ?? "",
                                disconnectAllGuests: Boolean(disconnectFlags[table.id]),
                              },
                              () => `Replaced join code for Table ${table.tableNumber}.`
                            )
                          }
                        >
                          Replace Code
                        </button>
                      </div>

                      {emptyTables.length > 0 && (
                        <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", alignItems: "center" }}>
                          <select
                            value={moveTargets[table.id] ?? ""}
                            onChange={(e) =>
                              setMoveTargets((prev) => ({ ...prev, [table.id]: e.target.value }))
                            }
                            style={{ padding: "0.4rem" }}
                          >
                            <option value="">Move party to empty table...</option>
                            {emptyTables
                              .filter((e) => e.table.id !== table.id)
                              .map((e) => (
                                <option key={e.table.id} value={e.table.id}>
                                  Table {e.table.tableNumber}
                                </option>
                              ))}
                          </select>
                          <button
                            type="button"
                            className="btn"
                            disabled={!moveTargets[table.id]}
                            onClick={() =>
                              void postAction(
                                `${API_PATHS.WAITER_TABLES}/${table.id}/move`,
                                { destinationTableId: moveTargets[table.id] },
                                () => `Moved party from Table ${table.tableNumber}.`
                              )
                            }
                          >
                            Move Table
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </div>
  );
}
