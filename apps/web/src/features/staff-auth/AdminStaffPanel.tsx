"use client";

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
      const res = await fetch(API_PATHS.STAFF_MEMBERS, {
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
      const res = await fetch(API_PATHS.STAFF_MEMBERS, {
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
    const res = await fetch(`${API_PATHS.STAFF_MEMBERS}/${staffId}/deactivate`, {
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
    <div style={{ display: "grid", gap: "1rem" }}>
      <div className="card">
        <h2>Provision Staff Member</h2>
        {error && <p className="badge badge-warn" style={{ marginBottom: "0.75rem" }}>{error}</p>}
        <form onSubmit={handleCreate} style={{ display: "grid", gap: "0.75rem", marginTop: "0.5rem" }}>
          <input
            type="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="Email address"
            style={{ padding: "0.5rem" }}
          />
          <input
            type="text"
            required
            value={displayName}
            onChange={(e) => setDisplayName(e.target.value)}
            placeholder="Display name"
            style={{ padding: "0.5rem" }}
          />
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as StaffRole)}
            style={{ padding: "0.5rem" }}
          >
            <option value="waiter">Waiter</option>
            <option value="kitchen">Kitchen</option>
            <option value="admin">Admin</option>
          </select>
          <button type="submit" className="btn">
            Add Staff Account
          </button>
        </form>
      </div>

      <div className="card">
        <h2>Staff Directory</h2>
        {loading ? (
          <p className="meta">Loading...</p>
        ) : (
          <ul className="list">
            {staff.map((m) => (
              <li key={m.id} style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <span>
                  <strong>{m.displayName}</strong> ({m.role}) — {m.email} ·{" "}
                  {m.isActive ? "Active" : "Deactivated"}
                </span>
                {m.isActive && (
                  <button
                    type="button"
                    className="btn"
                    onClick={() => void handleDeactivate(m.id)}
                  >
                    Deactivate
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
