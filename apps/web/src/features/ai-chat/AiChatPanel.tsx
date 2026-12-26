"use client";

import { apiFetch } from "@/lib/api-fetch";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { motion, useReducedMotion } from "motion/react";
import { Bell, BellRing, Check, Plus } from "lucide-react";
import {
  API_PATHS,
  type AiChatQuickReply,
  type AiChatResponse,
  type CartProposalDto,
  type SupportedLanguage,
  type TableCartDto,
} from "@restaurant/shared";
import { ConnectionStatusBanner } from "@/components/ConnectionStatusBanner";
import {
  IconMorph,
  PulseButton,
  triggerHaptic,
} from "@/components/motion/primitives";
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
  const prefersReduced = useReducedMotion();
  const [language, setLanguage] = useState<SupportedLanguage>("en");
  const [message, setMessage] = useState("");
  const [cart, setCart] = useState<TableCartDto | null>(null);
  const [turns, setTurns] = useState<ChatTurn[]>([]);
  const [confirmedProposalIds, setConfirmedProposalIds] = useState<Set<string>>(() => new Set());
  const [confirmingProposalId, setConfirmingProposalId] = useState<string | null>(null);
  const [callingWaiter, setCallingWaiter] = useState(false);
  const [waiterConfirmed, setWaiterConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const sendingRef = useRef(false);

  const loadCart = useCallback(async () => {
    const res = await apiFetch(API_PATHS.CART_CURRENT, {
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
    void loadCart();
  }, [loadCart]);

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
      const res = await apiFetch(API_PATHS.SERVICE_REQUESTS_GUEST, {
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
      setWaiterConfirmed(true);
      triggerHaptic(18);
      setTimeout(() => setWaiterConfirmed(false), 1800);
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
      const res = await apiFetch(API_PATHS.AI_CHAT, {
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
      const res = await apiFetch(API_PATHS.CART_APPLY_PROPOSAL, {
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
      if (res.status === 409 && data.latestCart) {
        setCart(data.latestCart as TableCartDto);
        setError(data?.error?.message ?? "Cart changed. Please ask again to confirm with the latest cart.");
        return;
      }
      if (!res.ok) {
        setError(data?.error?.message ?? "Could not apply proposal. Try Tap Menu.");
        return;
      }
      setConfirmedProposalIds((prev) => new Set(prev).add(proposal.id));
      setCart(data.cart as TableCartDto);
      triggerHaptic(18);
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
    <div style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
      <ConnectionStatusBanner state={realtimeState} />
      <div style={{ display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between" }}>
        <select
          className="select"
          value={language}
          onChange={(e) => setLanguage(e.target.value as SupportedLanguage)}
          aria-label="Chat Language"
          style={{ width: "auto", padding: "6px 10px", fontSize: "13px" }}
        >
          <option value="en">English</option>
          <option value="hi">हिन्दी</option>
          <option value="bn">বাংলা</option>
          <option value="hinglish">Hinglish</option>
        </select>

        <div style={{ display: "flex", gap: "8px" }}>
          <PulseButton
            className="btn btn-sm"
            confirmed={waiterConfirmed}
            disabled={callingWaiter}
            onClick={() => void handleCallWaiter()}
            style={{ minHeight: "44px" }}
          >
            <IconMorph iconKey={waiterConfirmed ? "bell-ring" : "bell"}>
              {waiterConfirmed ? <BellRing size={15} /> : <Bell size={15} />}
            </IconMorph>
            <span>
              {callingWaiter ? "Sending..." : waiterConfirmed ? "Notified" : "Call Waiter"}
            </span>
          </PulseButton>
          <Link href="/table/cart" className="btn btn-primary btn-sm" style={{ minHeight: "44px" }}>
            Cart ({cart?.items.reduce((s, i) => s + i.quantity, 0) ?? 0})
          </Link>
        </div>
      </div>

      {cart && cart.items.length > 0 && (
        <div className="card-compact" style={{ padding: "10px 14px", fontSize: "13px" }}>
          <strong>In Cart ({cart.items.reduce((s, i) => s + i.quantity, 0)}):</strong>{" "}
          <span className="meta">{cart.items.map((i) => `${i.quantity}x ${i.nameEn}`).join(", ")}</span>
        </div>
      )}

      {allergyHeld && (
        <div
          className="alert alert-error"
          role="alert"
          style={{ justifyContent: "space-between", flexWrap: "wrap" }}
        >
          <span>
            <strong>Allergy Check Hold Active:</strong> Ordering is paused while your waiter checks with the kitchen.
          </span>
          <button
            type="button"
            className="btn btn-sm"
            disabled={callingWaiter}
            onClick={() => void handleCallWaiter()}
          >
            {callingWaiter ? "Calling..." : "Call Waiter"}
          </button>
        </div>
      )}

      {error && <div className="alert alert-error" role="alert">{error}</div>}
      {notice && <div className="alert alert-success">{notice}</div>}

      <section className="card-compact" style={{ display: "flex", flexDirection: "column", gap: "14px" }}>
        {turns.length === 0 ? (
          <p className="meta" style={{ fontSize: "14px" }}>
            Ask about dishes, prices, or propose items in English, Hindi, Hinglish, or Bengali. You confirm every cart change.
          </p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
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
                <motion.div
                  key={turn.id}
                  initial={{ opacity: 0, y: prefersReduced ? 0 : 4 }}
                  animate={{ opacity: 1, y: 0 }}
                  transition={{ duration: prefersReduced ? 0.1 : 0.18 }}
                  style={{
                    padding: "12px 14px",
                    borderRadius: "10px",
                    background:
                      turn.role === "user" ? "var(--surface-subtle)" : "var(--bg)",
                    border: "1px solid var(--border)",
                    fontSize: "14px",
                  }}
                >
                  <div>
                    <strong>{turn.role === "user" ? "You" : "Assistant"}:</strong> {turn.text}
                  </div>
                  {turn.allergyNotice && (
                    <div className="alert alert-amber" style={{ marginTop: "8px", fontSize: "12px" }}>
                      {turn.allergyNotice}
                    </div>
                  )}
                  {proposal && (
                    <div style={{ marginTop: "10px", display: "flex", flexDirection: "column", gap: "8px" }}>
                      <ul className="list" style={{ fontSize: "13px" }}>
                        {proposal.summaryLines.map((line, i) => (
                          <li key={i}>{line}</li>
                        ))}
                      </ul>
                      <PulseButton
                        className="btn btn-primary btn-sm"
                        confirmed={isConfirmed}
                        disabled={!canConfirm}
                        onClick={() => void handleConfirmProposal(proposal)}
                        style={{ minHeight: "48px" }}
                      >
                        {confirmingProposalId === proposal.id ? (
                          <><span className="spinner" /> Sending...</>
                        ) : isConfirmed ? (
                          <>
                            <IconMorph iconKey={`prop-ok-${proposal.id}`}>
                              <Check size={15} />
                            </IconMorph>
                            <span>Added to Cart</span>
                          </>
                        ) : !isLatestTurn || !versionMatches ? (
                          "Superseded"
                        ) : (
                          <>
                            <IconMorph iconKey={`prop-plus-${proposal.id}`}>
                              <Plus size={15} />
                            </IconMorph>
                            <span>Confirm &amp; Add to Cart</span>
                          </>
                        )}
                      </PulseButton>
                    </div>
                  )}
                  {turn.quickReplies && turn.quickReplies.length > 0 && isLatestTurn && (
                    <div style={{ marginTop: "10px", display: "flex", gap: "6px", flexWrap: "wrap" }}>
                      {turn.quickReplies.map((qr) => (
                        <button
                          key={qr.message}
                          type="button"
                          className="btn btn-sm"
                          disabled={sending}
                          onClick={() => void sendChatMessage(qr.message)}
                        >
                          + {qr.label}
                        </button>
                      ))}
                    </div>
                  )}
                  {turn.fallbackToTapMenu && (
                    <div style={{ marginTop: "8px" }}>
                      <Link href="/table/menu" className="pill pill-green">
                        Open Tap-to-Order Menu →
                      </Link>
                    </div>
                  )}
                </motion.div>
              );
            })}
          </div>
        )}

        {aiChatDisabled ? (
          <div className="alert alert-amber" role="alert">
            <span>
              AI chat is currently disabled for this restaurant. Please use the{" "}
              <Link href="/table/menu" style={{ fontWeight: 600, textDecoration: "underline" }}>
                Tap-to-Order Menu
              </Link>{" "}
              or tap <strong>Call Waiter</strong> above.
            </span>
          </div>
        ) : (
          <div style={{ display: "flex", gap: "8px" }}>
            <input
              className="input"
              type="text"
              value={message}
              disabled={sending}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Ask about menu or say e.g. 'Add 2 Paneer Tikka'"
              style={{ flex: 1, minWidth: 0, padding: "10px 12px", fontSize: "14px" }}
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
