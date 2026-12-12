"use client";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import {
  API_PATHS,
  type OutletDto,
  type StaffMemberDto,
  type TableDto,
} from "@restaurant/shared";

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
        fetch(API_PATHS.ADMIN_OUTLET, { credentials: "include", cache: "no-store" }),
        fetch(API_PATHS.STAFF_MEMBERS, { credentials: "include", cache: "no-store" }),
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
      const res = await fetch(API_PATHS.ADMIN_OUTLET, {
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
      const res = await fetch(API_PATHS.ADMIN_TABLES, {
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
    const res = await fetch(`${API_PATHS.ADMIN_TABLES}/${tableId}`, {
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
    const res = await fetch(`${API_PATHS.ADMIN_TABLES}/${table.id}/regenerate-qr`, {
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
    const res = await fetch(`${API_PATHS.ADMIN_TABLES}/${table.id}/${action}`, {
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

  return (
    <div style={{ display: "grid", gap: "1rem", marginTop: "1rem" }}>
      {error && <p className="badge badge-warn">{error}</p>}
      {notice && <p className="badge badge-ok">{notice}</p>}

      <div className="card">
        <h2>Outlet Configuration</h2>
        {loading && !outlet ? (
          <p>Loading outlet...</p>
        ) : outlet ? (
          <form
            onSubmit={handleUpdateOutlet}
            style={{ display: "flex", flexWrap: "wrap", gap: "0.75rem", alignItems: "center", marginTop: "0.5rem" }}
          >
            <input
              type="text"
              required
              value={outletName}
              onChange={(e) => setOutletName(e.target.value)}
              placeholder="Outlet name"
              style={{ padding: "0.5rem", flex: "1 1 220px" }}
            />
            <label style={{ display: "flex", alignItems: "center", gap: "0.35rem", fontSize: "0.85rem" }}>
              <span>GST (bps):</span>
              <input
                type="number"
                min="0"
                max="2800"
                value={gstRateBps}
                onChange={(e) => setGstRateBps(e.target.value)}
                style={{ padding: "0.45rem", width: "80px" }}
              />
              <span style={{ color: "var(--muted)" }}>
                ({(Number(gstRateBps) / 100).toFixed(1)}% — {outlet.gstNotice})
              </span>
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: "0.35rem", fontSize: "0.85rem" }}>
              <input
                type="checkbox"
                checked={aiChatEnabled}
                onChange={(e) => setAiChatEnabled(e.target.checked)}
              />
              <span>AI Waiter Chat Enabled</span>
            </label>
            <label style={{ display: "flex", alignItems: "center", gap: "0.35rem", fontSize: "0.85rem" }}>
              <span>Timezone:</span>
              <input
                type="text"
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                placeholder="Asia/Kolkata"
                style={{ padding: "0.45rem", width: "140px" }}
              />
            </label>
            <span className="badge badge-ok">
              Active Tables: {outlet.activeTableCount}
            </span>
            <button type="submit" className="btn">
              Save Outlet
            </button>
          </form>
        ) : null}
      </div>

      <div className="card">
        <h2>Add Table</h2>
        <form
          onSubmit={handleCreateTable}
          style={{ display: "flex", flexWrap: "wrap", gap: "0.75rem", marginTop: "0.5rem" }}
        >
          <input
            type="text"
            required
            value={tableNumber}
            onChange={(e) => setTableNumber(e.target.value)}
            placeholder="Table number (e.g. T1)"
            style={{ padding: "0.5rem", flex: "1 1 160px" }}
          />
          <select
            value={assignedWaiterId}
            onChange={(e) => setAssignedWaiterId(e.target.value)}
            style={{ padding: "0.5rem", flex: "1 1 200px" }}
          >
            <option value="">Unassigned waiter</option>
            {waiters.map((w) => (
              <option key={w.id} value={w.id}>
                {w.displayName} ({w.email})
              </option>
            ))}
          </select>
          <button type="submit" className="btn">
            Add Table
          </button>
        </form>
      </div>

      <div className="card">
        <h2>Tables &amp; QR Management ({tables.length})</h2>
        {loading ? (
          <p>Loading tables...</p>
        ) : tables.length === 0 ? (
          <p style={{ color: "var(--muted)", marginTop: "0.5rem" }}>
            No tables configured yet. Add your first table above.
          </p>
        ) : (
          <ul style={{ listStyle: "none", display: "grid", gap: "0.75rem", marginTop: "0.75rem" }}>
            {tables.map((t) => (
              <li
                key={t.id}
                style={{
                  border: "1px solid var(--border)",
                  borderRadius: "8px",
                  padding: "0.75rem",
                  display: "grid",
                  gap: "0.5rem",
                  opacity: t.isActive ? 1 : 0.65,
                }}
              >
                <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "0.5rem", flexWrap: "wrap" }}>
                  <div>
                    <strong>Table {t.tableNumber}</strong>{" "}
                    <span className={`badge ${t.isActive ? "badge-ok" : "badge-warn"}`}>
                      {t.isActive ? t.status : "Deactivated"}
                    </span>
                  </div>
                  <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
                    {t.isActive && (
                      <button
                        type="button"
                        className="btn"
                        onClick={() => handleRegenerateQr(t)}
                      >
                        Regenerate QR
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn"
                      onClick={() => handleToggleActive(t)}
                    >
                      {t.isActive ? "Deactivate" : "Reactivate"}
                    </button>
                  </div>
                </div>

                <div style={{ fontSize: "0.85rem", color: "var(--muted)", wordBreak: "break-all" }}>
                  QR Join Path: <code>/join?table={t.qrToken}</code>
                </div>

                {t.isActive && (
                  <label style={{ display: "flex", gap: "0.5rem", alignItems: "center", fontSize: "0.9rem" }}>
                    <span>Assigned Waiter:</span>
                    <select
                      value={t.assignedWaiterId ?? ""}
                      onChange={(e) => void handleAssignWaiter(t.id, e.target.value)}
                      style={{ padding: "0.35rem" }}
                    >
                      <option value="">Unassigned</option>
                      {waiters.map((w) => (
                        <option key={w.id} value={w.id}>
                          {w.displayName}
                        </option>
                      ))}
                    </select>
                  </label>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
