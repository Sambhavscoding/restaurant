"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import {
  API_PATHS,
  DEFAULT_RESTAURANT_TIMEZONE,
  getLocalDateInTimezone,
  type AdminAiMetricsResponse,
  type BillDto,
  type DailySalesReportDto,
  type PaymentMode,
  type PilotReportDto,
  type PrototypeStatusResponse,
} from "@restaurant/shared";
import { getWebEnvConfig } from "@/lib/env";
import { useRealtime } from "@/lib/realtime/useRealtime";
import { apiFetch, isTimeoutError } from "@/lib/api-fetch";
import { GridCardsSkeleton } from "@/components/Skeletons";
import { useToast } from "@/components/Toast";

function formatInr(paise: number): string {
  return `₹${(paise / 100).toFixed(2)}`;
}

export function AdminBillingPanel() {
  const toast = useToast();
  const [loading, setLoading] = useState(true);
  const [bills, setBills] = useState<BillDto[]>([]);
  const [billsNextCursor, setBillsNextCursor] = useState<string | null>(null);
  const [loadingMoreBills, setLoadingMoreBills] = useState(false);
  const [report, setReport] = useState<DailySalesReportDto | null>(null);
  const [pilotReport, setPilotReport] = useState<PilotReportDto | null>(null);
  const [aiMetrics, setAiMetrics] = useState<AdminAiMetricsResponse | null>(null);
  const [reportDate, setReportDate] = useState(() =>
    getLocalDateInTimezone(DEFAULT_RESTAURANT_TIMEZONE)
  );
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [serverPaymentMode, setServerPaymentMode] = useState<PaymentMode | null>(null);
  const [serverEnv, setServerEnv] = useState<string | null>(null);
  const webPaymentMode = getWebEnvConfig().paymentMode;
  const isSimulatorActive =
    webPaymentMode === "test_only" &&
    serverPaymentMode === "test_only" &&
    serverEnv !== "production";

  const loadAll = useCallback(async () => {
    try {
      const [billsRes, repRes, pilotRes, aiRes, statusRes] = await Promise.all([
        apiFetch(`${API_PATHS.BILLING_ADMIN}?date=${encodeURIComponent(reportDate)}`, {
          credentials: "include",
          cache: "no-store",
        }),
        apiFetch(`${API_PATHS.ADMIN_REPORTS_DAILY}?date=${encodeURIComponent(reportDate)}`, {
          credentials: "include",
          cache: "no-store",
        }),
        apiFetch(API_PATHS.ADMIN_REPORTS_PILOT, { credentials: "include", cache: "no-store" }),
        apiFetch(API_PATHS.ADMIN_AI_METRICS, { credentials: "include", cache: "no-store" }),
        apiFetch(API_PATHS.PROTOTYPE_STATUS, { cache: "no-store" }),
      ]);
      if (statusRes.ok) {
        const sData = (await statusRes.json()) as PrototypeStatusResponse;
        setServerPaymentMode(sData.paymentMode);
        setServerEnv(sData.environment);
      }
      if (billsRes.ok) {
        const bData = await billsRes.json();
        setBills((bData.bills ?? []) as BillDto[]);
        setBillsNextCursor((bData.nextCursor ?? null) as string | null);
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
    } finally {
      setLoading(false);
    }
  }, [reportDate]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  useRealtime({
    actorType: "staff",
    onFetchSnapshot: loadAll,
    onEvent: () => {
      void loadAll();
    },
  });

  const cashVerifyKeysRef = useRef<Map<string, string>>(new Map());
  const [timedOutVerifyBill, setTimedOutVerifyBill] = useState<BillDto | null>(null);

  async function handleVerifyCash(bill: BillDto) {
    if (busyId) return;
    setBusyId(bill.id);
    setError(null);
    setNotice(null);
    setTimedOutVerifyBill(null);
    try {
      let idempotencyKey = cashVerifyKeysRef.current.get(bill.id);
      if (!idempotencyKey) {
        idempotencyKey =
          typeof crypto !== "undefined" && "randomUUID" in crypto
            ? crypto.randomUUID()
            : `cash-${bill.id}-${Date.now()}`;
        cashVerifyKeysRef.current.set(bill.id, idempotencyKey);
      }
      const res = await apiFetch(`${API_PATHS.BILLING_ADMIN}/${bill.id}/pay-cash`, {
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
        if (res.status >= 400 && res.status < 500) {
          cashVerifyKeysRef.current.delete(bill.id);
        }
        const msg = data?.error?.message ?? "Cash verification failed";
        setError(msg);
        toast.error(msg);
        return;
      }
      cashVerifyKeysRef.current.delete(bill.id);
      const okMsg = `Cash payment verified for Table ${bill.tableNumber ?? bill.tableSessionId.slice(0, 8)}.`;
      setNotice(okMsg);
      toast.success(okMsg);
      await loadAll();
    } catch (err) {
      if (isTimeoutError(err)) {
        await loadAll().catch(() => {});
        setTimedOutVerifyBill(bill);
        const msg =
          "Verification timed out. Checking bill status — you can safely retry without double-posting.";
        setNotice(msg);
        toast.error(msg);
        return;
      }
      const errMsg = err instanceof Error ? err.message : "Cash verification failed";
      setError(errMsg);
      toast.error(errMsg);
    } finally {
      setBusyId(null);
    }
  }

  async function handleMarkCashCollected(bill: BillDto) {
    if (busyId) return;
    setBusyId(bill.id);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch(`${API_PATHS.PAYMENTS_CASH_COLLECTED}/${bill.id}/cash-collected`, {
        method: "POST",
        headers: { "X-Requested-With": "fetch" },
        credentials: "include",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = data?.error?.message ?? "Could not mark cash collected";
        setError(msg);
        toast.error(msg);
        return;
      }
      const okMsg = `Cash marked collected for Table ${bill.tableNumber ?? ""}.`;
      setNotice(okMsg);
      toast.success(okMsg);
      await loadAll();
    } finally {
      setBusyId(null);
    }
  }

  async function handleReconcile(
    attemptId: string,
    simulatedOutcome?: "succeeded" | "failed" | "expired"
  ) {
    if (busyId) return;
    setBusyId(attemptId);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch(`${API_PATHS.PAYMENTS_RECONCILE}/${attemptId}/reconcile`, {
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
        const msg = data?.error?.message ?? "Reconciliation failed";
        setError(msg);
        toast.error(msg);
        return;
      }
      const okMsg = `Payment attempt status: ${data?.attempt?.status ?? "checked"}.`;
      setNotice(okMsg);
      toast.success(okMsg);
      await loadAll();
    } finally {
      setBusyId(null);
    }
  }

  async function handleLoadMoreBills() {
    if (!billsNextCursor || loadingMoreBills) return;
    setLoadingMoreBills(true);
    try {
      const res = await apiFetch(
        `${API_PATHS.BILLING_ADMIN}?date=${encodeURIComponent(reportDate)}&cursor=${encodeURIComponent(billsNextCursor)}`,
        { credentials: "include", cache: "no-store" }
      );
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        const msg = data?.error?.message ?? "Failed to load more bills";
        setError(msg);
        toast.error(msg);
        return;
      }
      const bData = await res.json();
      const more = (bData.bills ?? []) as BillDto[];
      setBills((prev) => {
        const seen = new Set(prev.map((b) => b.id));
        return [...prev, ...more.filter((b) => !seen.has(b.id))];
      });
      setBillsNextCursor((bData.nextCursor ?? null) as string | null);
    } finally {
      setLoadingMoreBills(false);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "24px" }}>
      {error && (
        <div
          className="alert alert-error"
          style={{ justifyContent: "space-between", flexWrap: "wrap", alignItems: "center" }}
        >
          <span>{error}</span>
          <button type="button" className="btn btn-sm" onClick={() => void loadAll()}>
            Retry
          </button>
        </div>
      )}
      {notice && (
        <div
          className="alert alert-success"
          style={{ justifyContent: "space-between", flexWrap: "wrap", alignItems: "center" }}
        >
          <span>{notice}</span>
          {timedOutVerifyBill && (
            <button
              type="button"
              className="btn btn-sm"
              disabled={busyId !== null}
              onClick={() => void handleVerifyCash(timedOutVerifyBill)}
            >
              Retry
            </button>
          )}
        </div>
      )}

      <section className="card" style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "12px" }}>
          <h2>Daily Collection Report</h2>
          <label style={{ display: "flex", alignItems: "center", gap: "8px", fontSize: "13px", color: "var(--muted)" }}>
            <span>Report Date</span>
            <input
              className="input"
              type="date"
              value={reportDate}
              onChange={(e) => setReportDate(e.target.value)}
              style={{ width: "auto", padding: "7px 12px", fontSize: "14px" }}
            />
          </label>
        </div>

        {report ? (
          <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
            <div className="grid-2" style={{ gap: "16px" }}>
              <div
                style={{
                  background: "var(--surface-subtle)",
                  borderRadius: "10px",
                  padding: "16px 20px",
                }}
              >
                <div style={{ fontSize: "13px", color: "var(--muted)", fontWeight: 500 }}>
                  Paid Bills
                </div>
                <div style={{ fontSize: "30px", fontWeight: 700, marginTop: "4px", letterSpacing: "-0.5px" }}>
                  {report.paidBillCount}
                </div>
              </div>

              <div
                style={{
                  background: "var(--primary-soft)",
                  borderRadius: "10px",
                  padding: "16px 20px",
                }}
              >
                <div style={{ fontSize: "13px", color: "var(--primary-ink)", fontWeight: 600 }}>
                  Gross Collections
                </div>
                <div
                  style={{
                    fontSize: "30px",
                    fontWeight: 700,
                    marginTop: "4px",
                    letterSpacing: "-0.5px",
                    color: "var(--primary-ink)",
                  }}
                >
                  {formatInr(report.grossTotalPaise)}
                </div>
              </div>
            </div>

            <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" }}>
              <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                <span className="pill pill-green">
                  Cash: {report.byMethod.cash.count} · {formatInr(report.byMethod.cash.totalPaise)}
                </span>
                <span className="pill pill-neutral">
                  UPI: {report.byMethod.upi.count} · {formatInr(report.byMethod.upi.totalPaise)}
                </span>
                <span className="pill pill-neutral">
                  Card: {report.byMethod.card.count} · {formatInr(report.byMethod.card.totalPaise)}
                </span>
              </div>
              <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                <span className="pill pill-amber">
                  Pending: {report.pendingAttempts.count} ({formatInr(report.pendingAttempts.totalPaise)})
                </span>
                <span className="pill pill-danger">
                  Failed: {report.failedAttempts.count} ({formatInr(report.failedAttempts.totalPaise)})
                </span>
              </div>
            </div>

            <div className="meta" style={{ fontSize: "12px" }}>
              {report.notice}
            </div>
          </div>
        ) : (
          <p className="meta">Sign in as admin to view daily report.</p>
        )}
      </section>

      {pilotReport && (
        <section className="card" style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
          <h2>Pilot Observational Measures</h2>
          <div className="alert" style={{ background: "var(--surface-subtle)", border: "1px solid var(--border)", color: "var(--muted)" }}>
            {pilotReport.observationNotice}
          </div>
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))",
              gap: "12px",
            }}
          >
            <div style={{ background: "var(--bg)", border: "1px solid var(--border)", borderRadius: "10px", padding: "12px 14px" }}>
              <div className="meta" style={{ fontSize: "12px" }}>Offers</div>
              <div style={{ fontSize: "20px", fontWeight: 700, marginTop: "4px" }}>
                {pilotReport.offersAccepted}/{pilotReport.offersTotal}
              </div>
              <div className="meta" style={{ fontSize: "11px" }}>
                {(pilotReport.offerAcceptanceRate * 100).toFixed(1)}% accepted
              </div>
            </div>
            <div style={{ background: "var(--bg)", border: "1px solid var(--border)", borderRadius: "10px", padding: "12px 14px" }}>
              <div className="meta" style={{ fontSize: "12px" }}>Enrolled Diners</div>
              <div style={{ fontSize: "20px", fontWeight: 700, marginTop: "4px" }}>
                {pilotReport.enrolledDinersCount}
              </div>
            </div>
            <div style={{ background: "var(--bg)", border: "1px solid var(--border)", borderRadius: "10px", padding: "12px 14px" }}>
              <div className="meta" style={{ fontSize: "12px" }}>60-Day Returns</div>
              <div style={{ fontSize: "20px", fontWeight: 700, marginTop: "4px" }}>
                {pilotReport.enrolled60DayReturnCount}
              </div>
            </div>
            <div style={{ background: "var(--bg)", border: "1px solid var(--border)", borderRadius: "10px", padding: "12px 14px" }}>
              <div className="meta" style={{ fontSize: "12px" }}>Stamps Issued</div>
              <div style={{ fontSize: "20px", fontWeight: 700, marginTop: "4px" }}>
                {pilotReport.stampsIssuedCount}
              </div>
            </div>
            <div style={{ background: "var(--bg)", border: "1px solid var(--border)", borderRadius: "10px", padding: "12px 14px" }}>
              <div className="meta" style={{ fontSize: "12px" }}>Redemptions</div>
              <div style={{ fontSize: "20px", fontWeight: 700, marginTop: "4px" }}>
                {pilotReport.redemptionsCount}
              </div>
            </div>
            <div style={{ background: "var(--bg)", border: "1px solid var(--border)", borderRadius: "10px", padding: "12px 14px" }}>
              <div className="meta" style={{ fontSize: "12px" }}>Completed Orders</div>
              <div style={{ fontSize: "20px", fontWeight: 700, marginTop: "4px" }}>
                {pilotReport.completedOrdersCount}
              </div>
            </div>
            <div style={{ background: "var(--bg)", border: "1px solid var(--border)", borderRadius: "10px", padding: "12px 14px" }}>
              <div className="meta" style={{ fontSize: "12px" }}>Ratings</div>
              <div style={{ fontSize: "20px", fontWeight: 700, marginTop: "4px" }}>
                {pilotReport.averageRating !== null ? `${pilotReport.averageRating} / 5` : pilotReport.ratingsCount}
              </div>
            </div>
          </div>
        </section>
      )}

      {aiMetrics && (
        <section className="card" style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
          <h2>AI Waiter Observability (Last {aiMetrics.windowDays} Days · {aiMetrics.timezone})</h2>
          {aiMetrics.alerts.length > 0 && (
            <div className="alert alert-amber" role="alert" style={{ flexDirection: "column", alignItems: "flex-start" }}>
              {aiMetrics.alerts.map((al) => (
                <span key={al.code}>
                  <strong>Alert:</strong> {al.message}
                </span>
              ))}
            </div>
          )}
          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(auto-fit, minmax(120px, 1fr))",
              gap: "12px",
            }}
          >
            <div style={{ background: "var(--bg)", border: "1px solid var(--border)", borderRadius: "10px", padding: "12px 14px" }}>
              <div className="meta" style={{ fontSize: "12px" }}>Requests</div>
              <div style={{ fontSize: "18px", fontWeight: 700, marginTop: "4px" }}>{aiMetrics.totalRequests}</div>
            </div>
            <div style={{ background: "var(--bg)", border: "1px solid var(--border)", borderRadius: "10px", padding: "12px 14px" }}>
              <div className="meta" style={{ fontSize: "12px" }}>Error rate</div>
              <div style={{ fontSize: "18px", fontWeight: 700, marginTop: "4px" }}>{(aiMetrics.errorRate * 100).toFixed(1)}%</div>
            </div>
            <div style={{ background: "var(--accent-soft)", border: "1px solid var(--accent-border)", borderRadius: "10px", padding: "12px 14px" }}>
              <div style={{ fontSize: "12px", color: "var(--accent)", fontWeight: 600 }}>Fallback rate</div>
              <div style={{ fontSize: "18px", fontWeight: 700, marginTop: "4px", color: "var(--accent)" }}>
                {(aiMetrics.fallbackRate * 100).toFixed(1)}%
              </div>
            </div>
            <div style={{ background: "var(--bg)", border: "1px solid var(--border)", borderRadius: "10px", padding: "12px 14px" }}>
              <div className="meta" style={{ fontSize: "12px" }}>Clarify rate</div>
              <div style={{ fontSize: "18px", fontWeight: 700, marginTop: "4px" }}>{(aiMetrics.clarificationRate * 100).toFixed(1)}%</div>
            </div>
            <div style={{ background: "var(--bg)", border: "1px solid var(--border)", borderRadius: "10px", padding: "12px 14px" }}>
              <div className="meta" style={{ fontSize: "12px" }}>p50 / p95</div>
              <div style={{ fontSize: "16px", fontWeight: 700, marginTop: "4px" }}>{aiMetrics.p50LatencyMs}ms / {aiMetrics.p95LatencyMs}ms</div>
            </div>
            <div style={{ background: "var(--bg)", border: "1px solid var(--border)", borderRadius: "10px", padding: "12px 14px" }}>
              <div className="meta" style={{ fontSize: "12px" }}>Est. Cost</div>
              <div style={{ fontSize: "18px", fontWeight: 700, marginTop: "4px" }}>{formatInr(aiMetrics.estimatedCostPaise)}</div>
            </div>
            <div style={{ background: "var(--bg)", border: "1px solid var(--border)", borderRadius: "10px", padding: "12px 14px" }}>
              <div className="meta" style={{ fontSize: "12px" }}>Today&apos;s Cap</div>
              <div style={{ fontSize: "18px", fontWeight: 700, marginTop: "4px" }}>
                {aiMetrics.todayCapUsed}/{aiMetrics.dailyCap}
              </div>
            </div>
          </div>
          {aiMetrics.daily.length > 0 && (
            <div className="data-table-wrap">
              <table className="data-table">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Req</th>
                    <th>Err+TO</th>
                    <th>Fallback</th>
                    <th>Clarify</th>
                    <th>Est. Cost</th>
                  </tr>
                </thead>
                <tbody>
                  {aiMetrics.daily.map((d) => (
                    <tr key={d.date}>
                      <td className="mono" style={{ fontSize: "13px" }}>{d.date}</td>
                      <td>{d.requests}</td>
                      <td>{d.errors + d.timeouts}</td>
                      <td>{d.fallbacks + d.guardrailBlocks}</td>
                      <td>{d.clarifications}</td>
                      <td className="mono">{formatInr(d.estimatedCostPaise)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      )}

      <section className="card" style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "8px" }}>
          <h2>Table Bills &amp; Settlement ({bills.length})</h2>
          {isSimulatorActive && (
            <span className="pill pill-amber">Test Gateway Controls</span>
          )}
        </div>
        {loading ? (
          <GridCardsSkeleton count={4} minWidth="260px" label="Loading bills..." />
        ) : bills.length === 0 ? (
          <p className="meta">No bills generated yet.</p>
        ) : (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(260px, 1fr))", gap: "16px" }}>
            {bills.map((bill) => (
              <div
                key={bill.id}
                style={{
                  background: "var(--bg)",
                  border: "1px solid var(--border)",
                  borderRadius: "10px",
                  padding: "16px",
                  display: "flex",
                  flexDirection: "column",
                  gap: "12px",
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                  <strong style={{ fontSize: "16px" }}>
                    Table {bill.tableNumber ?? bill.tableSessionId.slice(0, 8)}
                  </strong>
                  <span className={`pill ${bill.status === "paid" ? "pill-green" : "pill-amber"}`}>
                    {bill.status === "paid"
                      ? `PAID (${bill.paidMethod?.toUpperCase()})`
                      : bill.cashCollectedAt
                        ? "CASH COLLECTED"
                        : "OPEN"}
                  </span>
                </div>

                <div style={{ fontSize: "14px", color: "var(--muted)" }}>
                  {formatInr(bill.subtotalPaise)} + {(bill.gstRateBps / 100).toFixed(1)}% GST ({formatInr(bill.taxPaise)}) ={" "}
                  <strong style={{ color: "var(--text)" }}>{formatInr(bill.totalPaise)}</strong>
                </div>

                {bill.status === "open" && (
                  <div style={{ display: "flex", flexDirection: "column", gap: "8px", marginTop: "auto" }}>
                    {!bill.cashCollectedAt ? (
                      <button
                        type="button"
                        className="btn btn-sm btn-full"
                        data-testid={`admin-mark-cash-collected-${bill.id}`}
                        disabled={Boolean(busyId) || bill.hasPendingOnlineAttempt || bill.totalPaise <= 0}
                        onClick={() => void handleMarkCashCollected(bill)}
                      >
                        {busyId === bill.id ? (
                          <><span className="spinner" /> Sending...</>
                        ) : (
                          "Mark Cash Collected"
                        )}
                      </button>
                    ) : (
                      <span
                        className="pill pill-amber"
                        data-testid={`admin-cash-collected-badge-${bill.id}`}
                      >
                        Cash collected - awaiting admin verification
                      </span>
                    )}
                    <button
                      type="button"
                      className="btn btn-primary btn-sm btn-full"
                      data-testid={`admin-verify-cash-${bill.id}`}
                      disabled={
                        Boolean(busyId) ||
                        bill.hasPendingOnlineAttempt ||
                        bill.totalPaise <= 0 ||
                        !bill.cashCollectedAt
                      }
                      onClick={() => void handleVerifyCash(bill)}
                    >
                      {busyId === bill.id ? (
                        <><span className="spinner" /> Sending...</>
                      ) : (
                        "Verify Cash Payment"
                      )}
                    </button>
                    {bill.hasPendingOnlineAttempt && (
                      <span className="pill pill-danger">
                        Online payment pending (cash &amp; bill edits blocked)
                      </span>
                    )}
                  </div>
                )}

                {bill.attempts.length > 0 && (
                  <div style={{ display: "flex", flexDirection: "column", gap: "8px", borderTop: "1px solid var(--border)", paddingTop: "10px", fontSize: "13px" }}>
                    {bill.attempts.map((attempt) => (
                      <div
                        key={attempt.id}
                        style={{ display: "flex", flexDirection: "column", gap: "6px" }}
                      >
                        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                          <span>
                            {attempt.method.toUpperCase()} {formatInr(attempt.amountPaise)}
                          </span>
                          <span className={`pill ${attempt.status === "succeeded" ? "pill-green" : attempt.status === "failed" ? "pill-danger" : "pill-amber"}`}>
                            {attempt.status}
                          </span>
                        </div>
                        {attempt.failureReason && (
                          <span className="meta" style={{ fontSize: "12px" }}>{attempt.failureReason}</span>
                        )}
                        {attempt.status === "pending" && attempt.method !== "cash" && isSimulatorActive && (
                          <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                            <button
                              type="button"
                              className="btn btn-sm"
                              data-testid={`admin-sim-paid-${attempt.id}`}
                              disabled={busyId === attempt.id}
                              onClick={() => void handleReconcile(attempt.id, "succeeded")}
                            >
                              Simulate Gateway Paid (Test)
                            </button>
                            <button
                              type="button"
                              className="btn btn-sm"
                              data-testid={`admin-sim-fail-${attempt.id}`}
                              style={{ color: "var(--warn)", borderColor: "#f5b7b1" }}
                              disabled={busyId === attempt.id}
                              onClick={() => void handleReconcile(attempt.id, "failed")}
                            >
                              Simulate Failed (Test)
                            </button>
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        )}
        {billsNextCursor && (
          <div style={{ display: "flex", justifyContent: "center", paddingTop: "8px" }}>
            <button
              type="button"
              className="btn btn-sm"
              disabled={loadingMoreBills}
              onClick={() => void handleLoadMoreBills()}
            >
              {loadingMoreBills ? "Loading..." : "Load more paid bills"}
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
