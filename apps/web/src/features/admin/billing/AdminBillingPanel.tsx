"use client";

import { useCallback, useState } from "react";
import {
  API_PATHS,
  type AdminAiMetricsResponse,
  type BillDto,
  type DailySalesReportDto,
  type PilotReportDto,
} from "@restaurant/shared";
import { useRealtime } from "@/lib/realtime/useRealtime";

function formatInr(paise: number): string {
  return `₹${(paise / 100).toFixed(2)}`;
}

export function AdminBillingPanel() {
  const [bills, setBills] = useState<BillDto[]>([]);
  const [report, setReport] = useState<DailySalesReportDto | null>(null);
  const [pilotReport, setPilotReport] = useState<PilotReportDto | null>(null);
  const [aiMetrics, setAiMetrics] = useState<AdminAiMetricsResponse | null>(null);
  const [reportDate, setReportDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [billsRes, repRes, pilotRes, aiRes] = await Promise.all([
        fetch(API_PATHS.BILLING_ADMIN, { credentials: "include", cache: "no-store" }),
        fetch(`${API_PATHS.ADMIN_REPORTS_DAILY}?date=${encodeURIComponent(reportDate)}`, {
          credentials: "include",
          cache: "no-store",
        }),
        fetch(API_PATHS.ADMIN_REPORTS_PILOT, { credentials: "include", cache: "no-store" }),
        fetch(API_PATHS.ADMIN_AI_METRICS, { credentials: "include", cache: "no-store" }),
      ]);
      if (billsRes.ok) {
        const bData = await billsRes.json();
        setBills((bData.bills ?? []) as BillDto[]);
      }
      if (repRes.ok) {
        const rData = await repRes.json();
        setReport((rData.report ?? null) as DailySalesReportDto | null);
      }
      if (pilotRes.ok) {
        const pData = await pilotRes.json();
        setPilotReport((pData.report ?? null) as PilotReportDto | null);
      }
      if (aiRes.ok) {
        const aData = await aiRes.json();
        setAiMetrics(aData as AdminAiMetricsResponse);
      }
    } catch {
      // handled by parent panel if unauthenticated
    }
  }, [reportDate]);

  useRealtime({
    actorType: "staff",
    onFetchSnapshot: loadAll,
    onEvent: () => {
      void loadAll();
    },
  });

  async function handleVerifyCash(bill: BillDto) {
    setBusyId(bill.id);
    setError(null);
    setNotice(null);
    try {
      const idempotencyKey =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `cash-${bill.id}-${Date.now()}`;
      const res = await fetch(`${API_PATHS.BILLING_ADMIN}/${bill.id}/pay-cash`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
        },
        credentials: "include",
        body: JSON.stringify({ idempotencyKey }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error?.message ?? "Cash verification failed");
        return;
      }
      setNotice(`Cash payment verified for Table ${bill.tableNumber ?? bill.tableSessionId.slice(0, 8)}.`);
      await loadAll();
    } finally {
      setBusyId(null);
    }
  }

  async function handleReconcile(
    attemptId: string,
    simulatedOutcome?: "succeeded" | "failed" | "expired"
  ) {
    setBusyId(attemptId);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(`${API_PATHS.PAYMENTS_RECONCILE}/${attemptId}/reconcile`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
        },
        credentials: "include",
        body: JSON.stringify({ simulatedOutcome }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error?.message ?? "Reconciliation failed");
        return;
      }
      setNotice(`Payment attempt status: ${data?.attempt?.status ?? "checked"}.`);
      await loadAll();
    } finally {
      setBusyId(null);
    }
  }

  return (
    <div style={{ display: "grid", gap: "1rem" }}>
      {error && <p className="badge badge-warn">{error}</p>}
      {notice && <p className="badge badge-ok">{notice}</p>}

      <section className="card">
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "0.5rem" }}>
          <h2>Daily Collection Report</h2>
          <input
            type="date"
            value={reportDate}
            onChange={(e) => setReportDate(e.target.value)}
            style={{ padding: "0.3rem 0.5rem" }}
          />
        </div>

        {report ? (
          <div style={{ display: "grid", gap: "0.5rem", marginTop: "0.75rem" }}>
            <p>
              <strong>Paid Bills:</strong> {report.paidBillCount} ·{" "}
              <strong>Gross Collections:</strong> {formatInr(report.grossTotalPaise)}
            </p>
            <div style={{ display: "flex", gap: "0.75rem", flexWrap: "wrap", fontSize: "0.9rem" }}>
              <span className="badge">
                Cash: {report.byMethod.cash.count} ({formatInr(report.byMethod.cash.totalPaise)})
              </span>
              <span className="badge">
                UPI: {report.byMethod.upi.count} ({formatInr(report.byMethod.upi.totalPaise)})
              </span>
              <span className="badge">
                Card: {report.byMethod.card.count} ({formatInr(report.byMethod.card.totalPaise)})
              </span>
            </div>
            <div style={{ fontSize: "0.85rem", color: "var(--muted)" }}>
              Pending attempts: {report.pendingAttempts.count} ({formatInr(report.pendingAttempts.totalPaise)}) ·{" "}
              Failed attempts: {report.failedAttempts.count} ({formatInr(report.failedAttempts.totalPaise)})
            </div>
            <div style={{ fontSize: "0.8rem", fontWeight: 600, color: "var(--accent)" }}>
              Notice: {report.notice}
            </div>
          </div>
        ) : (
          <p style={{ color: "var(--muted)", marginTop: "0.5rem" }}>Sign in as admin to view daily report.</p>
        )}
      </section>

      {pilotReport && (
        <section className="card">
          <h2>Pilot Observational Measures</h2>
          <p style={{ fontSize: "0.85rem", color: "var(--accent)", fontWeight: 600, marginBottom: "0.5rem" }}>
            {pilotReport.observationNotice}
          </p>
          <div style={{ display: "flex", gap: "0.6rem", flexWrap: "wrap", fontSize: "0.9rem" }}>
            <span className="badge">
              Offers: {pilotReport.offersAccepted}/{pilotReport.offersTotal} accepted (
              {(pilotReport.offerAcceptanceRate * 100).toFixed(1)}%)
            </span>
            <span className="badge">Enrolled Diners: {pilotReport.enrolledDinersCount}</span>
            <span className="badge">60-Day Returns (Enrolled): {pilotReport.enrolled60DayReturnCount}</span>
            <span className="badge">Stamps Issued: {pilotReport.stampsIssuedCount}</span>
            <span className="badge">Redemptions: {pilotReport.redemptionsCount}</span>
            <span className="badge">Completed Orders: {pilotReport.completedOrdersCount}</span>
            <span className="badge">
              Ratings: {pilotReport.ratingsCount}
              {pilotReport.averageRating !== null ? ` (avg ${pilotReport.averageRating}/5)` : ""}
            </span>
          </div>
        </section>
      )}

      {aiMetrics && (
        <section className="card" style={{ display: "grid", gap: "0.75rem" }}>
          <h2>AI Waiter Observability (Last {aiMetrics.windowDays} Days · {aiMetrics.timezone})</h2>
          {aiMetrics.alerts.length > 0 && (
            <div className="banner" role="alert" style={{ display: "grid", gap: "0.25rem" }}>
              {aiMetrics.alerts.map((al) => (
                <span key={al.code}>
                  <strong>Alert:</strong> {al.message}
                </span>
              ))}
            </div>
          )}
          <div style={{ display: "flex", gap: "1rem", flexWrap: "wrap", fontSize: "0.9rem" }}>
            <span>Requests: <strong>{aiMetrics.totalRequests}</strong></span>
            <span>Error rate: <strong>{(aiMetrics.errorRate * 100).toFixed(1)}%</strong></span>
            <span>Fallback rate: <strong>{(aiMetrics.fallbackRate * 100).toFixed(1)}%</strong></span>
            <span>Clarify rate: <strong>{(aiMetrics.clarificationRate * 100).toFixed(1)}%</strong></span>
            <span>p50 / p95: <strong>{aiMetrics.p50LatencyMs}ms / {aiMetrics.p95LatencyMs}ms</strong></span>
            <span>Est. Cost: <strong>{formatInr(aiMetrics.estimatedCostPaise)}</strong></span>
            <span>
              Today&apos;s Cap: <strong>{aiMetrics.todayCapUsed}/{aiMetrics.dailyCap}</strong> (
              {(aiMetrics.todayCapRatio * 100).toFixed(0)}%)
            </span>
          </div>
          {aiMetrics.daily.length > 0 && (
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.85rem" }}>
                <thead>
                  <tr style={{ textAlign: "left", borderBottom: "1px solid var(--border)" }}>
                    <th style={{ padding: "0.35rem" }}>Date</th>
                    <th style={{ padding: "0.35rem" }}>Req</th>
                    <th style={{ padding: "0.35rem" }}>Err+TO</th>
                    <th style={{ padding: "0.35rem" }}>Fallback</th>
                    <th style={{ padding: "0.35rem" }}>Clarify</th>
                    <th style={{ padding: "0.35rem" }}>Est. Cost</th>
                  </tr>
                </thead>
                <tbody>
                  {aiMetrics.daily.map((d) => (
                    <tr key={d.date} style={{ borderBottom: "1px solid var(--border)" }}>
                      <td style={{ padding: "0.35rem" }}>{d.date}</td>
                      <td style={{ padding: "0.35rem" }}>{d.requests}</td>
                      <td style={{ padding: "0.35rem" }}>{d.errors + d.timeouts}</td>
                      <td style={{ padding: "0.35rem" }}>{d.fallbacks + d.guardrailBlocks}</td>
                      <td style={{ padding: "0.35rem" }}>{d.clarifications}</td>
                      <td style={{ padding: "0.35rem" }}>{formatInr(d.estimatedCostPaise)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      <section className="card">
        <h2>Table Bills &amp; Settlement ({bills.length})</h2>
        {bills.length === 0 ? (
          <p style={{ color: "var(--muted)" }}>No bills generated yet.</p>
        ) : (
          <ul style={{ listStyle: "none", display: "grid", gap: "0.75rem", marginTop: "0.75rem" }}>
            {bills.map((bill) => (
              <li
                key={bill.id}
                style={{
                  border: "1px solid var(--border)",
                  borderRadius: "8px",
                  padding: "0.75rem",
                  display: "grid",
                  gap: "0.5rem",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap" }}>
                  <div>
                    <strong>Table {bill.tableNumber ?? bill.tableSessionId.slice(0, 8)}</strong> ·{" "}
                    Subtotal {formatInr(bill.subtotalPaise)} + GST ({(bill.gstRateBps / 100).toFixed(1)}%){" "}
                    {formatInr(bill.taxPaise)} = <strong>{formatInr(bill.totalPaise)}</strong>
                  </div>
                  <span className={`badge ${bill.status === "paid" ? "badge-ok" : ""}`}>
                    {bill.status === "paid" ? `PAID (${bill.paidMethod?.toUpperCase()})` : "OPEN"}
                  </span>
                </div>

                {bill.status === "open" && (
                  <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                    <button
                      type="button"
                      className="btn btn-primary"
                      disabled={busyId === bill.id || bill.hasPendingOnlineAttempt || bill.totalPaise <= 0}
                      onClick={() => void handleVerifyCash(bill)}
                    >
                      Verify Cash Payment
                    </button>
                    {bill.hasPendingOnlineAttempt && (
                      <span className="badge badge-warn">
                        Online payment pending (cash &amp; bill edits blocked)
                      </span>
                    )}
                  </div>
                )}

                {bill.attempts.length > 0 && (
                  <div style={{ display: "grid", gap: "0.35rem", fontSize: "0.85rem" }}>
                    {bill.attempts.map((attempt) => (
                      <div
                        key={attempt.id}
                        style={{ display: "flex", gap: "0.5rem", alignItems: "center", flexWrap: "wrap" }}
                      >
                        <span>
                          {attempt.method.toUpperCase()} {formatInr(attempt.amountPaise)} —{" "}
                          <strong>{attempt.status}</strong>
                          {attempt.failureReason ? ` (${attempt.failureReason})` : ""}
                        </span>
                        {attempt.status === "pending" && attempt.method !== "cash" && (
                          <>
                            <button
                              type="button"
                              className="btn"
                              disabled={busyId === attempt.id}
                              onClick={() => void handleReconcile(attempt.id, "succeeded")}
                            >
                              Simulate Gateway Paid (Test)
                            </button>
                            <button
                              type="button"
                              className="btn"
                              disabled={busyId === attempt.id}
                              onClick={() => void handleReconcile(attempt.id, "failed")}
                            >
                              Simulate Failed (Test)
                            </button>
                          </>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
