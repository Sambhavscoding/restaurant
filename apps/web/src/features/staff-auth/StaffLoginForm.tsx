"use client";

import { useState, type FormEvent } from "react";
import { API_PATHS, type StaffSessionDto } from "@restaurant/shared";

export function StaffLoginForm() {
  const [step, setStep] = useState<"email" | "otp" | "done">("email");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [session, setSession] = useState<StaffSessionDto | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  async function handleRequestOtp(e: FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch(API_PATHS.STAFF_AUTH_REQUEST_OTP, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
        },
        credentials: "include",
        body: JSON.stringify({ email }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error?.message ?? "Failed to request code");
      }
      setMessage(data.message);
      setStep("otp");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed");
    } finally {
      setLoading(false);
    }
  }

  async function handleVerifyOtp(e: FormEvent) {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(API_PATHS.STAFF_AUTH_VERIFY_OTP, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
        },
        credentials: "include",
        body: JSON.stringify({ email, code }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error?.message ?? "Verification failed");
      }
      setSession(data.session as StaffSessionDto);
      setStep("done");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Verification failed");
    } finally {
      setLoading(false);
    }
  }

  async function handleLogout() {
    await fetch(API_PATHS.STAFF_AUTH_LOGOUT, {
      method: "POST",
      headers: { "X-Requested-With": "fetch" },
      credentials: "include",
    });
    setSession(null);
    setCode("");
    setStep("email");
  }

  if (step === "done" && session) {
    return (
      <div className="card">
        <h2>Signed In ({session.role})</h2>
        <p className="meta">
          {session.displayName} · {session.email}
        </p>
        <div style={{ marginTop: "1rem", display: "flex", gap: "0.75rem" }}>
          {session.role === "admin" && (
            <a className="btn" href="/admin/setup">
              Admin Staff Setup
            </a>
          )}
          <button type="button" className="btn" onClick={() => void handleLogout()}>
            Sign Out
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="card">
      <h2>Staff Sign-In</h2>
      <p className="meta" style={{ marginBottom: "1rem" }}>
        Owner-provisioned accounts only. No public staff registration.
      </p>

      {error && <p className="badge badge-warn" style={{ marginBottom: "0.75rem" }}>{error}</p>}
      {message && <p className="badge badge-ok" style={{ marginBottom: "0.75rem" }}>{message}</p>}

      {step === "email" ? (
        <form onSubmit={handleRequestOtp} style={{ display: "grid", gap: "0.75rem" }}>
          <label>
            Work Email
            <input
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="staff@restaurant.example"
              style={{ width: "100%", padding: "0.5rem", marginTop: "0.25rem" }}
            />
          </label>
          <button type="submit" className="btn" disabled={loading}>
            {loading ? "Sending..." : "Send 6-Digit Code"}
          </button>
        </form>
      ) : (
        <form onSubmit={handleVerifyOtp} style={{ display: "grid", gap: "0.75rem" }}>
          <label>
            6-Digit Email Code
            <input
              type="text"
              inputMode="numeric"
              pattern="\d{6}"
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="123456"
              style={{ width: "100%", padding: "0.5rem", marginTop: "0.25rem" }}
            />
          </label>
          <div style={{ display: "flex", gap: "0.5rem" }}>
            <button type="submit" className="btn" disabled={loading}>
              {loading ? "Verifying..." : "Verify & Sign In"}
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => setStep("email")}
              disabled={loading}
            >
              Change Email
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
