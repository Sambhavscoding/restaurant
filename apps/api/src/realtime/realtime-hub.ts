import type { IncomingMessage, Server as HttpServer } from "node:http";
import type { Duplex } from "node:stream";
import { WebSocket, WebSocketServer } from "ws";
import type {
  RealtimeEventEnvelope,
  RealtimeEventType,
  StaffRole,
  WsClientMessage,
  WsServerMessage,
} from "@restaurant/shared";
import type { AppDependencies } from "../app.js";
import type { ConsumedWsTicket, WsTicketsService } from "../modules/ws-tickets/ws-tickets.service.js";
import { logSecurityEvent } from "../security/security-log.js";

const DEFAULT_AUTH_TIMEOUT_MS = 5_000;
const DEFAULT_HEARTBEAT_INTERVAL_MS = 25_000;
const DEFAULT_RECHECK_INTERVAL_MS = 5 * 60_000;
const DEFAULT_MAX_CONCURRENT_PER_IP = 20;
const MAX_TIMEOUT_MS = 2_147_483_647;
export const WS_MAX_PAYLOAD_BYTES = 4096;

export const WS_CLOSE_CODES = {
  HEARTBEAT_TIMEOUT: 4000,
  STAFF_UNAUTHORIZED: 4001,
  GUEST_CONTROL_REVOKED: 4003,
} as const;

export interface RealtimeHubOptions {
  allowedOrigin: string;
  authTimeoutMs?: number;
  heartbeatIntervalMs?: number;
  recheckIntervalMs?: number;
  maxConcurrentPerIp?: number;
}

interface AuthenticatedClient {
  ws: WebSocket;
  actorType: "staff" | "guest";
  restaurantId: string;
  role: StaffRole | "guest";
  staffId: string | null;
  staffSessionId: string | null;
  tableSessionId: string | null;
  tableId: string | null;
  missedPongs: number;
  expiryTimer?: ReturnType<typeof setTimeout>;
}

function normalizeOrigin(origin: string): string {
  try {
    return new URL(origin).origin;
  } catch {
    return origin.trim();
  }
}

export class RealtimeHub {
  private readonly wss: WebSocketServer;
  private readonly clients = new Set<AuthenticatedClient>();
  private readonly pendingAuthTimers = new Set<ReturnType<typeof setTimeout>>();
  private readonly activeConnectionsByIp = new Map<string, number>();
  private readonly allowedOrigin: string;
  private readonly authTimeoutMs: number;
  private readonly heartbeatIntervalMs: number;
  private readonly recheckIntervalMs: number;
  private readonly maxConcurrentPerIp: number;
  private heartbeatTimer?: ReturnType<typeof setInterval>;
  private recheckTimer?: ReturnType<typeof setInterval>;
  private lastVersion = 0;

  constructor(
    private readonly wsTicketsService: Pick<
      WsTicketsService,
      "consumeTicket" | "checkActiveSessions" | "cleanupExpiredTickets"
    >,
    options: RealtimeHubOptions
  ) {
    this.allowedOrigin = normalizeOrigin(options.allowedOrigin);
    this.authTimeoutMs = options.authTimeoutMs ?? DEFAULT_AUTH_TIMEOUT_MS;
    this.heartbeatIntervalMs = options.heartbeatIntervalMs ?? DEFAULT_HEARTBEAT_INTERVAL_MS;
    this.recheckIntervalMs = options.recheckIntervalMs ?? DEFAULT_RECHECK_INTERVAL_MS;
    this.maxConcurrentPerIp = options.maxConcurrentPerIp ?? DEFAULT_MAX_CONCURRENT_PER_IP;
    this.wss = new WebSocketServer({ noServer: true, maxPayload: WS_MAX_PAYLOAD_BYTES });
    this.wss.on("connection", (ws, req) => this.handleConnection(ws, req));
  }

