"use client";

import { apiFetch } from "@/lib/api-fetch";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import {
  API_PATHS,
  type OutletDto,
  type StaffMemberDto,
  type TableDto,
} from "@restaurant/shared";
import { CardListSkeleton } from "@/components/Skeletons";

export function AdminTablesPanel() {
  const [outlet, setOutlet] = useState<OutletDto | null>(null);
  const [outletName, setOutletName] = useState("");
  const [gstRateBps, setGstRateBps] = useState("500");
  const [aiChatEnabled, setAiChatEnabled] = useState(true);
  const [timezone, setTimezone] = useState("Asia/Kolkata");
  const [tables, setTables] = useState<TableDto[]>([]);
  const [waiters, setWaiters] = useState<StaffMemberDto[]>([]);
  const [tableNumber, setTableNumber] = useState("");
  const [assignedWaiterId, setAssignedWaiterId] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [outletRes, staffRes] = await Promise.all([
        apiFetch(API_PATHS.ADMIN_OUTLET, { credentials: "include", cache: "no-store" }),
        apiFetch(API_PATHS.STAFF_MEMBERS, { credentials: "include", cache: "no-store" }),
      ]);
      const outletData = await outletRes.json();
      if (!outletRes.ok) {
        throw new Error(outletData?.error?.message ?? "Failed to load outlet & tables");
      }
      setOutlet(outletData.outlet as OutletDto);
      setOutletName((outletData.outlet as OutletDto).name);
      setGstRateBps(String((outletData.outlet as OutletDto).gstRateBps ?? 500));
      setAiChatEnabled((outletData.outlet as OutletDto).aiChatEnabled !== false);
      setTimezone((outletData.outlet as OutletDto).timezone ?? "Asia/Kolkata");
      setTables(outletData.tables as TableDto[]);

      if (staffRes.ok) {
        const staffData = await staffRes.json();
        const activeWaiters = (staffData.staff as StaffMemberDto[]).filter(
          (s) => s.isActive && s.role === "waiter"
        );
        setWaiters(activeWaiters);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load setup data");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  async function handleUpdateOutlet(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch(API_PATHS.ADMIN_OUTLET, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
        },
        credentials: "include",
        body: JSON.stringify({
          name: outletName,
          gstRateBps: Number(gstRateBps),
          aiChatEnabled,
          timezone,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message ?? "Failed to update outlet");
      setNotice("Outlet name updated.");
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Update failed");
    }
  }

  async function handleCreateTable(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch(API_PATHS.ADMIN_TABLES, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
        },
        credentials: "include",
        body: JSON.stringify({
          tableNumber,
          assignedWaiterId: assignedWaiterId || null,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data?.error?.message ?? "Failed to create table");
      setTableNumber("");
      setAssignedWaiterId("");
      setNotice("Table created with a new QR token.");
      await loadData();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Create failed");
    }
  }

  async function handleAssignWaiter(tableId: string, waiterId: string) {
    setError(null);
    setNotice(null);
    const res = await apiFetch(`${API_PATHS.ADMIN_TABLES}/${tableId}`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        "X-Requested-With": "fetch",
      },
      credentials: "include",
      body: JSON.stringify({ assignedWaiterId: waiterId || null }),
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setError(data?.error?.message ?? "Failed to update waiter assignment");
      return;
    }
    await loadData();
  }

  async function handleRegenerateQr(table: TableDto) {
    const confirmed = window.confirm(
      `Regenerating the QR code for Table ${table.tableNumber} will immediately invalidate the printed QR code. Continue?`
    );
    if (!confirmed) return;

    setError(null);
    setNotice(null);
    const res = await apiFetch(`${API_PATHS.ADMIN_TABLES}/${table.id}/regenerate-qr`, {
      method: "POST",
      headers: { "X-Requested-With": "fetch" },
      credentials: "include",
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setError(data?.error?.message ?? "Failed to regenerate QR");
      return;
    }
    setNotice(`QR token regenerated for Table ${table.tableNumber}.`);
    await loadData();
  }

  async function handleToggleActive(table: TableDto) {
    setError(null);
    setNotice(null);
    const action = table.isActive ? "deactivate" : "reactivate";
    const res = await apiFetch(`${API_PATHS.ADMIN_TABLES}/${table.id}/${action}`, {
      method: "POST",
      headers: { "X-Requested-With": "fetch" },
      credentials: "include",
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setError(data?.error?.message ?? `Failed to ${action} table`);
      return;
    }
    await loadData();
  }

  function tableBadgeClass(t: TableDto) {
    if (!t.isActive) return "pill pill-neutral";
    if (t.status === "Occupied") return "pill pill-neutral";
    if (t.status === "Needs cleaning") return "pill pill-amber";
    return "pill pill-green";
  }

  function formatStatusLabel(t: TableDto) {
    if (!t.isActive) return "Deactivated";
    return t.status;
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "24px" }}>
      {error && <div className="alert alert-error">{error}</div>}
      {notice && <div className="alert alert-success">{notice}</div>}

      <section className="card" style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", flexWrap: "wrap" }}>
          <h2>Outlet Configuration</h2>
          {outlet && (
            <span className="pill pill-green">
              Active Tables: {outlet.activeTableCount}
            </span>
          )}
        </div>

        {loading && !outlet ? (
          <CardListSkeleton count={2} label="Loading outlet..." />
        ) : outlet ? (
          <form onSubmit={handleUpdateOutlet} style={{ display: "flex", flexDirection: "column", gap: "20px" }}>
            <div className="grid-2" style={{ gap: "16px" }}>
              <label className="field">
                <span className="field-label">Outlet Name</span>
                <input
                  className="input"
                  type="text"
                  required
                  value={outletName}
                  onChange={(e) => setOutletName(e.target.value)}
                  placeholder="Outlet name"
                />
              </label>

              <label className="field">
                <span className="field-label">Timezone</span>
                <input
                  className="input mono"
                  type="text"
                  value={timezone}
                  onChange={(e) => setTimezone(e.target.value)}
                  placeholder="Asia/Kolkata"
                  style={{ background: "var(--surface-subtle)" }}
                />
              </label>

              <label className="field">
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                  <span className="field-label">GST (bps)</span>
                  <span className="mono" style={{ fontSize: "12px", color: "var(--primary)", fontWeight: 600 }}>
                    {gstRateBps || 0} = {(Number(gstRateBps) / 100).toFixed(1)}%
                  </span>
                </div>
                <input
                  className="input"
                  type="number"
                  min="0"
                  max="2800"
                  value={gstRateBps}
                  onChange={(e) => setGstRateBps(e.target.value)}
                />
                <span className="meta" style={{ fontSize: "12px" }}>
                  {outlet.gstNotice || "Enter basis points (0–2800). Applied to dine-in food and beverage bills."}
                </span>
              </label>

              <div className="field" style={{ justifyContent: "flex-end" }}>
                <div className="toggle-row">
                  <div>
                    <div style={{ fontSize: "14px", fontWeight: 600 }}>AI Waiter Chat Enabled</div>
                    <div className="meta" style={{ fontSize: "12px" }}>
                      Allow guests to ask menu &amp; allergen questions
                    </div>
                  </div>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={aiChatEnabled}
                    data-checked={aiChatEnabled ? "true" : "false"}
                    className="toggle-switch"
                    onClick={() => setAiChatEnabled((prev) => !prev)}
                  >
                    <span className="toggle-knob" />
                  </button>
                </div>
              </div>
            </div>

            <div style={{ display: "flex", justifyContent: "flex-end", borderTop: "1px solid var(--border)", paddingTop: "16px" }}>
              <button type="submit" className="btn btn-primary">
                Save Outlet
              </button>
            </div>
          </form>
        ) : null}
      </section>

      <section className="card" style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
        <h2>Add Table</h2>
        <form
          onSubmit={handleCreateTable}
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr auto",
            gap: "12px",
            alignItems: "end",
          }}
        >
          <label className="field">
            <span className="field-label">Table Number</span>
            <input
              className="input"
              type="text"
              required
              value={tableNumber}
              onChange={(e) => setTableNumber(e.target.value)}
              placeholder="T1"
            />
          </label>
          <label className="field">
            <span className="field-label">Assigned Waiter</span>
            <select
              className="select"
              value={assignedWaiterId}
              onChange={(e) => setAssignedWaiterId(e.target.value)}
            >
              <option value="">Unassigned waiter</option>
              {waiters.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.displayName} ({w.email})
                </option>
              ))}
            </select>
          </label>
          <button type="submit" className="btn btn-primary" style={{ height: "44px" }}>
            Add Table
          </button>
        </form>
      </section>

      <section className="card" style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: "12px", flexWrap: "wrap" }}>
          <h2>Tables &amp; QR Management</h2>
          <div style={{ display: "flex", alignItems: "center", gap: "12px" }}>
            <span className="meta">{tables.length} tables</span>
            <Link
              href="/admin/setup/qr"
              className="btn btn-sm"
              data-testid="open-printable-qr-link"
            >
              Printable QR Codes
            </Link>
          </div>
        </div>

        {loading ? (
          <CardListSkeleton count={3} label="Loading tables..." />
        ) : tables.length === 0 ? (
          <p className="meta">
            No tables configured yet. Add your first table above.
          </p>
        ) : (
          <div className="grid-2" style={{ gap: "16px" }}>
            {tables.map((t) => (
              <div
                key={t.id}
                style={{
                  background: "var(--bg)",
                  border: "1px solid var(--border)",
                  borderRadius: "10px",
                  padding: "16px",
                  display: "flex",
                  flexDirection: "column",
                  gap: "12px",
                  opacity: t.isActive ? 1 : 0.72,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px" }}>
                  <strong style={{ fontSize: "16px" }}>{t.tableNumber}</strong>
                  <span className={tableBadgeClass(t)}>
                    {formatStatusLabel(t)}
                  </span>
                </div>

                <div className="meta" style={{ fontSize: "12px", wordBreak: "break-all" }}>
                  QR Join Path:{" "}
                  <code className="mono" style={{ color: "var(--text)" }}>
                    /join?table={t.qrToken}
                  </code>
                </div>

                {t.isActive && (
                  <label className="field">
                    <span style={{ fontSize: "12px", fontWeight: 600, color: "var(--muted)" }}>
                      Assigned Waiter
                    </span>
                    <select
                      className="select"
                      value={t.assignedWaiterId ?? ""}
                      onChange={(e) => void handleAssignWaiter(t.id, e.target.value)}
                      style={{ padding: "8px 12px", fontSize: "14px" }}
                    >
                      <option value="">Unassigned waiter</option>
                      {waiters.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.displayName}
                        </option>
                      ))}
                    </select>
                  </label>
                )}

                <div style={{ display: "flex", gap: "8px", marginTop: "auto" }}>
                  {t.isActive && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      style={{ flex: 1 }}
                      onClick={() => handleRegenerateQr(t)}
                    >
                      Regenerate QR
                    </button>
                  )}
                  <button
                    type="button"
                    className={`btn btn-sm${!t.isActive ? " btn-primary" : ""}`}
                    onClick={() => handleToggleActive(t)}
                  >
                    {t.isActive ? "Deactivate" : "Reactivate"}
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
