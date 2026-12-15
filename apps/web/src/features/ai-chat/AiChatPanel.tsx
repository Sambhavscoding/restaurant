"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import {
  API_PATHS,
  type AiChatQuickReply,
  type AiChatResponse,
  type CartProposalDto,
  type SupportedLanguage,
  type TableCartDto,
} from "@restaurant/shared";
import { ConnectionStatusBanner } from "@/components/ConnectionStatusBanner";
import { useRealtime } from "@/lib/realtime/useRealtime";

interface ChatTurn {
  id: string;
  role: "user" | "assistant";
  text: string;
  proposal?: CartProposalDto | null;
  allergyNotice?: string | null;
  fallbackToTapMenu?: boolean;
  quickReplies?: AiChatQuickReply[];
}

export function AiChatPanel() {
  const [language, setLanguage] = useState<SupportedLanguage>("en");
  const [message, setMessage] = useState("");
  const [cart, setCart] = useState<TableCartDto | null>(null);
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [confirmedProposalIds, setConfirmedProposalIds] = useState<Set<string>>(() => new Set());
  const [confirmingProposalId, setConfirmingProposalId] = useState<string | null>(null);
  const [callingWaiter, setCallingWaiter] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);

  const loadCart = useCallback(async () => {
    const res = await fetch(API_PATHS.CART_CURRENT, {
      credentials: "include",
      cache: "no-store",
    });
    if (res.ok) {
      const data = await res.json();
      const loaded = data.cart as TableCartDto;
      setCart(loaded);
      return { cartVersion: loaded.version };
    }
  }, []);

  const realtimeState = useRealtime({
    actorType: "guest",
    onFetchSnapshot: loadCart,
    onEvent: (event) => {
      if (
        event.type === "cart.updated" ||
        event.type === "table.moved" ||
        event.type === "table.allergy_hold_changed"
      ) {
        void loadCart();
      }
    },
  });

  useEffect(() => {
    function handleVisibilityChange() {
      if (document.visibilityState === "visible") {
        void loadCart();
      }
    }
    document.addEventListener("visibilitychange", handleVisibilityChange);
    return () => document.removeEventListener("visibilitychange", handleVisibilityChange);
  }, [loadCart]);

  async function handleCallWaiter() {
    if (callingWaiter) return;
    setCallingWaiter(true);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(API_PATHS.SERVICE_REQUESTS_GUEST, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
        },
        credentials: "include",
        body: JSON.stringify({ requestType: "call_waiter" }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error?.message ?? "Could not notify waiter.");
        return;
      }
      setNotice("Waiter notified! They will be right with you.");
    } catch {
      setError("Network error while calling waiter.");
    } finally {
      setCallingWaiter(false);
    }
  }

  async function sendChatMessage(rawText: string) {
    const clean = rawText.trim();
    if (!clean || sendingRef.current) return;
    sendingRef.current = true;
    setSending(true);
    setError(null);
    setNotice(null);

    const recentHistory = turns.slice(-6).map((t) => ({
      role: t.role,
      content: t.text,
    }));

    setTurns((prev) => [
      ...prev,
      { id: `u-${Date.now()}`, role: "user", text: clean },
    ]);
    if (rawText === message) {
      setMessage("");
    }

    try {
      const res = await fetch(API_PATHS.AI_CHAT, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
        },
        credentials: "include",
        body: JSON.stringify({
          message: clean,
          language,
          baseCartVersion: cart?.version ?? 0,
          history: recentHistory,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error?.message ?? "Assistant unavailable. Please use Tap Menu.");
        return;
      }
      const chatRes = data as AiChatResponse;
      setTurns((prev) => [
        ...prev,
        {
          id: `a-${Date.now()}`,
          role: "assistant",
          text: chatRes.reply,
          proposal: chatRes.proposal,
          allergyNotice: chatRes.allergyNotice,
          fallbackToTapMenu: chatRes.fallbackToTapMenu,
          quickReplies: chatRes.quickReplies,
        },
      ]);
      if (chatRes.intent === "allergy_question") {
        void loadCart();
      }
    } catch {
      setError("Network error while contacting assistant. Please use Tap Menu.");
    } finally {
      sendingRef.current = false;
      setSending(false);
    }
  }

  async function handleConfirmProposal(proposal: CartProposalDto) {
    if (confirmingProposalId || confirmedProposalIds.has(proposal.id)) return;
    setConfirmingProposalId(proposal.id);
    setError(null);
    setNotice(null);
    try {
      const res = await fetch(API_PATHS.CART_APPLY_PROPOSAL, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Requested-With": "fetch",
        },
        credentials: "include",
        body: JSON.stringify({
          proposalId: proposal.id,
          expectedVersion: cart?.version ?? proposal.baseCartVersion,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        setError(data?.error?.message ?? "Could not apply proposal. Try Tap Menu.");
        return;
      }
      setConfirmedProposalIds((prev) => new Set(prev).add(proposal.id));
      setCart(data.cart as TableCartDto);
      setNotice("Proposed items added to your table cart!");
    } catch {
      setError("Network error while adding proposal to cart.");
    } finally {
      setConfirmingProposalId(null);
    }
  }

  const latestTurnIndex = turns.length - 1;
  const allergyHeld = Boolean(cart?.allergyHold);
  const aiChatDisabled = cart?.aiChatEnabled === false;

  return (
    <div style={{ display: "grid", gap: "1rem" }}>
      <ConnectionStatusBanner state={realtimeState} />
      <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap", alignItems: "center" }}>
        <Link href="/table/menu" className="btn">
          ← Tap-to-Order Menu
        </Link>
        <Link href="/table/cart" className="btn">
          View Cart ({cart?.items.reduce((s, i) => s + i.quantity, 0) ?? 0})
        </Link>
        <button
          type="button"
          className="btn"
          disabled={callingWaiter}
          onClick={() => void handleCallWaiter()}
        >
          {callingWaiter ? "Calling Waiter..." : "Call Waiter"}
        </button>
        <select
          value={language}
          onChange={(e) => setLanguage(e.target.value as SupportedLanguage)}
          aria-label="Chat Language"
          style={{ padding: "0.4rem" }}
        >
          <option value="en">English</option>
          <option value="hi">हिन्दी</option>
          <option value="bn">বাংলা</option>
          <option value="hinglish">Hinglish</option>
        </select>
      </div>

      {allergyHeld && (
        <div
          className="banner"
          role="alert"
          style={{ display: "flex", justifyContent: "space-between", alignItems: "center", flexWrap: "wrap", gap: "0.5rem" }}
        >
          <span>
            <strong>Allergy Check Hold Active:</strong> Ordering is paused while your waiter checks with the kitchen.
          </span>
          <button
            type="button"
            className="btn"
            disabled={callingWaiter}
            onClick={() => void handleCallWaiter()}
          >
            {callingWaiter ? "Calling..." : "Call Waiter"}
          </button>
        </div>
      )}

      {error && <p className="badge badge-warn" role="alert">{error}</p>}
      {notice && <p className="badge badge-ok">{notice}</p>}

      <section className="card" style={{ display: "grid", gap: "0.75rem" }}>
        <h2>Menu Assistant</h2>
        {turns.length === 0 ? (
          <p style={{ color: "var(--muted)", fontSize: "0.9rem" }}>
            Ask about dishes, prices, or propose items in English, Hindi, Hinglish, or Bengali. You confirm every cart change.
          </p>
        ) : (
          <div style={{ display: "grid", gap: "0.6rem" }}>
            {turns.map((turn, idx) => {
              const proposal = turn.proposal;
              const isConfirmed = proposal ? confirmedProposalIds.has(proposal.id) : false;
              const isLatestTurn = idx === latestTurnIndex;
              const versionMatches =
                proposal && cart ? cart.version === proposal.baseCartVersion : true;
              const canConfirm =
                Boolean(proposal) &&
                !isConfirmed &&
                isLatestTurn &&
                versionMatches &&
                !allergyHeld &&
                confirmingProposalId !== proposal?.id;

              return (
                <div
                  key={turn.id}
                  style={{
                    padding: "0.65rem",
                    borderRadius: "8px",
                    background:
                      turn.role === "user" ? "var(--surface-alt, #f5f0e8)" : "var(--surface, #fff)",
                    border: "1px solid var(--border)",
                  }}
                >
                  <strong>{turn.role === "user" ? "You" : "Assistant"}:</strong> {turn.text}
                  {turn.allergyNotice && (
                    <p style={{ fontSize: "0.85rem", color: "var(--accent)", marginTop: "0.35rem" }}>
                      {turn.allergyNotice}
                    </p>
                  )}
                  {proposal && (
                    <div style={{ marginTop: "0.5rem", display: "grid", gap: "0.4rem" }}>
                      <ul style={{ paddingLeft: "1.1rem", fontSize: "0.88rem", color: "var(--muted)" }}>
                        {proposal.summaryLines.map((line, i) => (
                          <li key={i}>{line}</li>
                        ))}
                      </ul>
                      <button
                        type="button"
                        className="btn btn-primary"
                        disabled={!canConfirm}
                        onClick={() => void handleConfirmProposal(proposal)}
                      >
                        {isConfirmed
                          ? "Added to Cart"
                          : confirmingProposalId === proposal.id
                            ? "Adding..."
                            : !isLatestTurn || !versionMatches
                              ? "Superseded"
                              : "Confirm & Add to Cart"}
                      </button>
                    </div>
                  )}
                  {turn.quickReplies && turn.quickReplies.length > 0 && isLatestTurn && (
                    <div style={{ marginTop: "0.5rem", display: "flex", gap: "0.4rem", flexWrap: "wrap" }}>
                      {turn.quickReplies.map((qr) => (
                        <button
                          key={qr.message}
                          type="button"
                          className="btn"
                          disabled={sending}
                          onClick={() => void sendChatMessage(qr.message)}
                        >
                          + {qr.label}
                        </button>
                      ))}
                    </div>
                  )}
                  {turn.fallbackToTapMenu && (
                    <div style={{ marginTop: "0.4rem" }}>
                      <Link href="/table/menu" className="badge">
                        Open Tap-to-Order Menu →
                      </Link>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {aiChatDisabled ? (
          <div className="banner" role="alert">
            AI chat is currently disabled for this restaurant. Please use the{" "}
            <Link href="/table/menu">Tap-to-Order Menu</Link> or tap <strong>Call Waiter</strong> above.
          </div>
        ) : (
          <div style={{ display: "flex", gap: "0.5rem", flexWrap: "wrap" }}>
            <input
              type="text"
              value={message}
              disabled={sending}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Ask about menu or say e.g. 'Add 2 Paneer Tikka'"
              style={{ padding: "0.45rem", flex: "1 1 200px", minWidth: 0 }}
              onKeyDown={(e) => {
                if (e.key === "Enter") void sendChatMessage(message);
              }}
            />
            <button
              type="button"
              className="btn btn-primary"
              disabled={sending || !message.trim()}
              onClick={() => void sendChatMessage(message)}
            >
              {sending ? "Sending..." : "Send"}
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