  attach(server: HttpServer): void {
    server.on("upgrade", (req, socket, head) => {
      this.handleUpgrade(req, socket, head);
    });

    if (this.heartbeatIntervalMs > 0) {
      this.heartbeatTimer = setInterval(() => {
        this.runHeartbeat();
      }, this.heartbeatIntervalMs);
    }

    if (this.recheckIntervalMs > 0) {
      this.recheckTimer = setInterval(() => {
        void this.runSessionRecheck();
      }, this.recheckIntervalMs);
    }
  }

  private getClientIp(req?: IncomingMessage): string {
    const forwarded = req?.headers["x-forwarded-for"];
    const first = Array.isArray(forwarded) ? forwarded[0] : forwarded?.split(",")[0];
    return (first?.trim() || req?.socket?.remoteAddress || "unknown").slice(0, 128);
  }

  private handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    const originHeader = req.headers.origin;
    if (!originHeader || normalizeOrigin(originHeader) !== this.allowedOrigin) {
      socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
      socket.destroy();
      return;
    }

    const reqUrl = new URL(req.url ?? "/", "http://localhost");
    if (reqUrl.pathname !== "/ws" && reqUrl.pathname !== "/") {
      socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
      socket.destroy();
      return;
    }

    const clientIp = this.getClientIp(req);
    const currentCount = this.activeConnectionsByIp.get(clientIp) ?? 0;
    if (currentCount >= this.maxConcurrentPerIp) {
      logSecurityEvent({
        event: "ws_oversize_or_rate_closed",
        ip: clientIp,
        actorType: "anonymous",
        route: "WS /ws",
        outcome: "per_ip_limit",
      });
      socket.write("HTTP/1.1 429 Too Many Requests\r\n\r\n");
      socket.destroy();
      return;
    }

