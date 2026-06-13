import { create } from "zustand";
import { getState, placeBet, RequestError } from "../api/client";
import type { BetRequest, PricedSelection, Selection } from "../api/types";
import { addLeg, removeLeg, repriceSlip, type OddsChange, type SlipLeg } from "./betting";
import { useRoundStore } from "./roundStore";
import { useWalletStore } from "./walletStore";

export type SubmitStatus = "idle" | "submitting" | "odds_changed" | "error" | "placed";

const DEFAULT_STAKE = 1000; // minor units == 10.00 PLN

// bettingStore is the bet slip. It pins each selection's odds when added, and on
// submit it never silently resubmits at moved odds: a SLIPPAGE_EXCEEDED
// rejection re-prices the slip and asks the user to reconfirm.
interface BettingStore {
  legs: SlipLeg[];
  stake: number;
  status: SubmitStatus;
  message: string;
  pendingChanges: OddsChange[];
  clientKey: string | null;
  // msg 1706: markets the bettor has already placed in for `placedRoundId`.
  // The UI greys out remaining selections in these markets so a second bet
  // on the same market is unreachable. Cleared automatically when the
  // round_id changes (see lockedMarkets() below).
  placedMarkets: string[];
  placedRoundId: string | null;

  add: (priced: PricedSelection) => void;
  remove: (sel: Selection) => void;
  setStake: (n: number) => void;
  clear: () => void;
  submit: () => Promise<void>;
}

// mutating the slip invalidates any in-flight idempotency key and clears the
// reconfirm/error state, since it is now a different logical wager.
const afterMutation = { status: "idle" as SubmitStatus, message: "", pendingChanges: [], clientKey: null };

// lockedMarkets returns the set of markets already bet on in the current
// round (msg 1706). Returns empty when the current round differs from the
// one where the placement was recorded — auto-resets across rounds without
// requiring an explicit clear-on-transition hook.
export function lockedMarkets(currentRoundId: string | null | undefined): Set<string> {
  const { placedMarkets, placedRoundId } = useBettingStore.getState();
  if (!currentRoundId || placedRoundId !== currentRoundId) return new Set();
  return new Set(placedMarkets);
}

export const useBettingStore = create<BettingStore>((set, get) => ({
  legs: [],
  stake: DEFAULT_STAKE,
  status: "idle",
  message: "",
  pendingChanges: [],
  clientKey: null,
  placedMarkets: [],
  placedRoundId: null,

  add: (priced) => set({ legs: addLeg(get().legs, priced), ...afterMutation }),
  remove: (sel) => set({ legs: removeLeg(get().legs, sel), ...afterMutation }),
  setStake: (stake) => set({ stake: Math.max(0, Math.floor(stake)), ...afterMutation }),
  clear: () => set({ legs: [], stake: DEFAULT_STAKE, ...afterMutation }),

  submit: async () => {
    const { legs, stake } = get();
    const snap = useRoundStore.getState().snapshot;
    const bettorId = useWalletStore.getState().bettorId;

    if (legs.length === 0 || stake <= 0 || !snap || snap.state !== "BETTING_OPEN") {
      set({ status: "error", message: "Place a stake on an open round first." });
      return;
    }

    // Reuse the key across a reconfirm so a retry is idempotent server-side.
    const clientKey = get().clientKey ?? crypto.randomUUID();
    set({ status: "submitting", message: "", clientKey });

    const req: BetRequest = {
      bettor_id: bettorId,
      round_id: snap.round_id,
      client_key: clientKey,
      stake,
      currency: "PLN",
      selections: legs,
    };

    try {
      const receipt = await placeBet(req);
      const prevState = get();
      const sameRound = prevState.placedRoundId === snap.round_id;
      const merged = new Set<string>(sameRound ? prevState.placedMarkets : []);
      for (const l of legs) merged.add(l.selection.market);
      set({
        status: "placed",
        message: receipt.replay ? "Bet already placed." : "Bet placed!",
        legs: [],
        pendingChanges: [],
        clientKey: null,
        placedMarkets: Array.from(merged),
        placedRoundId: snap.round_id,
      });
      void useWalletStore.getState().refresh();
    } catch (err) {
      if (err instanceof RequestError && err.code === "SLIPPAGE_EXCEEDED") {
        // Odds moved: re-price from a fresh board and require an explicit reconfirm.
        try {
          const fresh = await getState();
          const { changes, repinned } = repriceSlip(legs, fresh.board);
          set({
            legs: repinned,
            pendingChanges: changes,
            status: "odds_changed",
            message: "Odds changed — review and confirm again.",
          });
          useRoundStore.getState().setSnapshot(fresh);
        } catch (refetchErr) {
          set({ status: "error", message: String(refetchErr) });
        }
        return;
      }
      set({ status: "error", message: err instanceof RequestError ? err.message : String(err) });
    }
  },
}));
