"use client";

import { apiFetch } from "@/lib/api-fetch";

import { useCallback, useEffect, useState } from "react";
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
  const [busyUrl, setBusyUrl] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [recRes, audRes, privRes] = await Promise.all([
        apiFetch(API_PATHS.ADMIN_RECOVERY, { credentials: "include", cache: "no-store" }),
        apiFetch(`${API_PATHS.ADMIN_AUDIT_EVENTS}?limit=25`, { credentials: "include", cache: "no-store" }),
        apiFetch(API_PATHS.PRIVACY_NOTICE, { cache: "no-store" }),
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

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const realtimeState = useRealtime({
    actorType: "staff",
    onFetchSnapshot: loadAll,
    onEvent: () => {
      void loadAll();
    },
  });

  async function postJson(url: string, body?: unknown, successMsg?: string) {
    if (busyUrl) return;
    setBusyUrl(url);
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
    } finally {
      setBusyUrl(null);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "24px" }}>
      <ConnectionStatusBanner state={realtimeState} />
      {error && <div className="alert alert-error">{error}</div>}
      {notice && <div className="alert alert-success">{notice}</div>}

      <section className="card" style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "12px" }}>
          <h2>Recovery Mode Status</h2>
          <span className={`pill ${recovery?.isActive ? "pill-danger" : "pill-green"}`}>
            {recovery?.isActive ? "ACTIVE — ONLINE ORDERS PAUSED" : "INACTIVE (NORMAL)"}
          </span>
        </div>

        {!recovery?.isActive ? (
          <div style={{ display: "flex", gap: "12px", flexWrap: "wrap" }}>
            <input
              className="input"
              type="text"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Reason / restore drill notes"
              style={{ flex: "1 1 240px" }}
            />
            <button
              type="button"
              className="btn btn-primary"
              disabled={Boolean(busyUrl)}
              onClick={() =>
                void postJson(API_PATHS.ADMIN_RECOVERY_START, { notes }, "Entered Recovery mode.")
              }
            >
              {busyUrl === API_PATHS.ADMIN_RECOVERY_START ? (
                <><span className="spinner" /> Sending...</>
              ) : (
                "Enter Recovery Mode (Admin)"
              )}
            </button>
          </div>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
            <div className="alert alert-error">
              Guest QR ordering and online payments are paused. Staff must use numbered manual slips and reconcile every order and table below before Admin ends Recovery mode.
            </div>
            <div style={{ display: "flex", justifyContent: "flex-end" }}>
              <button
                type="button"
                className="btn btn-primary"
                disabled={Boolean(busyUrl)}
                onClick={() =>
                  void postJson(API_PATHS.ADMIN_RECOVERY_END, {}, "Exited Recovery mode.")
                }
              >
                {busyUrl === API_PATHS.ADMIN_RECOVERY_END ? (
                  <><span className="spinner" /> Sending...</>
                ) : (
                  "End Recovery Mode (Admin Only)"
                )}
              </button>
            </div>
          </div>
        )}
      </section>

      {recovery?.isActive && (
        <>
          <section className="card" style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
              <h2>Restored Open Orders ({recovery.orderChecks.length})</h2>
              <span className="meta">{recovery.orderChecks.length} orders restored</span>
            </div>
            {recovery.orderChecks.length === 0 ? (
              <p className="meta">No open orders to reconcile.</p>
            ) : (
              <div style={{ display: "flex", flexDirection: "column", gap: "12px" }}>
                {recovery.orderChecks.map((oc) => (
                  <div
                    key={oc.orderId}
                    style={{
                      background: "var(--bg)",
                      border: "1px solid var(--border)",
                      borderRadius: "10px",
                      padding: "14px 16px",
                      display: "flex",
                      flexDirection: "column",
                      gap: "10px",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                      <strong>Table {oc.tableNumber}</strong>
                      <span className="mono meta">Order #{oc.orderId.slice(0, 8)}</span>
                      <span className="pill pill-amber">{oc.recordedState}</span>
                    </div>
                    <label style={{ fontSize: "13px", display: "flex", gap: "8px", alignItems: "center", cursor: "pointer" }}>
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
                      <span>Fresh allergy check completed with customer &amp; kitchen</span>
                    </label>
                    <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                      {(["not_started", "preparing", "ready", "served", "unclear"] as RecoveryOrderState[]).map(
                        (st) => (
                          <button
                            key={st}
                            type="button"
                            className={`btn btn-sm${oc.recordedState === st ? " btn-primary" : ""}`}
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
                  </div>
                ))}
              </div>
            )}
          </section>

          <section className="card" style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
            <h2>Table &amp; Payment Reconciliation ({recovery.tableChecks.length})</h2>
            <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
              {recovery.tableChecks.map((tc) => {
                const reconciled = tc.paymentsReconciled && tc.codesReconciled;
                return (
                  <div
                    key={tc.tableId}
                    style={{
                      background: "var(--bg)",
                      border: "1px solid var(--border)",
                      borderRadius: "10px",
                      padding: "12px 16px",
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      flexWrap: "wrap",
                      gap: "12px",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
                      <strong>Table {tc.tableNumber}</strong>
                      <span className="meta">({tc.tableStatus})</span>
                      <span className={`pill ${reconciled ? "pill-green" : "pill-amber"}`}>
                        {reconciled ? "RECONCILED" : "NEEDS CHECK"}
                      </span>
                    </div>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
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
                  </div>
                );
              })}
            </div>
          </section>
        </>
      )}

      {privacyNotice && (
        <section className="card" style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
          <h2>Privacy &amp; Retention Notice</h2>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(180px, 1fr))",
              gap: "12px",
            }}
          >
            <div style={{ background: "var(--bg)", border: "1px solid var(--border)", borderRadius: "10px", padding: "14px" }}>
              <div className="meta" style={{ fontSize: "12px" }}>Bills &amp; payments</div>
              <div style={{ fontSize: "18px", fontWeight: 700, marginTop: "4px" }}>
                {privacyNotice.billRetentionMonths} months
              </div>
              <div className="meta" style={{ fontSize: "12px", marginTop: "2px" }}>
                Retained for GST audit &amp; tax compliance.
              </div>
            </div>
            <div style={{ background: "var(--bg)", border: "1px solid var(--border)", borderRadius: "10px", padding: "14px" }}>
              <div className="meta" style={{ fontSize: "12px" }}>Encrypted backups</div>
              <div style={{ fontSize: "18px", fontWeight: 700, marginTop: "4px" }}>
                {privacyNotice.backupRetentionDays} days
              </div>
              <div className="meta" style={{ fontSize: "12px", marginTop: "2px" }}>
                AES-256 encrypted daily snapshots.
              </div>
            </div>
            <div style={{ background: "var(--bg)", border: "1px solid var(--border)", borderRadius: "10px", padding: "14px" }}>
              <div className="meta" style={{ fontSize: "12px" }}>Audit logs</div>
              <div style={{ fontSize: "18px", fontWeight: 700, marginTop: "4px" }}>
                {privacyNotice.auditRetentionDays} days
              </div>
              <div className="meta" style={{ fontSize: "12px", marginTop: "2px" }}>
                Immutable staff, admin &amp; recovery actions.
              </div>
            </div>
          </div>
          <div className="alert alert-success">
            {privacyNotice.allergyDeletionNotice}
          </div>
        </section>
      )}

      <section className="card" style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
          <h2>Recent Audit Events</h2>
          <span className="meta">{auditEvents.length} events</span>
        </div>
        {auditEvents.length === 0 ? (
          <p className="meta">No audit events loaded.</p>
        ) : (
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Action</th>
                  <th>Actor Type</th>
                  <th>Reason / Target</th>
                  <th>Timestamp</th>
                </tr>
              </thead>
              <tbody>
                {auditEvents.map((ev) => (
                  <tr key={ev.id}>
                    <td className="mono" style={{ fontSize: "13px" }}>{ev.action}</td>
                    <td style={{ color: "var(--muted)" }}>{ev.actorType}</td>
                    <td>{ev.reason ?? ev.targetType}</td>
                    <td className="mono" style={{ fontSize: "12px", color: "var(--muted)" }}>
                      {new Date(ev.createdAt).toLocaleString()}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  );
}
