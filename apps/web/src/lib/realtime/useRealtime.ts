"use client";

import { useEffect, useRef, useState } from "react";
import type { RealtimeEventEnvelope } from "@restaurant/shared";
import {
  RealtimeClient,
  type RealtimeActorType,
  type RealtimeClientState,
  type SnapshotResult,
} from "./realtime-client";

export interface UseRealtimeOptions {
  actorType: RealtimeActorType;
  enabled?: boolean;
  onFetchSnapshot: () => Promise<SnapshotResult | void>;
  onEvent: (event: RealtimeEventEnvelope) => void;
}

export function useRealtime(options: UseRealtimeOptions): RealtimeClientState {
  const { actorType, enabled = true, onFetchSnapshot, onEvent } = options;
  const [state, setState] = useState<RealtimeClientState>({
    status: "connecting",
    revokedMessage: null,
    reconnectAttempt: 0,
  });

  const snapshotRef = useRef(onFetchSnapshot);
  snapshotRef.current = onFetchSnapshot;

  const eventRef = useRef(onEvent);
  eventRef.current = onEvent;

  useEffect(() => {
    if (!enabled) return;

    const client = new RealtimeClient({
      actorType,
      onFetchSnapshot: () => snapshotRef.current(),
      onEvent: (event) => eventRef.current(event),
      onStateChange: (next) => setState(next),
    });

    client.start();
    return () => {
      client.stop();
    };
  }, [actorType, enabled]);

  return state;
}
