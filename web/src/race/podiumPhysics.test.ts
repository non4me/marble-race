import { describe, expect, it } from "vitest";
import {
  activatePodium,
  podiumStep,
  slotSideX,
  totalKineticEnergy,
  totalMomentum,
  type PodiumDims,
  type PodiumPhys,
} from "./podiumPhysics";

// Production-shape physics dims. halfW chosen so two marbles fit comfortably
// (4.5u half-width, 0.8u radius → 1.6u between centres for a pair).
// SP9 #76 baseline = lipPad 0; SP9 #76-specific behaviour covered in a
// dedicated describe block below using LIPPAD_DIMS.
const DIMS: PodiumDims = {
  halfW: 4.5,
  lipPad: 0,
  radius: 0.8,
  restitutionWall: 0.45,
  restitutionBall: 0.85,
  damping: 0.994,
  settlePull: 1.5,
};
// Inert dims: no settle pull, no damping, perfectly elastic — for conservation
// asserts where the answer is the closed-form Newtonian result.
const INERT: PodiumDims = {
  ...DIMS,
  damping: 1,
  restitutionBall: 1,
  restitutionWall: 1,
  settlePull: 0,
};

describe("slotSideX", () => {
  // The winner (placeIndex=0) packs against the lip with one ball-and-gap of
  // clearance. Subsequent places step one spacing further back along −side.
  it("places the winner one ball-and-gap clear of the lip", () => {
    expect(slotSideX(4.5, 0.8, 0.2, 0)).toBeCloseTo(4.5 - (0.8 + 0.2));
  });
  it("steps each later place back by one spacing (2r + gap)", () => {
    const w = slotSideX(4.5, 0.8, 0.2, 0);
    const second = slotSideX(4.5, 0.8, 0.2, 1);
    expect(w - second).toBeCloseTo(2 * 0.8 + 0.2);
  });
  it("is symmetric across consecutive places", () => {
    const a = slotSideX(4.5, 0.8, 0.2, 2);
    const b = slotSideX(4.5, 0.8, 0.2, 3);
    expect(a - b).toBeCloseTo(2 * 0.8 + 0.2);
  });
});

describe("activatePodium", () => {
  it("spawns at the U-exit (one radius clear of the −halfW wall)", () => {
    const s = activatePodium(4.5, 0.8, 10, 3.5);
    expect(s.x).toBeCloseTo(-4.5 + 0.8);
    expect(s.v).toBe(10);
    expect(s.targetX).toBe(3.5);
    expect(s.active).toBe(true);
  });
});

describe("podiumStep — inactive marbles", () => {
  it("does not move marbles whose active flag is false", () => {
    const states: PodiumPhys[] = [{ x: 1, v: 5, targetX: 2, active: false }];
    const next = podiumStep(states, 1 / 60, DIMS);
    expect(next[0]).toEqual(states[0]);
  });
});

describe("podiumStep — single marble", () => {
  it("drifts toward the lip and is eventually halted by the wall", () => {
    let s: PodiumPhys[] = [activatePodium(DIMS.halfW, DIMS.radius, 10, 3.5)];
    // Run two seconds at 60 fps; this is long enough that wall+damping have
    // killed the velocity to near zero. Final x should be against the lip.
    for (let i = 0; i < 120; i++) s = podiumStep(s, 1 / 60, DIMS);
    expect(s[0].x).toBeLessThanOrEqual(DIMS.halfW - DIMS.radius + 1e-6);
    expect(Math.abs(s[0].v)).toBeLessThan(2);
  });

  it("bounces off the lip wall with restitution", () => {
    // Place a marble one radius clear of the lip moving right; one step into the
    // wall, the next step away from it with velocity reduced by restitutionWall.
    const at: PodiumPhys = { x: DIMS.halfW - DIMS.radius - 0.001, v: 5, targetX: 0, active: true };
    const next = podiumStep([at], 1 / 60, INERT);
    expect(next[0].x).toBeCloseTo(DIMS.halfW - DIMS.radius);
    expect(next[0].v).toBeCloseTo(-5 * INERT.restitutionWall);
  });

  it("bounces off the U-exit wall with restitution", () => {
    const at: PodiumPhys = { x: -DIMS.halfW + DIMS.radius + 0.001, v: -5, targetX: 0, active: true };
    const next = podiumStep([at], 1 / 60, INERT);
    expect(next[0].x).toBeCloseTo(-DIMS.halfW + DIMS.radius);
    expect(next[0].v).toBeCloseTo(5 * INERT.restitutionWall);
  });

  it("damps velocity toward zero over time on the floor (no walls struck)", () => {
    // Place far from both walls moving slowly so damping is the only force.
    const s0: PodiumPhys = { x: 0, v: 0.3, targetX: 0, active: true };
    let s: PodiumPhys[] = [s0];
    for (let i = 0; i < 300; i++) s = podiumStep(s, 1 / 60, { ...DIMS, settlePull: 0 });
    expect(Math.abs(s[0].v)).toBeLessThan(Math.abs(s0.v));
  });
});

