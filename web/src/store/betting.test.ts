import { describe, expect, it } from "vitest";
import type { PricedSelection } from "../api/types";
import {
  addLeg,
  comboOdds,
  potentialPayout,
  removeLeg,
  repriceSlip,
  type SlipLeg,
} from "./betting";

const priced = (market: string, outcome: string, odds: number): PricedSelection => ({
  market,
  outcome,
  odds,
  decimal: (odds / 100).toFixed(2),
});

describe("comboOdds", () => {
  it("is 1.00 for an empty slip", () => {
    expect(comboOdds([])).toBe(100);
  });
  it("returns a single leg's odds", () => {
    expect(comboOdds([{ selection: { market: "WINNER", outcome: "marble_3" }, displayed_odds: 650 }])).toBe(650);
  });
  it("multiplies decimal odds for a combo (6.50 x 1.80 = 11.70)", () => {
    const legs: SlipLeg[] = [
      { selection: { market: "WINNER", outcome: "marble_3" }, displayed_odds: 650 },
      { selection: { market: "TOP_3", outcome: "marble_3" }, displayed_odds: 180 },
    ];
    expect(comboOdds(legs)).toBe(1170);
  });
});

describe("potentialPayout", () => {
  it("floors stake x combo odds", () => {
    const legs: SlipLeg[] = [{ selection: { market: "WINNER", outcome: "marble_3" }, displayed_odds: 650 }];
    expect(potentialPayout(legs, 10)).toBe(65); // 10 x 6.50
  });
});

describe("addLeg / removeLeg", () => {
  it("pins board odds and dedupes by selection", () => {
    let legs = addLeg([], priced("WINNER", "marble_1", 250));
    legs = addLeg(legs, priced("WINNER", "marble_1", 999)); // duplicate selection -> no-op
    expect(legs).toHaveLength(1);
    expect(legs[0].displayed_odds).toBe(250);
  });
  it("removes by selection identity", () => {
    const legs = addLeg(addLeg([], priced("WINNER", "marble_1", 250)), priced("TOP_3", "marble_1", 150));
    const after = removeLeg(legs, { market: "WINNER", outcome: "marble_1" });
    expect(after).toHaveLength(1);
    expect(after[0].selection.market).toBe("TOP_3");
  });
});

describe("repriceSlip", () => {
  const legs: SlipLeg[] = [
    { selection: { market: "WINNER", outcome: "marble_1" }, displayed_odds: 250 },
    { selection: { market: "TOP_3", outcome: "marble_2" }, displayed_odds: 150 },
  ];

  it("reports no changes when the board matches", () => {
    const board = [priced("WINNER", "marble_1", 250), priced("TOP_3", "marble_2", 150)];
    const { changes, repinned } = repriceSlip(legs, board);
    expect(changes).toHaveLength(0);
    expect(repinned).toHaveLength(2);
  });

  it("detects a moved price and repins to it", () => {
    const board = [priced("WINNER", "marble_1", 310), priced("TOP_3", "marble_2", 150)];
    const { changes, repinned } = repriceSlip(legs, board);
    expect(changes).toEqual([{ selection: { market: "WINNER", outcome: "marble_1" }, oldOdds: 250, newOdds: 310 }]);
    expect(repinned[0].displayed_odds).toBe(310);
  });

  it("drops a leg the board no longer offers, flagged as newOdds 0", () => {
    const board = [priced("TOP_3", "marble_2", 150)];
    const { changes, repinned } = repriceSlip(legs, board);
    expect(changes).toContainEqual({ selection: { market: "WINNER", outcome: "marble_1" }, oldOdds: 250, newOdds: 0 });
    expect(repinned).toHaveLength(1);
    expect(repinned[0].selection.market).toBe("TOP_3");
  });
});
