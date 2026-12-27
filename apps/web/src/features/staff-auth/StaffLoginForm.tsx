"use client";

import { apiFetch } from "@/lib/api-fetch";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Link from "next/link";
import {
  AlertCircle,
  CheckCircle2,
  FlaskConical,
} from "lucide-react";
import { API_PATHS, type StaffSessionDto } from "@restaurant/shared";

const RESEND_COOLDOWN_SECONDS = 60;

export function StaffLoginForm() {
  const [step, setStep] = useState<"email" | "otp" | "done">("email");
  const [email, setEmail] = useState("");
  const [digits, setDigits] = useState<string[]>(["", "", "", "", "", ""]);
  const [session, setSession] = useState<StaffSessionDto | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [resendSeconds, setResendSeconds] = useState(0);
  const inputRefs = useRef<Array<HTMLInputElement | null>>([]);

  useEffect(() => {
    if (resendSeconds <= 0) return;
    const timer = window.setInterval(() => {
      setResendSeconds((prev) => (prev > 0 ? prev - 1 : 0));
    }, 1000);
    return () => window.clearInterval(timer);
  }, [resendSeconds > 0]);

  const code = digits.join("");

  async function requestOtpForEmail() {
    setLoading(true);
    setError(null);
    setMessage(null);
    try {
      const res = await apiFetch(API_PATHS.STAFF_AUTH_REQUEST_OTP, {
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
      setMessage(data.message ?? "If an active staff account exists, a one-time code has been sent.");
      setDigits(["", "", "", "", "", ""]);
      setResendSeconds(RESEND_COOLDOWN_SECONDS);
      setStep("otp");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Request failed");
    } finally {
      setLoading(false);
    }
  }

  async function handleRequestOtp(e: FormEvent) {
    e.preventDefault();
    await requestOtpForEmail();
  }

  async function handleVerifyOtp(e: FormEvent) {
    e.preventDefault();
    if (code.length !== 6) {
      setError("Please enter all 6 digits.");
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch(API_PATHS.STAFF_AUTH_VERIFY_OTP, {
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
    await apiFetch(API_PATHS.STAFF_AUTH_LOGOUT, {
      method: "POST",
      headers: { "X-Requested-With": "fetch" },
      credentials: "include",
    });
    setSession(null);
    setDigits(["", "", "", "", "", ""]);
    setMessage(null);
    setError(null);
    setStep("email");
  }

  function handleDigitChange(index: number, value: string) {
    const cleaned = value.replace(/\D/g, "");
    if (!cleaned) {
      const next = [...digits];
      next[index] = "";
      setDigits(next);
      return;
    }
    if (cleaned.length > 1) {
      const chars = cleaned.slice(0, 6).split("");
      const next = ["", "", "", "", "", ""];
      chars.forEach((ch, idx) => {
        next[idx] = ch;
      });
      setDigits(next);
      const focusIdx = Math.min(chars.length, 5);
      inputRefs.current[focusIdx]?.focus();
      return;
    }
    const next = [...digits];
    next[index] = cleaned;
    setDigits(next);
    if (index < 5) {
      inputRefs.current[index + 1]?.focus();
    }
  }

  function handleDigitKeyDown(index: number, e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === "Backspace" && !digits[index] && index > 0) {
      inputRefs.current[index - 1]?.focus();
    }
  }

  if (step === "done" && session) {
    const primaryDestination =
      session.role === "admin"
        ? { href: "/admin/setup", label: "Admin Staff Setup" }
        : session.role === "kitchen"
          ? { href: "/kitchen", label: "Open Kitchen Queue" }
          : { href: "/waiter", label: "Open My Tables" };

    return (
      <article className="auth-card">
        <div style={{ display: "flex", flexDirection: "column", gap: "16px", alignItems: "flex-start" }}>
          <span className="pill pill-amber">
            <FlaskConical size={14} />
            Test mode
          </span>

          <div
            style={{
              width: "48px",
              height: "48px",
              borderRadius: "9999px",
              background: "var(--primary-soft)",
              color: "var(--primary)",
              display: "flex",
              alignItems: "center",
              justifyContent: "center",
            }}
          >
            <CheckCircle2 size={26} />
          </div>

          <div>
            <h1
              style={{
                fontSize: "28px",
                fontWeight: 700,
                letterSpacing: "-0.35px",
                lineHeight: "36px",
              }}
            >
              Signed In ({session.role})
            </h1>
            <p className="meta" style={{ fontSize: "14px", marginTop: "4px" }}>
              {session.displayName} · {session.email}
            </p>
          </div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
          <Link href={primaryDestination.href} className="btn btn-primary btn-lg btn-full">
            {primaryDestination.label}
          </Link>
          <button
            type="button"
            className="btn btn-lg btn-full"
            onClick={() => void handleLogout()}
          >
            Sign Out
          </button>
        </div>
      </article>
    );
  }

  return (
    <article className="auth-card">
      <div style={{ display: "flex", flexDirection: "column", gap: "8px", alignItems: "flex-start" }}>
        <span className="pill pill-amber">
          <FlaskConical size={14} />
          Test mode
        </span>
        <h1
          style={{
            fontSize: "28px",
            fontWeight: 700,
            letterSpacing: "-0.35px",
            lineHeight: "36px",
          }}
        >
          Staff Sign-In
        </h1>
        <p style={{ fontSize: "14px", lineHeight: "20px", color: "var(--muted)" }}>
          Owner-provisioned accounts only. No public staff registration.
        </p>
      </div>

      <div style={{ minHeight: "44px", display: "flex", alignItems: "center" }}>
        {error ? (
          <div className="alert alert-error" style={{ width: "100%" }}>
            <AlertCircle size={16} style={{ flexShrink: 0 }} />
            <span>{error}</span>
          </div>
        ) : message ? (
          <div className="alert alert-success" style={{ width: "100%" }}>
            <CheckCircle2 size={16} style={{ flexShrink: 0 }} />
            <span>{message}</span>
          </div>
        ) : null}
      </div>

      {step === "email" ? (
        <form
          onSubmit={handleRequestOtp}
          style={{ display: "flex", flexDirection: "column", gap: "20px" }}
        >
          <label className="field">
            <span className="field-label">Work Email</span>
            <input
              className="input"
              type="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="staff@restaurant.example"
              style={{ minHeight: "48px" }}
            />
          </label>
          <button
            type="submit"
            className="btn btn-primary btn-lg btn-full"
            disabled={loading}
          >
            {loading ? (
              <><span className="spinner" /> Sending...</>
            ) : (
              "Send 6-Digit Code"
            )}
          </button>
        </form>
      ) : (
        <form
          onSubmit={handleVerifyOtp}
          style={{ display: "flex", flexDirection: "column", gap: "20px" }}
        >
          <div className="field">
            <span className="field-label">6-Digit Email Code</span>
            <div
              style={{
                display: "grid",
                gridTemplateColumns: "repeat(6, minmax(0, 1fr))",
                gap: "8px",
              }}
            >
              {digits.map((digit, idx) => (
                <input
                  key={idx}
                  ref={(el) => {
                    inputRefs.current[idx] = el;
                  }}
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  aria-label={`Digit ${idx + 1}`}
                  value={digit}
                  onChange={(e) => handleDigitChange(idx, e.target.value)}
                  onKeyDown={(e) => handleDigitKeyDown(idx, e)}
                  className="input mono"
                  style={{
                    minHeight: "48px",
                    textAlign: "center",
                    fontSize: "18px",
                    fontWeight: 600,
                    padding: "10px 4px",
                    borderColor: error ? "var(--warn)" : undefined,
                  }}
                />
              ))}
            </div>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
            <button
              type="submit"
              className="btn btn-primary btn-lg btn-full"
              disabled={loading}
            >
              {loading ? (
                <><span className="spinner" /> Verifying...</>
              ) : (
                "Verify & Sign In"
              )}
            </button>
            <button
              type="button"
              className="btn btn-lg btn-full"
              onClick={() => void requestOtpForEmail()}
              disabled={loading || resendSeconds > 0}
              aria-live="polite"
            >
              {resendSeconds > 0 ? `Resend code in ${resendSeconds}s` : "Resend Code"}
            </button>
            <button
              type="button"
              className="btn btn-lg btn-full"
              onClick={() => {
                setError(null);
                setMessage(null);
                setResendSeconds(0);
                setStep("email");
              }}
              disabled={loading}
            >
              Change Email
            </button>
          </div>
        </form>
      )}
    </article>
  );
}