describe("podiumStep — pair collisions", () => {
  it("preserves total momentum in a closed (no-wall) elastic pair collision", () => {
    // Wide floor + tiny gap so the collision resolves within a handful of
    // steps before either marble can reach a wall. Equal-mass elastic 1D
    // collision: incoming v gets fully transferred to the resting neighbour
    // (Newton's-cradle swap) — but we assert momentum conservation, which is
    // independent of the partition. Closed = no wall interactions over the
    // simulated window.
    const big: PodiumDims = { ...INERT, halfW: 100 };
    const r = INERT.radius;
    // Just-touching with one moving right.
    const a: PodiumPhys = { x: 0, v: 6, targetX: 0, active: true };
    const b: PodiumPhys = { x: 2 * r + 1e-4, v: 0, targetX: 0, active: true };
    let s = [a, b];
    const p0 = totalMomentum(s);
    // 20 steps is enough for the contact + post-collision drift, far short of
    // either marble reaching halfW=100.
    for (let i = 0; i < 20; i++) s = podiumStep(s, 1 / 60, big);
    expect(totalMomentum(s)).toBeCloseTo(p0, 6);
  });

  it("transfers kinetic energy in a Newton's-cradle hit (no damping, e=1)", () => {
    // Place them just-touching with one moving and the other still; one step
    // sweeps the elastic exchange. Equal mass + e=1 ⇒ velocity SWAP.
    const r = INERT.radius;
    const a: PodiumPhys = { x: -2 * r - 0.001, v: 4, targetX: 0, active: true };
    const b: PodiumPhys = { x: 0, v: 0, targetX: 0, active: true };
    const next = podiumStep([a, b], 1 / 60, INERT);
    // After the collision velocities have swapped: a stops, b carries v.
    expect(next[0].v).toBeCloseTo(0, 5);
    expect(next[1].v).toBeCloseTo(4, 5);
  });

  it("does not let marbles tunnel through each other in one step", () => {
    // Two active marbles overlapping; one step must separate them by exactly 2r.
    const r = DIMS.radius;
    const a: PodiumPhys = { x: 0, v: 5, targetX: 0, active: true };
    const b: PodiumPhys = { x: 0.5, v: 0, targetX: 0, active: true };
    const next = podiumStep([a, b], 1 / 60, INERT);
    expect(next[1].x - next[0].x).toBeGreaterThanOrEqual(2 * r - 1e-6);
  });

  it("propagates a hit through a stack of touching marbles in one step (Newton's cradle)", () => {
    // Three touching marbles + incoming fourth POSITIONED JUST-IN-CONTACT so
    // the collision sweep resolves the whole chain inside a single podiumStep
    // call. Equal mass + e=1 → impulse propagates through: incoming v
    // transfers to the far end, intermediates stay at rest. (Walls disabled by
    // using a wide floor so this is a pure ball-chain test, decoupled from the
    // lip-bounce dynamics covered by other tests.)
    const big: PodiumDims = { ...INERT, halfW: 100 };
    const r = INERT.radius;
    // Three marbles at rest, just-touching; fourth at the back also just-
    // touching with v=6 to the right. The first integrate-step displaces the
    // back marble by v·dt = 0.1, then the multi-pass collision sweep resolves.
    const stack: PodiumPhys[] = [
      { x: 0, v: 0, targetX: 0, active: true },
      { x: 2 * r, v: 0, targetX: 0, active: true },
      { x: 4 * r, v: 0, targetX: 0, active: true },
      { x: 6 * r, v: 0, targetX: 0, active: true }, // back of chain — was 6r, lead is 0
    ];
    // Pre-step: incoming starts at 6r AHEAD with v=6 → wait, we want the
    // incoming at the back-LEFT of the chain pushing RIGHT. Restructure:
    const incoming = stack[3];
    incoming.x = -2 * r - 0.0001; // one ball back from the leftmost stack-mate
    incoming.v = 6;
    stack[0].x = 0; // leftmost stack-mate
    stack[1].x = 2 * r;
    stack[2].x = 4 * r; // rightmost stack-mate
    const next = podiumStep(stack, 1 / 60, big);
    // The far-right marble (lead of the chain) carries the entire velocity.
    const sorted = [...next].sort((p, q) => p.x - q.x);
    expect(sorted[sorted.length - 1].v).toBeCloseTo(6, 5);
    // The other three are at rest (velocity transferred through them).
    for (let i = 0; i < sorted.length - 1; i++) {
      expect(sorted[i].v).toBeCloseTo(0, 5);
    }
  });
});

