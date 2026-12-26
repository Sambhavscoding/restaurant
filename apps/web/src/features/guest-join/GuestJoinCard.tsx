"use client";

import { apiFetch } from "@/lib/api-fetch";

import { useCallback, useEffect, useState, type FormEvent } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { CheckCircle2 } from "lucide-react";
import {
  API_PATHS,
  type GuestJoinInfoResponse,
  type GuestJoinResponse,
} from "@restaurant/shared";
import { MaskReveal, triggerHaptic } from "@/components/motion/primitives";

export function GuestJoinCard() {
  const searchParams = useSearchParams();
  const qrToken = (searchParams.get("table") ?? "").trim();

  const [info, setInfo] = useState<GuestJoinInfoResponse | null>(null);
  const [joined, setJoined] = useState<GuestJoinResponse | null>(null);
  const [invalidToken, setInvalidToken] = useState(false);
  const [code, setCode] = useState("");
  const [phone, setPhone] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const loadInfo = useCallback(async (clearError = true) => {
    if (!qrToken) {
      setInfo(null);
      setInvalidToken(false);
      setError(null);
      setLoading(false);
      return;
    }
    setLoading(true);
    setInvalidToken(false);
    if (clearError) {
      setError(null);
    }
    try {
      const res = await apiFetch(
        `${API_PATHS.GUEST_JOIN_INFO}?table=${encodeURIComponent(qrToken)}`,
        { credentials: "include", cache: "no-store" }
      );
      if (res.status === 404) {
        setInfo(null);
        setInvalidToken(true);
        return;
      }
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error?.message ?? "Unable to load table details");
      }
      setInfo(data as GuestJoinInfoResponse);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to load QR table info");
    } finally {
      setLoading(false);
    }
  }, [qrToken]);

  useEffect(() => {
    void loadInfo();
  }, [loadInfo]);

  async function handleJoin(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await apiFetch(API_PATHS.GUEST_JOIN, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
        },
        credentials: "include",
        body: JSON.stringify({
          qrToken,
          code,
          phone,
        }),
      });
      const data = await res.json();
      if (!res.ok) {
        throw new Error(data?.error?.message ?? "Unable to join table");
      }
      setJoined(data as GuestJoinResponse);
      triggerHaptic(22);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Join failed");
      void loadInfo(false);
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <article className="auth-card" aria-busy="true" aria-label="Checking table QR">
        <div className="skeleton" style={{ width: "84px", height: "22px", borderRadius: "9999px" }} />
        <div className="skeleton" style={{ width: "70%", height: "28px" }} />
        <div className="skeleton" style={{ width: "100%", height: "48px" }} />
        <div className="skeleton" style={{ width: "100%", height: "48px" }} />
      </article>
    );
  }

  if (!qrToken) {
    return (
      <article className="auth-card" data-testid="join-missing-qr">
        <div style={{ display: "flex", flexDirection: "column", gap: "10px", alignItems: "flex-start" }}>
          <h1 style={{ fontSize: "24px", fontWeight: 700, letterSpacing: "-0.3px", lineHeight: "32px" }}>
            Please scan the QR code on your table to start ordering
          </h1>
          <p style={{ fontSize: "14px", color: "var(--muted)", lineHeight: "20px" }}>
            Use your phone camera to scan the QR code on your table. Ask staff if the code is damaged or missing.
          </p>
        </div>
      </article>
    );
  }

  if (invalidToken) {
    return (
      <article className="auth-card" data-testid="join-invalid-qr">
        <div style={{ display: "flex", flexDirection: "column", gap: "10px", alignItems: "flex-start" }}>
          <h1 style={{ fontSize: "24px", fontWeight: 700, letterSpacing: "-0.3px", lineHeight: "32px" }}>
            This table code is not working. Please ask a staff member for help.
          </h1>
          <p style={{ fontSize: "14px", color: "var(--muted)", lineHeight: "20px" }}>
            Please ask your waiter or host to check the table code or seat you at an active table.
          </p>
        </div>
      </article>
    );
  }

  if (joined) {
    return (
      <MaskReveal direction="up">
        <article className="auth-card">
          <div style={{ display: "flex", flexDirection: "column", gap: "12px", alignItems: "flex-start" }}>
            <span className="pill pill-green">
              <CheckCircle2 size={13} />
              Controller for Table {joined.guestSession.tableNumber}
            </span>
            <h1 style={{ fontSize: "24px", fontWeight: 700, letterSpacing: "-0.3px", lineHeight: "32px" }}>
              Welcome to {info?.restaurantName ?? "your table"}
            </h1>
            <p style={{ fontSize: "14px", color: "var(--muted)", lineHeight: "20px" }}>
              You are the controlling guest for this table session. Only your device can browse, edit the cart, submit orders, and pay the bill.
            </p>
          </div>
          {joined.primaryDinerChanged && (
            <div className="alert alert-amber">
              Primary phone number was updated to your number for this session.
            </div>
          )}
          <Link href="/table/menu" className="btn btn-primary btn-lg btn-full">
            Browse Menu &amp; Order
          </Link>
        </article>
      </MaskReveal>
    );
  }

  return (
    <article className="auth-card">
      <div style={{ display: "flex", flexDirection: "column", gap: "8px", alignItems: "flex-start" }}>
        {info && (
          <span className="pill pill-green">Table {info.tableNumber}</span>
        )}
        <h1 style={{ fontSize: "26px", fontWeight: 700, letterSpacing: "-0.35px", lineHeight: "34px" }}>
          {info ? info.restaurantName : "Join Table"}
        </h1>
        <p style={{ fontSize: "14px", color: "var(--muted)", lineHeight: "20px" }}>
          Enter the 4-digit code provided by your waiter to start ordering.
        </p>
      </div>

      {error && <div className="alert alert-error">{error}</div>}

      {info && !info.sessionActive && (
        <div className="alert alert-amber">
          Your waiter hasn&apos;t opened this table session yet. Please ask your waiter to seat you and provide the 4-digit table code.
        </div>
      )}

      {info?.sessionActive && info.hasController && (
        <div className="alert alert-amber">
          This table is already being ordered by another guest. Please ask them or call a waiter.
        </div>
      )}

      {info?.isLocked && (
        <div className="alert alert-error">
          New joins are temporarily locked for this table. Please ask your waiter for a replacement code.
        </div>
      )}

      {info && info.sessionActive && !info.hasController && !info.isLocked && (
        <form onSubmit={handleJoin} style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
          {info.claimWindowOpen && (
            <div className="alert alert-success">
              Control transfer window is open — enter the 4-digit code and your phone number to claim control.
            </div>
          )}
          <label className="field">
            <span className="field-label">4-Digit Table Code (from your waiter)</span>
            <input
              className="input mono"
              type="text"
              inputMode="numeric"
              pattern="\d{4}"
              maxLength={4}
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="4829"
              style={{ minHeight: "48px", fontSize: "20px", fontWeight: 600, letterSpacing: "0.25em", textAlign: "center" }}
            />
          </label>

          <label className="field">
            <span className="field-label">Phone Number (required for table controller)</span>
            <input
              className="input"
              type="tel"
              required
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+91 98765 43210"
              style={{ minHeight: "48px" }}
            />
            <span className="meta" style={{ fontSize: "12px" }}>{info.phoneNotice}</span>
          </label>

          <button type="submit" className="btn btn-primary btn-lg btn-full" disabled={submitting}>
            {submitting ? (
              <><span className="spinner" /> Sending...</>
            ) : (
              "Join & Control Table"
            )}
          </button>
        </form>
      )}
    </article>
  );
}
