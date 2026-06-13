import { create } from "zustand";
import type { LiveEvent, RoundState, Snapshot } from "../api/types";

// roundStore holds the authoritative live snapshot plus the most recent
// LiveEvent (which carries commit/seed at the moment of a transition). The
// Connection service feeds both.
interface RoundStore {
  snapshot: Snapshot | null;
  lastEvent: LiveEvent | null;
  setSnapshot: (s: Snapshot) => void;
  setEvent: (e: LiveEvent) => void;
}

export const useRoundStore = create<RoundStore>((set) => ({
  snapshot: null,
  lastEvent: null,
  setSnapshot: (snapshot) => set({ snapshot }),
  setEvent: (lastEvent) => set({ lastEvent }),
}));

export function currentState(snap: Snapshot | null): RoundState {
  return snap?.state ?? "IDLE";
}

// bettingOpen reports whether the round is currently accepting bets.
export function bettingOpen(snap: Snapshot | null): boolean {
  return snap?.state === "BETTING_OPEN";
}
