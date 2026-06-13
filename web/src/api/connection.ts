// Connection delivers live round updates. It prefers the SSE stream
// (/api/stream) and, if EventSource errors or is unavailable, falls back to
// polling /api/state. Either way the consumer gets a stream of fresh Snapshots
// via onSnapshot; the raw LiveEvent (with commit/seed) is also surfaced.

import { getState } from "./client";
import type { LiveEvent, RoundState, Snapshot } from "./types";

const VALID_STATES: ReadonlySet<RoundState> = new Set<RoundState>([
  "IDLE",
  "SCHEDULED",
  "BETTING_OPEN",
  "BETTING_CLOSED",
  "RACING",
  "SETTLED",
  "VOID",
  "ARCHIVED",
]);

// parseLiveEvent validates a raw SSE data payload into a LiveEvent, or returns
// null if it is malformed or carries an unknown state. Pure and testable.
export function parseLiveEvent(data: string): LiveEvent | null {
  let obj: unknown;
  try {
    obj = JSON.parse(data);
  } catch {
    return null;
  }
  if (typeof obj !== "object" || obj === null) return null;
  const o = obj as Record<string, unknown>;
  if (o.type !== "state") return null;
  if (typeof o.state !== "string" || !VALID_STATES.has(o.state as RoundState)) return null;
  return {
    type: "state",
    round_id: typeof o.round_id === "string" ? o.round_id : "",
    state: o.state as RoundState,
    commit: typeof o.commit === "string" ? o.commit : undefined,
    seed: typeof o.seed === "string" ? o.seed : undefined,
  };
}

export interface ConnectionHandlers {
  onSnapshot: (snap: Snapshot) => void;
  onEvent?: (ev: LiveEvent) => void;
  onError?: (err: unknown) => void;
}

const POLL_MS = 1000;

export class Connection {
  private es: EventSource | null = null;
  private pollTimer: ReturnType<typeof setInterval> | null = null;
  private closed = false;
  private readonly h: ConnectionHandlers;

  constructor(handlers: ConnectionHandlers) {
    this.h = handlers;
  }

  // start fetches the initial snapshot, then opens the SSE stream.
  async start(): Promise<void> {
    await this.refetch();
    if (this.closed) return;
    this.openStream();
  }

  private async refetch(): Promise<void> {
    try {
      const snap = await getState();
      if (!this.closed) this.h.onSnapshot(snap);
    } catch (err) {
      this.h.onError?.(err);
    }
  }

  private openStream(): void {
    if (typeof EventSource === "undefined") {
      this.startPolling();
      return;
    }
    const es = new EventSource("/api/stream");
    this.es = es;
    es.onmessage = (msg) => {
      const ev = parseLiveEvent(msg.data);
      if (!ev) return;
      this.h.onEvent?.(ev);
      // The event names the new state; refetch for the full board/outcome.
      void this.refetch();
    };
    es.onerror = () => {
      // EventSource auto-reconnects, but if it never opened we still poll so the
      // UI keeps advancing. Polling is idempotent with the stream.
      if (this.pollTimer === null) this.startPolling();
    };
  }

  private startPolling(): void {
    if (this.pollTimer !== null) return;
    this.pollTimer = setInterval(() => void this.refetch(), POLL_MS);
  }

  close(): void {
    this.closed = true;
    this.es?.close();
    this.es = null;
    if (this.pollTimer !== null) {
      clearInterval(this.pollTimer);
      this.pollTimer = null;
    }
  }
}