    // Any ?ticket=... query param in URL is strictly ignored; auth uses first-message only.
    this.wss.handleUpgrade(req, socket, head, (ws) => {
      this.wss.emit("connection", ws, req);
    });
  }

  private handleConnection(ws: WebSocket, req?: IncomingMessage): void {
    const clientIp = this.getClientIp(req);
    this.activeConnectionsByIp.set(clientIp, (this.activeConnectionsByIp.get(clientIp) ?? 0) + 1);

    let authenticated = false;
    let authenticating = false;
    let clientRecord: AuthenticatedClient | undefined;

    const authTimer = setTimeout(() => {
      if (!authenticated) {
        this.sendJson(ws, {
          type: "auth_error",
          code: "AUTH_TIMEOUT",
          message: "Authentication timed out.",
        });
        ws.close(WS_CLOSE_CODES.STAFF_UNAUTHORIZED, "Authentication timed out.");
      }
    }, this.authTimeoutMs);
    this.pendingAuthTimers.add(authTimer);

    const clearAuthTimer = () => {
      clearTimeout(authTimer);
      this.pendingAuthTimers.delete(authTimer);
    };

    ws.on("message", (raw) => {
      if (authenticated || authenticating) return;
      authenticating = true;

      let parsed: WsClientMessage | undefined;
      try {
        const text = typeof raw === "string" ? raw : raw.toString("utf8");
        parsed = JSON.parse(text) as WsClientMessage;
      } catch {
        clearAuthTimer();
        this.sendJson(ws, {
          type: "auth_error",
          code: "INVALID_MESSAGE",
          message: "Invalid authentication message.",
        });
        ws.close(WS_CLOSE_CODES.STAFF_UNAUTHORIZED, "Authentication failed.");
        return;
      }

      if (!parsed || parsed.type !== "auth" || typeof parsed.ticket !== "string") {
        clearAuthTimer();
        this.sendJson(ws, {
          type: "auth_error",
          code: "INVALID_AUTH",
          message: "First message must be auth.",
        });
        ws.close(WS_CLOSE_CODES.STAFF_UNAUTHORIZED, "Authentication failed.");
        return;
      }

      void this.authenticateSocket(ws, parsed.ticket, clearAuthTimer).then((record) => {
        if (record) {
          authenticated = true;
          clientRecord = record;
        }
      });
    });

    ws.on("error", () => {
      clearAuthTimer();
      logSecurityEvent({
        event: "ws_oversize_or_rate_closed",
        ip: clientIp,
        actorType: clientRecord?.actorType ?? "anonymous",
        actorId: clientRecord?.staffId ?? clientRecord?.tableSessionId ?? undefined,
        restaurantId: clientRecord?.restaurantId,
        route: "WS /ws",
        outcome: "ws_protocol_or_max_payload",
      });
      // ws emits WS_ERR_UNSUPPORTED_MESSAGE_LENGTH (maxPayload) and protocol errors before closing.
    });

    ws.on("pong", () => {
      if (clientRecord) {
        clientRecord.missedPongs = 0;
      }
    });

    ws.on("close", () => {
      clearAuthTimer();
      const nextCount = (this.activeConnectionsByIp.get(clientIp) ?? 1) - 1;
      if (nextCount <= 0) {
        this.activeConnectionsByIp.delete(clientIp);
      } else {
        this.activeConnectionsByIp.set(clientIp, nextCount);
      }
      if (clientRecord) {
        if (clientRecord.expiryTimer) {
          clearTimeout(clientRecord.expiryTimer);
        }
        this.clients.delete(clientRecord);
      }
    });
  }

  private async authenticateSocket(
    ws: WebSocket,
    ticket: string,
    clearAuthTimer: () => void
  ): Promise<AuthenticatedClient | null> {
    try {
      const consumed = await this.wsTicketsService.consumeTicket(ticket);
      clearAuthTimer();

      if (!consumed) {
        logSecurityEvent({
          event: "ws_auth_failed",
          actorType: "anonymous",
          route: "WS /ws",
          outcome: "invalid_ticket",
        });
        this.sendJson(ws, {
          type: "auth_error",
          code: "INVALID_TICKET",
          message: "Authentication failed.",
        });
        ws.close(WS_CLOSE_CODES.STAFF_UNAUTHORIZED, "Authentication failed.");
        return null;
      }

      if (ws.readyState !== WebSocket.OPEN) {
        return null;
      }

      const client = this.registerClient(ws, consumed);
      this.sendJson(ws, {
        type: "auth_ok",
        actorType: client.actorType,
        role: client.role,
        restaurantId: client.restaurantId,
        ...(client.tableSessionId ? { tableSessionId: client.tableSessionId } : {}),
        ...(client.tableId ? { tableId: client.tableId } : {}),
      });
      return client;
    } catch {
      clearAuthTimer();
      this.sendJson(ws, {
        type: "auth_error",
        code: "AUTH_ERROR",
        message: "Authentication failed.",
      });
      ws.close(WS_CLOSE_CODES.STAFF_UNAUTHORIZED, "Authentication failed.");
      return null;
    }
  }

  private registerClient(ws: WebSocket, consumed: ConsumedWsTicket): AuthenticatedClient {
    const client: AuthenticatedClient = {
      ws,
      actorType: consumed.actorType,
      restaurantId: consumed.restaurantId,
      role: consumed.role,
      staffId: consumed.staffId,
      staffSessionId: consumed.staffSessionId,
      tableSessionId: consumed.tableSessionId,
      tableId: consumed.tableId,
      missedPongs: 0,
    };

    if (consumed.sessionExpiresAt) {
      const delayMs = Math.max(0, consumed.sessionExpiresAt.getTime() - Date.now());
      const boundedDelay = Math.min(delayMs, MAX_TIMEOUT_MS);
      client.expiryTimer = setTimeout(() => {
        this.closeClient(client, WS_CLOSE_CODES.STAFF_UNAUTHORIZED, "Session expired.");
      }, boundedDelay);
    }

    this.clients.add(client);
    return client;
  }

  private closeClient(client: AuthenticatedClient, code: number, reason: string): void {
    if (client.expiryTimer) {
      clearTimeout(client.expiryTimer);
      client.expiryTimer = undefined;
    }
    this.clients.delete(client);
    if (client.ws.readyState === WebSocket.OPEN || client.ws.readyState === WebSocket.CONNECTING) {
      client.ws.close(code, reason);
    }
  }

  private runHeartbeat(): void {
    for (const client of [...this.clients]) {
      if (client.ws.readyState !== WebSocket.OPEN) {
        this.closeClient(client, WS_CLOSE_CODES.HEARTBEAT_TIMEOUT, "Socket not open.");
        continue;
      }
      if (client.missedPongs >= 2) {
        this.closeClient(client, WS_CLOSE_CODES.HEARTBEAT_TIMEOUT, "Heartbeat timeout.");
        continue;
      }
      client.missedPongs += 1;
      client.ws.ping();
    }
  }

  async runSessionRecheck(): Promise<void> {
    const staffIds = new Set<string>();
    const tableIds = new Set<string>();
    for (const client of this.clients) {
      if (client.actorType === "staff" && client.staffSessionId) {
        staffIds.add(client.staffSessionId);
      } else if (client.actorType === "guest" && client.tableSessionId) {
        tableIds.add(client.tableSessionId);
      }
    }

    try {
      if (staffIds.size > 0 || tableIds.size > 0) {
        const statuses = await this.wsTicketsService.checkActiveSessions(
          [...staffIds],
          [...tableIds]
        );
        const inactiveStaff = new Set<string>();
        const inactiveGuest = new Set<string>();

        for (const s of statuses) {
          if (!s.isActive) {
            if (s.sessionKind === "staff") inactiveStaff.add(s.sessionId);
            else inactiveGuest.add(s.sessionId);
          }
        }

        for (const client of [...this.clients]) {
          if (
            client.actorType === "staff" &&
            client.staffSessionId &&
            inactiveStaff.has(client.staffSessionId)
          ) {
            this.closeClient(client, WS_CLOSE_CODES.STAFF_UNAUTHORIZED, "Session revoked.");
          } else if (
            client.actorType === "guest" &&
            client.tableSessionId &&
            inactiveGuest.has(client.tableSessionId)
          ) {
            this.closeClient(
              client,
              WS_CLOSE_CODES.GUEST_CONTROL_REVOKED,
              "Control was transferred."
            );
          }
        }
      }
    } catch (err) {
      console.error("[realtime] session recheck failed:", err instanceof Error ? err.message : err);
    }

    try {
      await this.wsTicketsService.cleanupExpiredTickets();
    } catch (err) {
      console.error("[realtime] ticket cleanup failed:", err instanceof Error ? err.message : err);
    }
  }

  private nextVersion(explicitVersion?: number): number {
    const candidate = Math.max(Date.now(), this.lastVersion + 1, explicitVersion ?? 0);
    this.lastVersion = candidate;
    return candidate;
  }

  private sendJson(ws: WebSocket, message: WsServerMessage): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(message));
    }
  }

  private broadcast(
    params: {
      type: RealtimeEventType;
      restaurantId: string;
      tableSessionId?: string;
      tableId?: string;
      version?: number;
      payload: Record<string, unknown>;
    },
    predicate: (client: AuthenticatedClient) => boolean
  ): void {
    const envelope: RealtimeEventEnvelope = {
      type: params.type,
      restaurantId: params.restaurantId,
      version: params.version ?? this.nextVersion(),
      occurredAt: new Date().toISOString(),
      ...(params.tableSessionId ? { tableSessionId: params.tableSessionId } : {}),
      ...(params.tableId ? { tableId: params.tableId } : {}),
      payload: params.payload,
    };

    const msg: WsServerMessage = { type: "event", event: envelope };
    const serialized = JSON.stringify(msg);

    for (const client of this.clients) {
      if (client.restaurantId === params.restaurantId && predicate(client)) {
        if (client.ws.readyState === WebSocket.OPEN) {
          client.ws.send(serialized);
        }
      }
    }
  }

  private isStaffOrMatchingGuest(client: AuthenticatedClient, tableSessionId: string): boolean {
    if (client.actorType === "staff") return true;
    return client.actorType === "guest" && client.tableSessionId === tableSessionId;
  }

  getConnectedClientCount(): number {
    return this.clients.size;
  }

  getGuestTableIds(tableSessionId: string): string[] {
    const ids: string[] = [];
    for (const client of this.clients) {
      if (client.actorType === "guest" && client.tableSessionId === tableSessionId && client.tableId) {
        ids.push(client.tableId);
      }
    }
    return ids;
  }

  getAppHooks(): Pick<
    AppDependencies,
    | "onSessionsRevoked"
    | "tableSessionEvents"
    | "cartEvents"
    | "orderEvents"
    | "serviceRequestEvents"
    | "kitchenEvents"
    | "menuEvents"
    | "paymentEvents"
    | "recoveryEvents"
  > {
    return {
      onSessionsRevoked: (restaurantId, staffId) => {
        for (const client of [...this.clients]) {
          if (
            client.restaurantId === restaurantId &&
            client.actorType === "staff" &&
            client.staffId === staffId
          ) {
            this.closeClient(client, WS_CLOSE_CODES.STAFF_UNAUTHORIZED, "Session revoked.");
          }
        }
      },
      tableSessionEvents: {
        onTableJoinLocked: (event) => {
          this.broadcast(
            {
              type: "table.join_locked",
              restaurantId: event.restaurantId,
              tableSessionId: event.tableSessionId,
              tableId: event.tableId,
              payload: { tableNumber: event.tableNumber },
            },
            (c) => c.actorType === "staff"
          );
        },
        onTableAllergyHoldChanged: (event) => {
          this.broadcast(
            {
              type: "table.allergy_hold_changed",
              restaurantId: event.restaurantId,
              tableSessionId: event.tableSessionId,
              tableId: event.tableId,
              payload: { allergyHold: event.allergyHold },
            },
            (c) => this.isStaffOrMatchingGuest(c, event.tableSessionId)
          );
        },
        onTableMoved: (event) => {
          for (const client of this.clients) {
            if (
              client.restaurantId === event.restaurantId &&
              client.actorType === "guest" &&
              client.tableSessionId === event.tableSessionId
            ) {
              client.tableId = event.toTableId;
            }
          }
          this.broadcast(
            {
              type: "table.moved",
              restaurantId: event.restaurantId,
              tableSessionId: event.tableSessionId,
              tableId: event.toTableId,
              payload: {
                fromTableId: event.fromTableId,
                toTableId: event.toTableId,
                toTableNumber: event.toTableNumber,
                newWaiterId: event.newWaiterId,
              },
            },
            (c) => this.isStaffOrMatchingGuest(c, event.tableSessionId)
          );
        },
        onGuestsDisconnected: (event) => {
          for (const client of [...this.clients]) {
            if (
              client.restaurantId === event.restaurantId &&
              client.actorType === "guest" &&
              client.tableSessionId === event.tableSessionId
            ) {
              this.closeClient(
                client,
                WS_CLOSE_CODES.GUEST_CONTROL_REVOKED,
                "Control was transferred."
              );
            }
          }
          this.broadcast(
            {
              type: "guests.disconnected",
              restaurantId: event.restaurantId,
              tableSessionId: event.tableSessionId,
              tableId: event.tableId,
              payload: {},
            },
            (c) => c.actorType === "staff"
          );
        },
        onCodeReplaced: (event) => {
          if (event.disconnectAllGuests) {
            for (const client of [...this.clients]) {
              if (
                client.restaurantId === event.restaurantId &&
                client.actorType === "guest" &&
                client.tableSessionId === event.tableSessionId
              ) {
                this.closeClient(
                  client,
                  WS_CLOSE_CODES.GUEST_CONTROL_REVOKED,
                  "Control was transferred."
                );
              }
            }
          }
          this.broadcast(
            {
              type: "code.replaced",
              restaurantId: event.restaurantId,
              tableSessionId: event.tableSessionId,
              tableId: event.tableId,
              payload: { disconnectAllGuests: event.disconnectAllGuests },
            },
            (c) => c.actorType === "staff"
          );
        },
      },
      cartEvents: {
        onCartUpdated: (event) => {
          this.broadcast(
            {
              type: "cart.updated",
              restaurantId: event.restaurantId,
              tableSessionId: event.tableSessionId,
              version: event.version,
              payload: { cartVersion: event.version },
            },
            (c) => this.isStaffOrMatchingGuest(c, event.tableSessionId)
          );
        },
        onOrderSubmitted: (event) => {
          this.broadcast(
            {
              type: "order.submitted",
              restaurantId: event.restaurantId,
              tableSessionId: event.tableSessionId,
              payload: {
                orderId: event.orderId,
                status: event.status,
                allergyHold: event.allergyHold,
              },
            },
            (c) => this.isStaffOrMatchingGuest(c, event.tableSessionId)
          );
        },
      },
      orderEvents: {
        onOrderAccepted: (event) => {
          this.broadcast(
            {
              type: "order.accepted",
              restaurantId: event.restaurantId,
              tableSessionId: event.tableSessionId,
              payload: { orderId: event.orderId },
            },
            (c) => this.isStaffOrMatchingGuest(c, event.tableSessionId)
          );
        },
        onOrderUpdated: (event) => {
          this.broadcast(
            {
              type: "order.updated",
              restaurantId: event.restaurantId,
              tableSessionId: event.tableSessionId,
              payload: { orderId: event.orderId },
            },
            (c) => this.isStaffOrMatchingGuest(c, event.tableSessionId)
          );
        },
        onOrderCancelled: (event) => {
          this.broadcast(
            {
              type: "order.cancelled",
              restaurantId: event.restaurantId,
              tableSessionId: event.tableSessionId,
              payload: { orderId: event.orderId },
            },
            (c) => this.isStaffOrMatchingGuest(c, event.tableSessionId)
          );
        },
        onOrderServed: (event) => {
          this.broadcast(
            {
              type: "order.served",
              restaurantId: event.restaurantId,
              tableSessionId: event.tableSessionId,
              payload: { orderId: event.orderId },
            },
            (c) => this.isStaffOrMatchingGuest(c, event.tableSessionId)
          );
        },
      },
      serviceRequestEvents: {
        onServiceRequestCreated: (event) => {
          this.broadcast(
            {
              type: "service_request.created",
              restaurantId: event.restaurantId,
              tableSessionId: event.tableSessionId,
              tableId: event.tableId,
              payload: {
                id: event.id,
                requestType: event.requestType,
                tableNumber: event.tableNumber,
              },
            },
            (c) => this.isStaffOrMatchingGuest(c, event.tableSessionId)
          );
        },
        onServiceRequestEscalated: (event) => {
          this.broadcast(
            {
              type: "service_request.escalated",
              restaurantId: event.restaurantId,
              tableSessionId: event.tableSessionId,
              payload: {
                id: event.id,
                requestType: event.requestType,
              },
            },
            (c) => this.isStaffOrMatchingGuest(c, event.tableSessionId)
          );
        },
        onServiceRequestResolved: (event) => {
          this.broadcast(
            {
              type: "service_request.resolved",
              restaurantId: event.restaurantId,
              tableSessionId: event.tableSessionId,
              tableId: event.tableId,
              payload: {
                id: event.id,
                requestType: event.requestType,
                tableNumber: event.tableNumber,
              },
            },
            (c) => this.isStaffOrMatchingGuest(c, event.tableSessionId)
          );
        },
      },
      kitchenEvents: {
        onTicketStarted: (event) => {
          this.broadcast(
            {
              type: "kitchen.ticket_started",
              restaurantId: event.restaurantId,
              tableSessionId: event.tableSessionId,
              payload: {
                ticketId: event.ticketId,
                orderId: event.orderId,
                expectedReadyAt: event.expectedReadyAt,
              },
            },
            (c) => this.isStaffOrMatchingGuest(c, event.tableSessionId)
          );
        },
        onTicketReady: (event) => {
          this.broadcast(
            {
              type: "kitchen.ticket_ready",
              restaurantId: event.restaurantId,
              tableSessionId: event.tableSessionId,
              payload: {
                ticketId: event.ticketId,
                orderId: event.orderId,
              },
            },
            (c) => this.isStaffOrMatchingGuest(c, event.tableSessionId)
          );
        },
        onTicketCancelAcknowledged: (event) => {
          this.broadcast(
            {
              type: "kitchen.ticket_cancel_acknowledged",
              restaurantId: event.restaurantId,
              tableSessionId: event.tableSessionId,
              payload: {
                ticketId: event.ticketId,
                orderId: event.orderId,
              },
            },
            (c) => c.actorType === "staff"
          );
        },
      },
      menuEvents: {
        onItemAvailabilityChanged: (event) => {
          this.broadcast(
            {
              type: "menu.availability_changed",
              restaurantId: event.restaurantId,
              payload: {
                itemId: event.itemId,
                nameEn: event.nameEn,
                isAvailable: event.isAvailable,
              },
            },
            () => true
          );
        },
      },
      paymentEvents: {
        onBillPaid: (event) => {
          this.broadcast(
            {
              type: "bill.paid",
              restaurantId: event.restaurantId,
              tableSessionId: event.tableSessionId,
              payload: {
                billId: event.billId,
                paidMethod: event.paidMethod,
              },
            },
            (c) =>
              c.actorType === "staff" ||
              (c.actorType === "guest" && c.tableSessionId === event.tableSessionId)
          );
          for (const client of [...this.clients]) {
            if (
              client.restaurantId === event.restaurantId &&
              client.actorType === "guest" &&
              client.tableSessionId === event.tableSessionId
            ) {
              this.closeClient(
                client,
                WS_CLOSE_CODES.GUEST_CONTROL_REVOKED,
                "Bill paid. Session closed."
              );
            }
          }
        },
        onBillUpdated: (event) => {
          this.broadcast(
            {
              type: "bill.updated",
              restaurantId: event.restaurantId,
              tableSessionId: event.tableSessionId,
              payload: {
                billId: event.billId,
              },
            },
            (c) =>
              c.actorType === "staff" ||
              (c.actorType === "guest" && c.tableSessionId === event.tableSessionId)
          );
        },
      },
      recoveryEvents: {
        onRecoveryChanged: (event) => {
          this.broadcast(
            {
              type: "recovery.changed",
              restaurantId: event.restaurantId,
              payload: { isActive: event.isActive },
            },
            () => true
          );
        },
      },
    };
  }

  async close(): Promise<void> {
    if (this.heartbeatTimer) {
      clearInterval(this.heartbeatTimer);
      this.heartbeatTimer = undefined;
    }
    if (this.recheckTimer) {
      clearInterval(this.recheckTimer);
      this.recheckTimer = undefined;
    }
    for (const timer of this.pendingAuthTimers) {
      clearTimeout(timer);
    }
    this.pendingAuthTimers.clear();
    for (const client of [...this.clients]) {
      this.closeClient(client, 1001, "Server shutting down.");
    }
    await new Promise<void>((resolve) => {
      this.wss.close(() => resolve());
    });
  }
}
