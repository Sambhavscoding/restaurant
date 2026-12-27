"use client";

import { apiFetch } from "@/lib/api-fetch";

import { useCallback, useEffect, useState } from "react";
import { API_PATHS, type WaiterTableSummaryDto } from "@restaurant/shared";
import { ConnectionStatusBanner } from "@/components/ConnectionStatusBanner";
import { CardListSkeleton } from "@/components/Skeletons";
import { useToast } from "@/components/Toast";
import { useRealtime } from "@/lib/realtime/useRealtime";

export function WaiterTablesPanel() {
  const toast = useToast();
  const [summaries, setSummaries] = useState<WaiterTableSummaryDto[]>([]);
  const [moveTargets, setMoveTargets] = useState<Record<string, string>>({});
  const [replaceReasons, setReplaceReasons] = useState<Record<string, string>>({});
  const [disconnectFlags, setDisconnectFlags] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [updatedCodeTableId, setUpdatedCodeTableId] = useState<string | null>(null);

  const loadTables = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await apiFetch(API_PATHS.WAITER_TABLES, {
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
    void loadTables(false);
  }, [loadTables]);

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
    actionKey: string,
    url: string,
    body?: unknown,
    onSuccess?: (data: Record<string, unknown>) => string
  ) {
    if (pendingAction) return;
    setPendingAction(actionKey);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch(url, {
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
        const errMsg = errObj?.message ?? "Action failed";
        setError(errMsg);
        toast.error(errMsg);
        return;
      }
      if (onSuccess) {
        const msg = onSuccess(data);
        setNotice(msg);
        toast.success(msg);
      }
      await loadTables(true);
    } finally {
      setPendingAction(null);
    }
  }

  const emptyTables = summaries.filter((s) => s.table.status === "Empty" && s.table.isActive);
  const lockedSessions = summaries.filter((s) => s.activeSession?.joinLockedAt);

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
      <ConnectionStatusBanner state={realtimeState} />
      {error && <div className="alert alert-error">{error}</div>}
      {notice && <div className="alert alert-success">{notice}</div>}

      {lockedSessions.length > 0 && (
        <div
          className="alert alert-amber staff-highlight-urgent"
          role="alert"
          style={{ flexDirection: "column", alignItems: "stretch", gap: "10px" }}
        >
          <strong>Join Lockout Alerts ({lockedSessions.length})</strong>
          {lockedSessions.map(({ table, activeSession }) => (
            <div
              key={table.id}
              style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}
            >
              <span style={{ fontSize: "13px" }}>
                Table {table.tableNumber}: locked after 15 wrong join attempts.{" "}
                {activeSession?.joinAlertAcknowledgedAt
                  ? `Acknowledged by ${activeSession.joinAlertAcknowledgedByName ?? "staff"}`
                  : "Needs acknowledgement or code replacement."}
              </span>
              {!activeSession?.joinAlertAcknowledgedAt && (
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={Boolean(pendingAction)}
                  onClick={() =>
                    void postAction(
                      `${table.id}:ack`,
                      `${API_PATHS.WAITER_TABLES}/${table.id}/acknowledge-alert`,
                      undefined,
                      () => `Alert acknowledged for Table ${table.tableNumber}.`
                    )
                  }
                >
                  {pendingAction === `${table.id}:ack` ? (
                    <><span className="spinner" /> Acknowledging...</>
                  ) : (
                    "Acknowledge"
                  )}
                </button>
              )}
            </div>
          ))}
        </div>
      )}

      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
        <h2 style={{ fontSize: "16px", fontWeight: 700 }}>Assigned Tables ({summaries.length})</h2>
      </div>

      {loading ? (
        <CardListSkeleton count={3} label="Loading tables..." />
      ) : summaries.length === 0 ? (
        <div className="card-compact"><p className="meta">No active tables assigned to you.</p></div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
          {summaries.map(({ table, activeSession }) => {
            const waitingForController =
              activeSession &&
              !activeSession.hasController &&
              activeSession.controlClaimExpiresAt !== null &&
              new Date(activeSession.controlClaimExpiresAt).getTime() > Date.now();

            return (
              <article
                key={table.id}
                className="card-compact"
                style={{ display: "flex", flexDirection: "column", gap: "12px" }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                    <strong style={{ fontSize: "16px" }}>Table {table.tableNumber}</strong>
                    <span className={`pill ${table.status === "Empty" ? "pill-green" : table.status === "Needs cleaning" ? "pill-amber" : "pill-neutral"}`}>
                      {table.status}
                    </span>
                    {activeSession && (
                      <>
                        <span
                          className={`pill pill-green mono${
                            pendingAction === `${table.id}:replace-code` ||
                            updatedCodeTableId === table.id
                              ? " pill-updating"
                              : ""
                          }`}
                        >
                          {pendingAction === `${table.id}:replace-code` ? (
                            <><span className="spinner" /> Changing code...</>
                          ) : (
                            `Code: ${activeSession.joinCode}`
                          )}
                        </span>
                        <span className={`pill ${activeSession.hasController ? "pill-green" : "pill-amber"}`}>
                          {activeSession.hasController
                            ? "Controller Active"
                            : waitingForController
                              ? "Waiting for controller"
                              : "No controller"}
                        </span>
                        {activeSession.allergyHold && (
                          <span className="pill pill-danger">Allergy Hold</span>
                        )}
                      </>
                    )}
                  </div>

                  <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                    {table.status === "Empty" && !activeSession && (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={Boolean(pendingAction)}
                        onClick={() =>
                          void postAction(
                            `${table.id}:open`,
                            `${API_PATHS.WAITER_TABLES}/${table.id}/open-session`,
                            undefined,
                            () => `Opened session for Table ${table.tableNumber}.`
                          )
                        }
                      >
                        {pendingAction === `${table.id}:open` ? (
                          <><span className="spinner" /> Opening...</>
                        ) : (
                          "Seat Guests (Open Session)"
                        )}
                      </button>
                    )}

                    {table.status === "Needs cleaning" && (
                      <button
                        type="button"
                        className="btn btn-primary btn-sm"
                        disabled={Boolean(pendingAction)}
                        onClick={() =>
                          void postAction(
                            `${table.id}:clean`,
                            `${API_PATHS.WAITER_TABLES}/${table.id}/mark-clean`,
                            undefined,
                            () => `Table ${table.tableNumber} marked Empty.`
                          )
                        }
                      >
                        {pendingAction === `${table.id}:clean` ? (
                          <><span className="spinner" /> Marking...</>
                        ) : (
                          "Mark Clean (Empty)"
                        )}
                      </button>
                    )}

                    {activeSession && (
                      <>
                        {activeSession.allergyHold && (
                          <button
                            type="button"
                            className="btn btn-danger btn-sm"
                            disabled={Boolean(pendingAction)}
                            onClick={() => {
                              if (
                                window.confirm(
                                  "Checked with the kitchen and updated the order?"
                                )
                              ) {
                                void postAction(
                                  `${table.id}:allergy`,
                                  `${API_PATHS.WAITER_TABLES}/${table.id}/clear-allergy-hold`,
                                  undefined,
                                  () => `Allergy hold cleared for Table ${table.tableNumber}.`
                                );
                              }
                            }}
                          >
                            {pendingAction === `${table.id}:allergy` ? (
                              <><span className="spinner" /> Clearing...</>
                            ) : (
                              "Clear Allergy Hold"
                            )}
                          </button>
                        )}
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={Boolean(pendingAction)}
                          onClick={() =>
                            void postAction(
                              `${table.id}:transfer`,
                              `${API_PATHS.WAITER_TABLES}/${table.id}/transfer-control`,
                              { reason: "Waiter opened 10-min controller transfer" },
                              (d) =>
                                d.warnLoyaltyChanges
                                  ? `Transfer window opened (10 min) for Table ${table.tableNumber}. Warning: no order placed yet, so loyalty stamps will go to the new controller's phone.`
                                  : `Transfer window opened (10 min) for Table ${table.tableNumber}.`
                            )
                          }
                        >
                          {pendingAction === `${table.id}:transfer` ? (
                            <><span className="spinner" /> Opening...</>
                          ) : (
                            "Transfer Control (10m)"
                          )}
                        </button>
                        <button
                          type="button"
                          className="btn btn-sm"
                          disabled={Boolean(pendingAction)}
                          onClick={() =>
                            void postAction(
                              `${table.id}:revoke`,
                              `${API_PATHS.WAITER_TABLES}/${table.id}/disconnect-guests`,
                              { reason: "Waiter revoked controller" },
                              () => `Revoked controller access at Table ${table.tableNumber}.`
                            )
                          }
                        >
                          {pendingAction === `${table.id}:revoke` ? (
                            <><span className="spinner" /> Revoking...</>
                          ) : (
                            "Revoke Control"
                          )}
                        </button>
                      </>
                    )}
                  </div>
                </div>

                {activeSession && (
                  <div style={{ display: "flex", flexDirection: "column", gap: "10px", paddingTop: "10px", borderTop: "1px solid var(--border)" }}>
                    <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
                      <input
                        className="input"
                        type="text"
                        value={replaceReasons[table.id] ?? ""}
                        onChange={(e) =>
                          setReplaceReasons((prev) => ({ ...prev, [table.id]: e.target.value }))
                        }
                        placeholder="Emergency replace reason (e.g. code exposed)"
                        style={{ flex: "1 1 180px", padding: "8px 12px", fontSize: "13px" }}
                      />
                      <label style={{ display: "flex", alignItems: "center", gap: "6px", fontSize: "12px", color: "var(--muted)" }}>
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
                        className="btn btn-sm"
                        disabled={Boolean(pendingAction)}
                        onClick={() =>
                          void postAction(
                            `${table.id}:replace-code`,
                            `${API_PATHS.WAITER_TABLES}/${table.id}/replace-code`,
                            {
                              reason:
                                (replaceReasons[table.id] ?? "").trim() ||
                                "Waiter replaced join code",
                              disconnectAllGuests: Boolean(disconnectFlags[table.id]),
                            },
                            () => {
                              setReplaceReasons((prev) => ({ ...prev, [table.id]: "" }));
                              setDisconnectFlags((prev) => ({ ...prev, [table.id]: false }));
                              setUpdatedCodeTableId(table.id);
                              setTimeout(() => {
                                setUpdatedCodeTableId((curr) => (curr === table.id ? null : curr));
                              }, 1500);
                              return `Replaced join code for Table ${table.tableNumber}.`;
                            }
                          )
                        }
                      >
                        {pendingAction === `${table.id}:replace-code` ? (
                          <><span className="spinner" /> Replacing...</>
                        ) : (
                          "Replace Code"
                        )}
                      </button>
                    </div>

                    {emptyTables.length > 0 && (
                      <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" }}>
                        <select
                          className="select"
                          value={moveTargets[table.id] ?? ""}
                          onChange={(e) =>
                            setMoveTargets((prev) => ({ ...prev, [table.id]: e.target.value }))
                          }
                          style={{ flex: "1 1 180px", padding: "8px 12px", fontSize: "13px" }}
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
                          className="btn btn-sm"
                          disabled={!moveTargets[table.id] || Boolean(pendingAction)}
                          onClick={() =>
                            void postAction(
                              `${table.id}:move`,
                              `${API_PATHS.WAITER_TABLES}/${table.id}/move`,
                              { destinationTableId: moveTargets[table.id] },
                              () => `Moved party from Table ${table.tableNumber}.`
                            )
                          }
                        >
                          {pendingAction === `${table.id}:move` ? (
                            <><span className="spinner" /> Moving...</>
                          ) : (
                            "Move Table"
                          )}
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
