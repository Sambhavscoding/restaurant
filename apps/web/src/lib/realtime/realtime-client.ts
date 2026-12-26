import {
  API_PATHS,
  WS_CLOSE_CODES,
  type RealtimeEventEnvelope,
  type WsServerMessage,
  type WsTicketResponse,
} from "@restaurant/shared";
import { getWebEnvConfig } from "../env";

export type RealtimeActorType = "staff" | "guest";

export type RealtimeConnectionStatus =
  | "connecting"
  | "connected"
  | "reconnecting"
  | "disconnected"
  | "revoked";

export interface SnapshotResult {
  version?: number;
  cartVersion?: number;
}

export interface RealtimeClientState {
  status: RealtimeConnectionStatus;
  revokedMessage: string | null;
  reconnectAttempt: number;
}

export interface WebSocketLike {
  readonly readyState: number;
  onopen: ((ev: unknown) => void) | null;
  onmessage: ((ev: { data: unknown }) => void) | null;
  onclose: ((ev: { code: number; reason?: string }) => void) | null;
  onerror: ((ev: unknown) => void) | null;
  send(data: string): void;
  close(code?: number, reason?: string): void;
}

export interface RealtimeClientDeps {
  actorType: RealtimeActorType;
  wsUrl?: string;
  fetchImpl?: typeof fetch;
  createWebSocket?: (url: string) => WebSocketLike;
  random?: () => number;
  onEvent: (event: RealtimeEventEnvelope) => void;
  onFetchSnapshot: () => Promise<SnapshotResult | void>;
  onStateChange?: (state: RealtimeConnectionStateWithError) => void;
}

export interface RealtimeConnectionStateWithError extends RealtimeClientState {}

const MAX_BACKOFF_MS = 30_000;
const BASE_BACKOFF_MS = 1_000;
const FALLBACK_POLL_MS = 10_000;

export function getRevokedMessage(actorType: RealtimeActorType, closeCode?: number): string {
  if (closeCode === 4003 || actorType === "guest") {
    return "Control was transferred. Please ask the waiter.";
  }
  return "Please sign in again.";
}

export function computeBackoffMs(attempt: number, random: () => number = Math.random): number {
  const exp = Math.min(MAX_BACKOFF_MS, BASE_BACKOFF_MS * Math.pow(2, Math.max(0, attempt)));
  const jitterFactor = 0.5 + 0.5 * Math.min(1, Math.max(0, random()));
  return Math.min(MAX_BACKOFF_MS, Math.round(exp * jitterFactor));
}

function defaultCreateWebSocket(url: string): WebSocketLike {
  return new WebSocket(url) as unknown as WebSocketLike;
}

export class RealtimeClient {
  private readonly actorType: RealtimeActorType;
  private readonly wsUrl: string;
  private readonly fetchImpl: typeof fetch;
  private readonly createWebSocket: (url: string) => WebSocketLike;
  private readonly random: () => number;
  private readonly onEvent: (event: RealtimeEventEnvelope) => void;
  private readonly onFetchSnapshot: () => Promise<SnapshotResult | void>;
  private readonly onStateChange?: (state: RealtimeClientState) => void;

  private ws: WebSocketLike | null = null;
  private started = false;
  private stopped = false;
  private status: RealtimeConnectionStatus = "disconnected";
  private revokedMessage: string | null = null;
  private reconnectAttempt = 0;

  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private fallbackPollTimer: ReturnType<typeof setInterval> | null = null;

  private buffering = false;
  private bufferedEvents: RealtimeEventEnvelope[] = [];
  private lastVersionByChannel = new Map<string, number>();
  private snapshotInFlight = false;

  private onlineHandler: (() => void) | null = null;
  private offlineHandler: (() => void) | null = null;
  private visibilityHandler: (() => void) | null = null;

  constructor(deps: RealtimeClientDeps) {
    this.actorType = deps.actorType;
    this.wsUrl = (deps.wsUrl ?? getWebEnvConfig().wsUrl).replace(/\/+$/, "");
    this.fetchImpl = deps.fetchImpl ?? ((...args) => globalThis.fetch(...args));
    this.createWebSocket = deps.createWebSocket ?? defaultCreateWebSocket;
    this.random = deps.random ?? Math.random;
    this.onEvent = deps.onEvent;
    this.onFetchSnapshot = deps.onFetchSnapshot;
    this.onStateChange = deps.onStateChange;
  }

