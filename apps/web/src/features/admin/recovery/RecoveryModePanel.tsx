"use client";

import { useCallback, useState } from "react";
import {
  API_PATHS,
  type AuditEventDto,
  type PrivacyNoticeDto,
  type RecoveryOrderState,
  type RecoveryStatusDto,
} from "@restaurant/shared";
import { ConnectionStatusBanner } from "@/components/ConnectionStatusBanner";
import { useRealtime } from "@/lib/realtime/useRealtime";

export function RecoveryModePanel() {
  const [recovery, setRecovery] = useState<RecoveryStatusDto | null>(null);
  const [auditEvents, setAuditEvents] = useState<AuditEventDto[]>([]);
  const [privacyNotice, setPrivacyNotice] = useState<PrivacyNoticeDto | null>(null);
  const [notes, setNotes] = useState("");
  const [freshAllergyByOrder, setFreshAllergyByOrder] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [recRes, audRes, privRes] = await Promise.all([
        fetch(API_PATHS.ADMIN_RECOVERY, { credentials: "include", cache: "no-store" }),
        fetch(`${API_PATHS.ADMIN_AUDIT_EVENTS}?limit=25`, { credentials: "include", cache: "no-store" }),
        fetch(API_PATHS.PRIVACY_NOTICE, { cache: "no-store" }),
      ]);
      if (recRes.ok) {
        const d = await recRes.json();
        setRecovery((d.recovery ?? null) as RecoveryStatusDto | null);
      }
      if (audRes.ok) {
        const d = await audRes.json();
        setAuditEvents((d.events ?? []) as AuditEventDto[]);
      }
      if (privRes.ok) {
        const d = await privRes.json();
        setPrivacyNotice((d.notice ?? null) as PrivacyNoticeDto | null);
      }
    } catch {
      // handled on action
    }
  }, []);

  const realtimeState = useRealtime({
    actorType: "staff",
    onFetchSnapshot: loadAll,
    onEvent: () => {
      void loadAll();
    },
  });

  async function postJson(url: string, body?: unknown, successMsg?: string) {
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
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      setError(data?.error?.message ?? "Operation failed");
      return;
    }
    if (data.recovery) {
      setRecovery(data.recovery as RecoveryStatusDto);
    }
    if (successMsg) setNotice(successMsg);
    await loadAll();
  }

  return (
    <div style={{ display: "grid", gap: "1rem" }}>
      <ConnectionStatusBanner state={realtimeState} />
      {error && <p className="badge badge-warn">{error}</p>}
      {notice && <p className="badge badge-ok">{notice}</p>}

      <section className="card" style={{ display: "grid", gap: "0.75rem" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap" }}>
          <h2>Recovery Mode Status</h2>
          <span className={`badge ${recovery?.isActive ? "badge-warn" : "badge-ok"}`}>
            {recovery?.isActive ? "ACTIVE — ONLINE ORDERS PAUSED" : "INACTIVE (NORMAL)"}
          </span>
        </div>

        {!recovery?.isActive ? (
          <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
            <input
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Reason / restore drill notes"
              style={{ padding: "0.4rem", flex: "1 1 220px" }}
            />
            <button
              type="button"
              className="btn btn-primary"
              onClick={() =>
                void postJson(API_PATHS.ADMIN_RECOVERY_START, { notes }, "Entered Recovery mode.")
              }
            >
              Enter Recovery Mode (Admin)
            </button>
          </div>
        ) : (
          <div style={{ display: "grid", gap: "0.75rem" }}>
            <p style={{ fontSize: "0.9rem", color: "var(--muted)" }}>
              New online orders and automatic kitchen sends are paused. Staff must use numbered manual slips and reconcile every order and table below before Admin ends Recovery mode.
            </p>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() =>
                void postJson(API_PATHS.ADMIN_RECOVERY_END, {}, "Exited Recovery mode.")
              }
            >
              End Recovery Mode (Admin Only)
            </button>
          </div>
        )}
      </section>

      {recovery?.isActive && (
        <>
          <section className="card" style={{ display: "grid", gap: "0.75rem" }}>
            <h2>Restored Open Orders ({recovery.orderChecks.length})</h2>
            {recovery.orderChecks.length === 0 ? (
              <p style={{ color: "var(--muted)" }}>No open orders to reconcile.</p>
            ) : (
              <ul style={{ listStyle: "none", display: "grid", gap: "0.6rem" }}>
                {recovery.orderChecks.map((oc) => (
                  <li key={oc.orderId} className="card" style={{ display: "grid", gap: "0.4rem" }}>
                    <div>
                      <strong>Table {oc.tableNumber}</strong> · Order #{oc.orderId.slice(0, 8)} ·{" "}
                      <span className="badge">{oc.recordedState.toUpperCase()}</span>
                    </div>
                    <label style={{ fontSize: "0.85rem", display: "flex", gap: "0.4rem", alignItems: "center" }}>
                      <input
                        type="checkbox"
                        checked={freshAllergyByOrder[oc.orderId] ?? oc.freshAllergyChecked}
                        onChange={(e) =>
                          setFreshAllergyByOrder((prev) => ({
                            ...prev,
                            [oc.orderId]: e.target.checked,
                          }))
                        }
                      />
                      Fresh allergy check completed with customer &amp; kitchen
                    </label>
                    <div style={{ display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                      {(["not_started", "preparing", "ready", "served", "unclear"] as RecoveryOrderState[]).map(
                        (st) => (
                          <button
                            key={st}
                            type="button"
                            className="btn"
                            onClick={() =>
                              void postJson(
                                `${API_PATHS.ADMIN_RECOVERY}/orders/${oc.orderId}/check`,
                                {
                                  recordedState: st,
                                  freshAllergyChecked:
                                    freshAllergyByOrder[oc.orderId] ?? oc.freshAllergyChecked,
                                },
                                `Order marked ${st}.`
                              )
                            }
                          >
                            Mark {st}
                          </button>
                        )
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>

          <section className="card" style={{ display: "grid", gap: "0.75rem" }}>
            <h2>Table &amp; Payment Reconciliation ({recovery.tableChecks.length})</h2>
            <ul style={{ listStyle: "none", display: "grid", gap: "0.5rem" }}>
              {recovery.tableChecks.map((tc) => (
                <li
                  key={tc.tableId}
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: "0.5rem",
                    borderBottom: "1px solid var(--border)",
                    paddingBottom: "0.4rem",
                  }}
                >
                  <div>
                    <strong>Table {tc.tableNumber}</strong> ({tc.tableStatus}) ·{" "}
                    {tc.paymentsReconciled && tc.codesReconciled ? (
                      <span className="badge badge-ok">RECONCILED</span>
                    ) : (
                      <span className="badge badge-warn">NEEDS CHECK</span>
                    )}
                  </div>
                  <button
                    type="button"
                    className="btn"
                    onClick={() =>
                      void postJson(
                        `${API_PATHS.ADMIN_RECOVERY}/tables/${tc.tableId}/check`,
                        { paymentsReconciled: true, codesReconciled: true },
                        `Table ${tc.tableNumber} reconciled.`
                      )
                    }
                  >
                    Mark Payments &amp; Code Reconciled
                  </button>
                </li>
              ))}
            </ul>
          </section>
        </>
      )}

      {privacyNotice && (
        <section className="card" style={{ display: "grid", gap: "0.4rem" }}>
          <h2>Privacy &amp; Retention Notice</h2>
          <p style={{ fontSize: "0.9rem" }}>
            Bills &amp; payments: {privacyNotice.billRetentionMonths} months · Encrypted backups:{" "}
            {privacyNotice.backupRetentionDays} days · Audit logs: {privacyNotice.auditRetentionDays} days.
          </p>
          <p style={{ fontSize: "0.85rem", color: "var(--accent)", fontWeight: 600 }}>
            {privacyNotice.allergyDeletionNotice}
          </p>
        </section>
      )}

      <section className="card">
        <h2>Recent Audit Events ({auditEvents.length})</h2>
        {auditEvents.length === 0 ? (
          <p style={{ color: "var(--muted)" }}>No audit events loaded.</p>
        ) : (
          <ul style={{ listStyle: "none", display: "grid", gap: "0.35rem", marginTop: "0.5rem", fontSize: "0.85rem" }}>
            {auditEvents.map((ev) => (
              <li key={ev.id}>
                <code>{ev.action}</code> ({ev.actorType}) — {ev.reason ?? ev.targetType} ·{" "}
                <span style={{ color: "var(--muted)" }}>
                  {new Date(ev.createdAt).toLocaleString()}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
