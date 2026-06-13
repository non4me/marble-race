// Pure bet-slip logic, isolated from React/Zustand so it can be unit-tested.
// Odds are in hundredths (650 == 6.50); a combo's odds are the product of its
// legs' decimal odds, matching the server's AcceptedOdds computation.

import type { OddsValue, PricedSelection, Selection, SelectionBet } from "../api/types";

export type SlipLeg = SelectionBet; // { selection, displayed_odds }

// selectionKey is a stable identity for a selection within the slip/board.
export function selectionKey(s: Selection): string {
  return `${s.market}:${s.outcome}`;
}

// comboOdds multiplies the legs' decimal odds, returned in hundredths. An empty
// slip is 1.00 (100). 650 x 180 -> 1170 (6.50 x 1.80 = 11.70).
export function comboOdds(legs: SlipLeg[]): OddsValue {
  let acc = 100;
  for (const leg of legs) {
    acc = Math.round((acc * leg.displayed_odds) / 100);
  }
  return acc;
}

// potentialPayout is stake x combo odds, in minor units (floor), matching
// OddsValue.Payout on the server.
export function potentialPayout(legs: SlipLeg[], stake: number): number {
  return Math.floor((stake * comboOdds(legs)) / 100);
}

// addLeg pins the given board selection into the slip at its current odds.
// Re-adding a selection already present is a no-op (one leg per selection).
export function addLeg(legs: SlipLeg[], priced: PricedSelection): SlipLeg[] {
  const sel: Selection = { market: priced.market, outcome: priced.outcome };
  const key = selectionKey(sel);
  if (legs.some((l) => selectionKey(l.selection) === key)) return legs;
  return [...legs, { selection: sel, displayed_odds: priced.odds }];
}

export function removeLeg(legs: SlipLeg[], sel: Selection): SlipLeg[] {
  const key = selectionKey(sel);
  return legs.filter((l) => selectionKey(l.selection) !== key);
}

export interface OddsChange {
  selection: Selection;
  oldOdds: OddsValue;
  newOdds: OddsValue; // 0 if the selection is gone from the board
}

// repriceSlip compares each pinned leg against the current board. It returns the
// changes and a freshly-pinned slip. Used to drive the reconfirm flow: never
// resubmit silently when odds have moved.
export function repriceSlip(
  legs: SlipLeg[],
  board: PricedSelection[],
): { changes: OddsChange[]; repinned: SlipLeg[] } {
  const byKey = new Map(board.map((p) => [selectionKey({ market: p.market, outcome: p.outcome }), p]));
  const changes: OddsChange[] = [];
  const repinned: SlipLeg[] = [];
  for (const leg of legs) {
    const priced = byKey.get(selectionKey(leg.selection));
    const newOdds = priced ? priced.odds : 0;
    if (newOdds !== leg.displayed_odds) {
      changes.push({ selection: leg.selection, oldOdds: leg.displayed_odds, newOdds });
    }
    // Keep the leg, repinned to the new odds (dropping legs no longer offered).
    if (priced) repinned.push({ selection: leg.selection, displayed_odds: newOdds });
  }
  return { changes, repinned };
}