  getState(): RealtimeClientState {
    return {
      status: this.status,
      revokedMessage: this.revokedMessage,
      reconnectAttempt: this.reconnectAttempt,
    };
  }

  start(): void {
    if (this.started) return;
    this.started = true;
    this.stopped = false;
    this.attachBrowserListeners();
    void this.connect();
  }

  stop(): void {
    this.stopped = true;
    this.started = false;
    this.detachBrowserListeners();
    this.clearReconnectTimer();
    this.stopFallbackPolling();
    if (this.ws) {
      this.ws.onopen = null;
      this.ws.onmessage = null;
      this.ws.onclose = null;
      this.ws.onerror = null;
      try {
        this.ws.close(1000, "Client stopped");
      } catch {
        // ignore close errors
      }
      this.ws = null;
    }
  }

  private setState(status: RealtimeConnectionStatus, revokedMessage: string | null = null): void {
    this.status = status;
    this.revokedMessage = revokedMessage;
    this.onStateChange?.(this.getState());
  }

  private attachBrowserListeners(): void {
    if (typeof window === "undefined") return;
    this.onlineHandler = () => {
      if (this.stopped) return;
      void this.triggerSnapshotRefresh();
      if (this.status !== "connected" && this.status !== "connecting") {
        this.clearReconnectTimer();
        this.reconnectAttempt = 0;
        void this.connect();
      }
    };
    window.addEventListener("online", this.onlineHandler);

    this.offlineHandler = () => {
      if (this.stopped || this.status === "revoked") return;
      if (this.ws) {
        this.ws.onopen = null;
        this.ws.onmessage = null;
        this.ws.onclose = null;
        this.ws.onerror = null;
        try {
          this.ws.close(1000, "Browser offline");
        } catch {
          // ignore close errors
        }
        this.ws = null;
      }
      this.scheduleReconnect();
    };
    window.addEventListener("offline", this.offlineHandler);

    if (typeof document !== "undefined") {
      this.visibilityHandler = () => {
        if (this.stopped) return;
        if (document.visibilityState === "visible") {
          void this.triggerSnapshotRefresh();
          if (this.status !== "connected" && this.status !== "connecting") {
            this.clearReconnectTimer();
            this.reconnectAttempt = 0;
            void this.connect();
          }
        }
      };
      document.addEventListener("visibilitychange", this.visibilityHandler);
    }
  }

