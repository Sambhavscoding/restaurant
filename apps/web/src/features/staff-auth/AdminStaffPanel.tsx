"use client";

import { apiFetch } from "@/lib/api-fetch";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import { API_PATHS, type StaffMemberDto, type StaffRole } from "@restaurant/shared";

export function AdminStaffPanel() {
  const [staff, setStaff] = useState<StaffMemberDto[]>([]);
  const [email, setEmail] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [role, setRole] = useState<StaffRole>("waiter");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  const loadStaff = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch(API_PATHS.STAFF_MEMBERS, {
        credentials: "include",
        cache: "no-store",
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error?.message ?? "Admin sign-in required");
      }
      setStaff(data.staff as StaffMemberDto[]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load staff");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadStaff();
  }, [loadStaff]);

  async function handleCreate(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      const res = await apiFetch(API_PATHS.STAFF_MEMBERS, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
        },
        credentials: "include",
        body: JSON.stringify({ email, displayName, role }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error?.message ?? "Failed to create staff");
      }
      setEmail("");
      setDisplayName("");
      await loadStaff();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Create failed");
    }
  }

  async function handleDeactivate(staffId: string) {
    setError(null);
    const res = await apiFetch(`${API_PATHS.STAFF_MEMBERS}/${staffId}/deactivate`, {
      method: "POST",
      headers: { "X-Requested-With": "fetch" },
      credentials: "include",
    });
    if (!res.ok) {
      const data = await res.json().catch(() => ({}));
      setError(data?.error?.message ?? "Deactivation failed");
      return;
    }
    await loadStaff();
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "24px" }}>
      <section className="card" style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
        <h2>Provision Staff Member</h2>
        {error && <div className="alert alert-error">{error}</div>}
        <form
          onSubmit={handleCreate}
          style={{
            display: "grid",
            gridTemplateColumns: "1.2fr 1fr 0.8fr auto",
            gap: "12px",
            alignItems: "end",
          }}
        >
          <label className="field">
            <span className="field-label">Email</span>
            <input
              className="input"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="staff@restaurant.example"
            />
          </label>
          <label className="field">
            <span className="field-label">Display Name</span>
            <input
              className="input"
              type="text"
              required
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="Kabir Sharma"
            />
          </label>
          <label className="field">
            <span className="field-label">Role</span>
            <select
              className="select"
              value={role}
              onChange={(e) => setRole(e.target.value as StaffRole)}
            >
              <option value="waiter">Waiter</option>
              <option value="kitchen">Kitchen</option>
              <option value="admin">Admin</option>
            </select>
          </label>
          <button type="submit" className="btn btn-primary" style={{ height: "44px" }}>
            Add Staff Account
          </button>
        </form>
      </section>

      <section className="card" style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
        <h2>Staff Directory</h2>
        {loading ? (
          <p className="meta">Loading...</p>
        ) : (
          <div className="data-table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Role</th>
                  <th>Email</th>
                  <th>Status</th>
                  <th style={{ textAlign: "right" }}>Action</th>
                </tr>
              </thead>
              <tbody>
                {staff.map((m) => (
                  <tr key={m.id}>
                    <td style={{ fontWeight: 500 }}>{m.displayName}</td>
                    <td style={{ textTransform: "capitalize", color: "var(--muted)" }}>{m.role}</td>
                    <td className="mono" style={{ fontSize: "13px", color: "var(--muted)" }}>
                      {m.email}
                    </td>
                    <td>
                      <span className={`pill ${m.isActive ? "pill-green" : "pill-neutral"}`}>
                        {m.isActive ? "Active" : "Deactivated"}
                      </span>
                    </td>
                    <td style={{ textAlign: "right" }}>
                      {m.isActive ? (
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => void handleDeactivate(m.id)}
                        >
                          Deactivate
                        </button>
                      ) : (
                        <span className="meta">—</span>
                      )}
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