describe("podiumStep — settle pull", () => {
  it("pulls a still marble back toward its target slot", () => {
    // Place marble noticeably PAST its slot with zero velocity; settle pull
    // (toward the slot) should drag it back over time.
    const s0: PodiumPhys = { x: 2.0, v: 0, targetX: 0, active: true };
    let s: PodiumPhys[] = [s0];
    for (let i = 0; i < 240; i++) s = podiumStep(s, 1 / 60, DIMS);
    expect(s[0].x).toBeLessThan(s0.x);
  });

  it("ignores a marble already within the deadband (no jitter)", () => {
    // Inside the deadband (≈radius·0.05) the pull is suppressed so the marble
    // doesn't dither across its slot. Velocity stays at 0 within numerical eps.
    const s0: PodiumPhys = { x: 0.001, v: 0, targetX: 0, active: true };
    const next = podiumStep([s0], 1 / 60, DIMS);
    expect(Math.abs(next[0].v)).toBeLessThan(1e-9);
  });
});

describe("podiumStep — SP9 #76 lipPad asymmetric right wall", () => {
  // SP9 #76 (Vlad msg 1160 — «зону упора сместить чуть правее»): lipPad pushes
  // the right wall and every slot right by `lipPad` units, leaving the left
  // wall at −halfW + r. With lipPad = radius (the production setting) the
  // winner's centre reaches exactly +halfW (right surface at +halfW + r) —
  // packed under the arch's overhang instead of one diameter shy of the lip.
  const LIPPAD_DIMS: PodiumDims = { ...DIMS, lipPad: DIMS.radius };

  it("places the winner one radius further right when lipPad = radius (slotSideX)", () => {
    const r = LIPPAD_DIMS.radius;
    const w0 = slotSideX(LIPPAD_DIMS.halfW, r, 0.2, 0);
    const wPad = slotSideX(LIPPAD_DIMS.halfW, r, 0.2, 0, LIPPAD_DIMS.lipPad);
    expect(wPad - w0).toBeCloseTo(LIPPAD_DIMS.lipPad);
  });

  it("relaxes the right wall to halfW + lipPad − r (clamps there, not at halfW − r)", () => {
    // Mirrors the existing "bounces off the lip wall" test but with lipPad>0:
    // a marble nudged JUST shy of the new wall, moving right, must clamp at
    // halfW + lipPad − r — which is RIGHT of the SP9-baseline wall position.
    // INERT (no damping/pull) so the bounce is the only post-step effect.
    const r = LIPPAD_DIMS.radius;
    const newRightX = LIPPAD_DIMS.halfW + LIPPAD_DIMS.lipPad - r;
    const at: PodiumPhys = { x: newRightX - 0.001, v: 5, targetX: 0, active: true };
    const inertPad: PodiumDims = { ...INERT, lipPad: LIPPAD_DIMS.lipPad };
    const next = podiumStep([at], 1 / 60, inertPad);
    expect(next[0].x).toBeCloseTo(newRightX);
    expect(next[0].v).toBeCloseTo(-5 * inertPad.restitutionWall);
    // Past the SP9-baseline wall — sanity that the change is observable.
    expect(next[0].x).toBeGreaterThan(LIPPAD_DIMS.halfW - r);
  });

  it("keeps the left wall at −halfW + r (lipPad is RIGHT-only)", () => {
    // Drive a marble into the left wall — it must clamp at −halfW + r exactly,
    // regardless of lipPad. The U-exit geometry is unchanged.
    const r = LIPPAD_DIMS.radius;
    const at: PodiumPhys = { x: -LIPPAD_DIMS.halfW + r + 0.001, v: -5, targetX: 0, active: true };
    const next = podiumStep([at], 1 / 60, { ...LIPPAD_DIMS, ...INERT, lipPad: LIPPAD_DIMS.lipPad });
    expect(next[0].x).toBeCloseTo(-LIPPAD_DIMS.halfW + r);
  });
});

describe("podiumStep — energy + damping", () => {
  it("loses kinetic energy monotonically under damping with no input force", () => {
    // Single marble on the floor with damping; no walls struck, no collisions.
    let s: PodiumPhys[] = [{ x: 0, v: 4, targetX: 0, active: true }];
    let prev = totalKineticEnergy(s);
    for (let i = 0; i < 120; i++) {
      s = podiumStep(s, 1 / 60, { ...DIMS, settlePull: 0 });
      const ke = totalKineticEnergy(s);
      expect(ke).toBeLessThanOrEqual(prev + 1e-9);
      prev = ke;
    }
  });
});
