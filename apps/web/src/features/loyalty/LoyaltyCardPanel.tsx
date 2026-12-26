"use client";

import { apiFetch } from "@/lib/api-fetch";

import { useCallback, useEffect, useState } from "react";
import { Check } from "lucide-react";
import { API_PATHS, type LoyaltyCardDto, type RewardTier } from "@restaurant/shared";
import {
  MaskReveal,
  PulseButton,
  triggerHaptic,
} from "@/components/motion/primitives";

export function LoyaltyCardPanel() {
  const [mode, setMode] = useState<"access" | "enroll">("access");
  const [restaurantSlug, setRestaurantSlug] = useState("bistro-demo");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [otpSent, setOtpSent] = useState(false);
  const [marketingConsentChecked, setMarketingConsentChecked] = useState(false);
  const [cardMarketingOptedIn, setCardMarketingOptedIn] = useState(false);
  const [card, setCard] = useState<LoyaltyCardDto | null>(null);
  const [billIdForRedeem, setBillIdForRedeem] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<string | null>(null);

  const loadExistingSessionCard = useCallback(async () => {
    try {
      const res = await apiFetch(API_PATHS.LOYALTY_CARD, {
        credentials: "include",
        cache: "no-store",
      });
      if (res.ok) {
        const data = await res.json();
        const loaded = (data.card ?? null) as LoyaltyCardDto | null;
        setCard(loaded);
        setCardMarketingOptedIn(Boolean(loaded?.marketingConsent?.optedIn));
      }
    } catch {
      // not verified yet
    }
  }, []);

  useEffect(() => {
    void loadExistingSessionCard();
  }, [loadExistingSessionCard]);

  async function handleRequestOtp() {
    if (busyAction) return;
    setBusyAction("otp-req");
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch(API_PATHS.LOYALTY_OTP_REQUEST, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
        },
        credentials: "include",
        body: JSON.stringify({
          restaurantSlug,
          phone,
          email,
          purpose: mode,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error?.message ?? "Could not send verification code.");
        return;
      }
      setOtpSent(true);
      triggerHaptic(16);
      setNotice("Verification code sent to your email.");
    } finally {
      setBusyAction(null);
    }
  }

  async function handleVerifyOtp() {
    if (busyAction) return;
    setBusyAction("otp-verify");
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch(API_PATHS.LOYALTY_OTP_VERIFY, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
        },
        credentials: "include",
        body: JSON.stringify({
          restaurantSlug,
          phone,
          code,
          purpose: mode,
          marketingConsent: marketingConsentChecked,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error?.message ?? "Invalid verification code.");
        return;
      }
      const verifiedCard = data.card as LoyaltyCardDto;
      setCard(verifiedCard);
      setCardMarketingOptedIn(Boolean(verifiedCard.marketingConsent?.optedIn));
      setOtpSent(false);
      setCode("");
      triggerHaptic([18, 36, 18]);
      setNotice(mode === "enroll" ? "Loyalty card created!" : "Card unlocked.");
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSaveMarketingConsent(nextOptedIn: boolean) {
    if (!card || busyAction) return;
    setBusyAction("marketing");
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch(API_PATHS.LOYALTY_MARKETING_CONSENT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
        },
        credentials: "include",
        body: JSON.stringify({ optedIn: nextOptedIn }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error?.message ?? "Could not update marketing preferences.");
        return;
      }
      const updatedCard = data.card as LoyaltyCardDto;
      setCard(updatedCard);
      setCardMarketingOptedIn(Boolean(updatedCard.marketingConsent?.optedIn));
      triggerHaptic(16);
      setNotice(
        updatedCard.marketingConsent?.optedIn
          ? "Marketing offers preference saved (opted in)."
          : "You have opted out of marketing offers."
      );
    } finally {
      setBusyAction(null);
    }
  }

  async function handleRedeem(rewardTier: RewardTier) {
    if (!card || busyAction) return;
    setBusyAction(`redeem-${rewardTier}`);
    setError(null);
    setNotice(null);
    try {
      const idempotencyKey =
        typeof crypto !== "undefined" && "randomUUID" in crypto
          ? crypto.randomUUID()
          : `redeem-${rewardTier}-${Date.now()}`;
      const res = await apiFetch(API_PATHS.LOYALTY_REDEEM, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
        },
        credentials: "include",
        body: JSON.stringify({
          billId: billIdForRedeem.trim(),
          rewardTier,
          idempotencyKey,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error?.message ?? "Redemption failed.");
        return;
      }
      setCard(data.card as LoyaltyCardDto);
      triggerHaptic([18, 40, 22]);
      setNotice(`Redeemed ${rewardTier} reward.`);
    } finally {
      setBusyAction(null);
    }
  }

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
      {error && <div className="alert alert-error">{error}</div>}
      {notice && <div className="alert alert-success">{notice}</div>}

      {!card ? (
        <section className="card" style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
          <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
            <button
              type="button"
              className={`btn btn-sm ${mode === "access" ? "btn-primary" : ""}`}
              onClick={() => setMode("access")}
            >
              Access Existing Card
            </button>
            <button
              type="button"
              className={`btn btn-sm ${mode === "enroll" ? "btn-primary" : ""}`}
              onClick={() => setMode("enroll")}
            >
              Enroll New Card
            </button>
          </div>

          <label className="field">
            <span className="field-label">Restaurant Slug</span>
            <input
              className="input mono"
              type="text"
              value={restaurantSlug}
              onChange={(e) => setRestaurantSlug(e.target.value)}
              placeholder="bistro-demo"
            />
          </label>

          <label className="field">
            <span className="field-label">Primary Phone Number</span>
            <input
              className="input"
              type="tel"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              placeholder="+91 98765 43210"
            />
          </label>

          <label className="field">
            <span className="field-label">Email Address (for one-time code)</span>
            <input
              className="input"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="you@example.com"
            />
          </label>

          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "6px",
              padding: "10px 12px",
              background: "var(--bg)",
              border: "1px solid var(--border)",
              borderRadius: "8px",
            }}
          >
            <label style={{ display: "flex", alignItems: "flex-start", gap: "8px", fontSize: "13px", cursor: "pointer" }}>
              <input
                type="checkbox"
                data-testid="loyalty-marketing-consent-checkbox"
                checked={marketingConsentChecked}
                onChange={(e) => setMarketingConsentChecked(e.target.checked)}
                style={{ marginTop: "3px" }}
              />
              <span>
                Send me offers and updates from {restaurantSlug.trim() || "this restaurant"} (optional)
              </span>
            </label>
            <p className="meta" style={{ fontSize: "12px", margin: 0 }} data-testid="loyalty-marketing-consent-help">
              We use your contact details for your loyalty card. Offers are sent only if you tick this, and you can opt out any time.
            </p>
          </div>

          <PulseButton
            className="btn btn-primary btn-lg btn-full"
            disabled={Boolean(busyAction)}
            onClick={() => void handleRequestOtp()}
          >
            {busyAction === "otp-req" ? (
              <><span className="spinner" /> Sending...</>
            ) : (
              "Send Email Verification Code"
            )}
          </PulseButton>

          {otpSent && (
            <div style={{ display: "flex", gap: "8px", paddingTop: "8px", borderTop: "1px solid var(--border)" }}>
              <input
                className="input mono"
                type="text"
                inputMode="numeric"
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="6-digit OTP"
                style={{ flex: 1, minHeight: "48px", textAlign: "center", fontWeight: 600 }}
              />
              <PulseButton
                className="btn btn-primary"
                disabled={Boolean(busyAction)}
                onClick={() => void handleVerifyOtp()}
                style={{ minHeight: "48px" }}
              >
                {busyAction === "otp-verify" ? <><span className="spinner" /> Sending...</> : "Verify Code"}
              </PulseButton>
            </div>
          )}
        </section>
      ) : (
        <MaskReveal direction="up">
        <section className="card" style={{ display: "flex", flexDirection: "column", gap: "18px" }}>
          <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
            <div>
              <h2>Your Loyalty Card</h2>
              <p className="meta" style={{ fontSize: "12px" }}>{card.verifiedEmail}</p>
            </div>
            <span className="pill pill-green" style={{ fontSize: "13px", padding: "5px 12px" }}>
              {card.stampCount} Stamps
            </span>
          </div>

          <div
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(5, minmax(0, 1fr))",
              gap: "8px",
              padding: "14px",
              background: "var(--bg)",
              border: "1px solid var(--border)",
              borderRadius: "10px",
            }}
          >
            {Array.from({ length: 10 }).map((_, idx) => {
              const filled = idx < card.stampCount;
              const stampCircle = (
                <div
                  style={{
                    aspectRatio: "1",
                    borderRadius: "9999px",
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "center",
                    fontSize: "13px",
                    fontWeight: 700,
                    background: filled ? "var(--primary)" : "var(--surface)",
                    color: filled ? "#ffffff" : "var(--muted)",
                    border: `1px solid ${filled ? "var(--primary)" : "var(--border)"}`,
                  }}
                >
                  {filled ? <Check size={16} /> : idx + 1}
                </div>
              );
              return filled ? (
                <MaskReveal key={idx} direction="radial" delay={idx * 0.04}>
                  {stampCircle}
                </MaskReveal>
              ) : (
                <div key={idx}>{stampCircle}</div>
              );
            })}
          </div>

          <div className="alert alert-amber" style={{ fontSize: "12px" }}>
            {card.configNotice}
          </div>

          <div
            style={{
              display: "flex",
              flexDirection: "column",
              gap: "8px",
              padding: "12px",
              background: "var(--bg)",
              border: "1px solid var(--border)",
              borderRadius: "8px",
            }}
          >
            <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
              <strong style={{ fontSize: "13px" }}>Marketing Offers Preference</strong>
              <span
                className={`pill ${card.marketingConsent?.optedIn ? "pill-green" : "pill-neutral"}`}
                data-testid="loyalty-marketing-status"
              >
                {card.marketingConsent?.optedIn ? "Opted in" : "Opted out"}
              </span>
            </div>
            <label style={{ display: "flex", alignItems: "flex-start", gap: "8px", fontSize: "13px", cursor: "pointer" }}>
              <input
                type="checkbox"
                data-testid="loyalty-card-marketing-checkbox"
                checked={cardMarketingOptedIn}
                onChange={(e) => setCardMarketingOptedIn(e.target.checked)}
                style={{ marginTop: "3px" }}
              />
              <span>
                Send me offers and updates from {card.restaurantName ?? (restaurantSlug.trim() || "this restaurant")} (optional)
              </span>
            </label>
            <p className="meta" style={{ fontSize: "12px", margin: 0 }}>
              We use your contact details for your loyalty card. Offers are sent only if you tick this, and you can opt out any time.
            </p>
            <button
              type="button"
              className="btn btn-sm"
              data-testid="loyalty-marketing-save-btn"
              disabled={Boolean(busyAction)}
              onClick={() => void handleSaveMarketingConsent(cardMarketingOptedIn)}
              style={{ minHeight: "44px" }}
            >
              {busyAction === "marketing" ? <><span className="spinner" /> Sending...</> : "Save Preference"}
            </button>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
            <input
              className="input mono"
              type="text"
              value={billIdForRedeem}
              onChange={(e) => setBillIdForRedeem(e.target.value)}
              placeholder="Bill ID for redemption"
              style={{ minHeight: "48px" }}
            />
            <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
              <PulseButton
                className="btn btn-sm"
                disabled={card.stampCount < 5 || !billIdForRedeem.trim() || Boolean(busyAction)}
                onClick={() => void handleRedeem("5_stamp")}
                style={{ minHeight: "48px" }}
              >
                {busyAction === "redeem-5_stamp" ? <><span className="spinner" /> Sending...</> : "Redeem 5-Stamp Reward"}
              </PulseButton>
              <PulseButton
                className="btn btn-sm"
                disabled={card.stampCount < 10 || !billIdForRedeem.trim() || Boolean(busyAction)}
                onClick={() => void handleRedeem("10_stamp")}
                style={{ minHeight: "48px" }}
              >
                {busyAction === "redeem-10_stamp" ? <><span className="spinner" /> Sending...</> : "Redeem 10-Stamp Reward"}
              </PulseButton>
            </div>
          </div>

          <div style={{ borderTop: "1px solid var(--border)", paddingTop: "14px" }}>
            <h3 style={{ fontSize: "14px", fontWeight: 600, marginBottom: "8px" }}>
              Stamp History ({card.ledger.length})
            </h3>
            {card.ledger.length === 0 ? (
              <p className="meta">
                Earn 1 stamp per day on qualifying paid bills.
              </p>
            ) : (
              <ul className="list" style={{ fontSize: "13px" }}>
                {card.ledger.map((entry) => (
                  <li key={entry.id}>
                    {entry.earnedDate}: {entry.delta > 0 ? `+${entry.delta}` : entry.delta} stamp
                    {Math.abs(entry.delta) === 1 ? "" : "s"}
                    {entry.billId
                      ? ` (Bill #${entry.billId.slice(0, 8)})`
                      : entry.entryType === "enroll"
                        ? " (Enrollment)"
                        : ""}
                  </li>
                ))}
              </ul>
            )}
          </div>
        </section>
        </MaskReveal>
      )}
    </div>
  );
}