  private detachBrowserListeners(): void {
    if (typeof window !== "undefined" && this.onlineHandler) {
      window.removeEventListener("online", this.onlineHandler);
      this.onlineHandler = null;
    }
    if (typeof window !== "undefined" && this.offlineHandler) {
      window.removeEventListener("offline", this.offlineHandler);
      this.offlineHandler = null;
    }
    if (typeof document !== "undefined" && this.visibilityHandler) {
      document.removeEventListener("visibilitychange", this.visibilityHandler);
      this.visibilityHandler = null;
    }
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private startFallbackPolling(): void {
    if (this.fallbackPollTimer !== null || this.stopped || this.status === "revoked") return;
    this.fallbackPollTimer = setInterval(() => {
      if (!this.stopped && this.status !== "connected" && this.status !== "revoked") {
        void this.triggerSnapshotRefresh();
      }
    }, FALLBACK_POLL_MS);
  }

  private stopFallbackPolling(): void {
    if (this.fallbackPollTimer !== null) {
      clearInterval(this.fallbackPollTimer);
      this.fallbackPollTimer = null;
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped || this.status === "revoked" || this.reconnectTimer !== null) return;
    const delayMs = computeBackoffMs(this.reconnectAttempt, this.random);
    this.reconnectAttempt += 1;
    this.setState("reconnecting", null);
    this.startFallbackPolling();
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.stopped && this.status !== "revoked") {
        void this.connect();
      }
    }, delayMs);
  }

  private async triggerSnapshotRefresh(): Promise<SnapshotResult | void> {
    if (this.snapshotInFlight) return undefined;
    this.snapshotInFlight = true;
    try {
      return await this.onFetchSnapshot();
    } finally {
      this.snapshotInFlight = false;
    }
  }

  private async connect(): Promise<void> {
    if (this.stopped) return;
    this.setState(this.reconnectAttempt > 0 ? "reconnecting" : "connecting", null);

    let ticketData: WsTicketResponse;
    try {
      const res = await this.fetchImpl(API_PATHS.WS_TICKETS, {
        method: "POST",
        credentials: "include",
        headers: {
          "X-Requested-With": "fetch",
        },
      });
      if (res.status === 401 || res.status === 403) {
        this.stopFallbackPolling();
        this.clearReconnectTimer();
        const errBody = (await res.json().catch(() => ({}))) as {
          error?: { code?: string; message?: string };
        };
        if (errBody?.error?.code === "GUEST_SESSION_EXPIRED") {
          this.setState(
            "revoked",
            errBody.error.message || "Your table session has ended."
          );
          return;
        }
        this.setState("revoked", getRevokedMessage(this.actorType));
        return;
      }
      if (!res.ok) {
        this.scheduleReconnect();
        return;
      }
      ticketData = (await res.json()) as WsTicketResponse;
    } catch {
      if (!this.stopped) {
        this.scheduleReconnect();
      }
      return;
    }

    if (this.stopped) return;

    const socket = this.createWebSocket(`${this.wsUrl}/ws`);
    this.ws = socket;

    socket.onopen = () => {
      if (this.stopped || this.ws !== socket) return;
      socket.send(JSON.stringify({ type: "auth", ticket: ticketData.ticket }));
    };

    socket.onmessage = (ev) => {
      if (this.stopped || this.ws !== socket) return;
      this.handleMessage(ev.data);
    };

    socket.onerror = () => {
      // onclose will handle reconnect
    };

    socket.onclose = (ev) => {
      if (this.ws !== socket) return;
      this.ws = null;
      this.buffering = false;
      this.bufferedEvents = [];

      if (this.stopped) return;

      if (ev.code === WS_CLOSE_CODES.BILL_PAID) {
        this.stopFallbackPolling();
        this.clearReconnectTimer();
        this.setState("disconnected", null);
        return;
      }

      if (
        ev.code === WS_CLOSE_CODES.STAFF_UNAUTHORIZED ||
        ev.code === WS_CLOSE_CODES.GUEST_CONTROL_REVOKED
      ) {
        this.stopFallbackPolling();
        this.clearReconnectTimer();
        this.setState("revoked", getRevokedMessage(this.actorType, ev.code));
        return;
      }

      this.scheduleReconnect();
    };
  }

  private handleMessage(rawData: unknown): void {
    let msg: WsServerMessage;
    try {
      const text = typeof rawData === "string" ? rawData : String(rawData);
      msg = JSON.parse(text) as WsServerMessage;
    } catch {
      return;
    }

    if (msg.type === "auth_ok") {
      this.reconnectAttempt = 0;
      this.stopFallbackPolling();
      this.setState("connected", null);
      void this.recoverAfterAuth();
      return;
    }

    if (msg.type === "auth_error") {
      this.stopFallbackPolling();
      this.clearReconnectTimer();
      this.setState("revoked", getRevokedMessage(this.actorType));
      return;
    }

    if (msg.type === "event") {
      if (this.buffering) {
        this.bufferedEvents.push(msg.event);
      } else {
        this.applyEventIfNewer(msg.event);
      }
    }
  }

  private async recoverAfterAuth(): Promise<void> {
    this.buffering = true;
    this.bufferedEvents = [];
    try {
      const result = await this.triggerSnapshotRefresh();
      if (result) {
        if (typeof result.version === "number") {
          this.lastVersionByChannel.set("hub", result.version);
        }
        if (typeof result.cartVersion === "number") {
          this.lastVersionByChannel.set("cart", result.cartVersion);
        }
      }
    } catch {
      // Snapshot failed; buffered events will still be processed
    } finally {
      this.buffering = false;
      const toFlush = this.bufferedEvents;
      this.bufferedEvents = [];
      for (const event of toFlush) {
        this.applyEventIfNewer(event);
      }
    }
  }

  private getChannel(event: RealtimeEventEnvelope): string {
    return event.type === "cart.updated" ? "cart" : "hub";
  }

  private applyEventIfNewer(event: RealtimeEventEnvelope): void {
    const channel = this.getChannel(event);
    const lastVersion = this.lastVersionByChannel.get(channel) ?? -1;
    if (event.version <= lastVersion) {
      return;
    }
    this.lastVersionByChannel.set(channel, event.version);
    this.onEvent(event);
  }
}
