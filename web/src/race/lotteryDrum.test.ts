import { describe, expect, it } from "vitest";
import { type Ball, type DrumParams, quadraticBezier, stepLottery } from "./lotteryDrum";

// SP9 #78 Phase 3 — drum is now a flat cylinder (axis Z) instead of a sphere.
// Radius constrains XY, depth constrains |Z|. spin/kineticMu let the drum carry
// the balls tangentially when they touch the wall (SP9 #80.6 Phase D.2 swapped
// the constant-fraction `spinDrag` for a Coulomb-cap `kineticMu`).
const params: DrumParams = {
  radius: 5,
  depth: 1.5,
  gravity: -9.81,
  restitution: 0.6,
  spin: 0,
  kineticMu: 0,
};

function rxy(b: Ball): number {
  return Math.sqrt(b.pos[0] ** 2 + b.pos[1] ** 2);
}

describe("stepLottery (cylinder)", () => {
  it("confines a ball to the cylinder radius in the XY plane", () => {
    // A ball already past the wall, hurtling further out, must be pulled back in.
    const balls: Ball[] = [{ pos: [4.9, 0, 0], vel: [50, 0, 0] }];
    stepLottery(balls, 1 / 60, params);
    expect(rxy(balls[0])).toBeLessThanOrEqual(params.radius + 1e-9);
  });

  it("confines a ball's Z to the disc depth band", () => {
    // A ball flying out along +Z gets clamped to +depth and its vz reversed.
    const balls: Ball[] = [{ pos: [0, 0, 1.4], vel: [0, 0, 20] }];
    stepLottery(balls, 1 / 60, { ...params, gravity: 0 });
    expect(balls[0].pos[2]).toBeLessThanOrEqual(params.depth + 1e-9);
    expect(balls[0].vel[2]).toBeLessThan(0);
  });

  it("reflects and damps the outward velocity at the cylinder wall", () => {
    const balls: Ball[] = [{ pos: [5, 0, 0], vel: [10, 0, 0] }];
    stepLottery(balls, 1 / 60, { ...params, gravity: 0 });
    // +x velocity flips to -x and loses (1 - restitution): 10 → -10 * 0.6 = -6.
    expect(balls[0].vel[0]).toBeCloseTo(-6);
  });

  it("leaves an inward-moving ball at the wall untouched", () => {
    const balls: Ball[] = [{ pos: [5, 0, 0], vel: [-3, 0, 0] }];
    stepLottery(balls, 1 / 60, { ...params, gravity: 0 });
    expect(balls[0].vel[0]).toBeCloseTo(-3);
  });

  it("lets gravity pull a resting interior ball downward", () => {
    const balls: Ball[] = [{ pos: [0, 0, 0], vel: [0, 0, 0] }];
    stepLottery(balls, 1 / 60, params);
    expect(balls[0].vel[1]).toBeLessThan(0);
    expect(balls[0].pos[1]).toBeLessThan(0);
  });

  it("drags a wall-contact ball tangentially in the drum's spin direction", () => {
    // Ball at the +X rim, spin = +5 rad/s, no inward velocity (already at wall).
    // Drum's wall velocity at (+x,0) is (-ny, +nx)*spin*radius = (0, +25, 0).
    // With a small +x outward velocity to trigger the wall logic, the friction
    // should pull the ball's Y velocity toward +25 (capped at µ·jN per Coulomb).
    const balls: Ball[] = [{ pos: [5, 0, 0], vel: [0.1, 0, 0] }];
    stepLottery(balls, 1 / 60, { ...params, gravity: 0, spin: 5, kineticMu: 0.4 });
    expect(balls[0].vel[1]).toBeGreaterThan(0); // got pulled tangentially
  });

  it("Coulomb caps friction: a grazing wall contact cannot snap to wall speed", () => {
    // SP9 #80.6 Phase D.2 regression guard. Pre-D.2 the velocity-LERP would
    // drag tangent toward wall speed by a fixed FRACTION regardless of how
    // hard the ball hit the wall — a grazing contact (tiny vDotN) could still
    // remove half the slip per frame, gluing the ball to the rim. With the
    // Coulomb cap, friction at a grazing contact is bounded by µ·jN where
    // jN = (1+e)·vDotN, so the tangent change is tiny too.
    //
    // Setup: ball almost-stationary at the +X rim with a wisp of outward
    // velocity (vDotN = 0.01). Wall tangent speed = spin·radius = 50, slip
    // = 50. Pre-D.2 with spinDrag=0.4 would have changed vy by 0.4·50 = 20.
    // Post-D.2 with kineticMu=0.4 the cap is 0.4 · (1+0.6) · 0.01 = 0.0064,
    // so vy can change by AT MOST that. We assert |Δvy| ≪ 1 to cover both
    // sides of the comparison with a generous margin.
    const balls: Ball[] = [{ pos: [5, 0, 0], vel: [0.01, 0, 0] }];
    stepLottery(balls, 1 / 60, { ...params, gravity: 0, spin: 10, kineticMu: 0.4 });
    expect(balls[0].vel[1]).toBeGreaterThan(0); // direction correct
    expect(balls[0].vel[1]).toBeLessThan(0.05); // but TINY (cap kicked in)
  });

  it("Coulomb friction scales with normal impulse: hard hits carry, soft ones don't", () => {
    // Two identical setups except for the outward velocity magnitude. The
    // hard hit (vDotN large) produces a much larger tangent change because
    // the friction impulse is µ·jN and jN scales linearly with vDotN.
    const grazing: Ball[] = [{ pos: [5, 0, 0], vel: [0.01, 0, 0] }];
    const hard: Ball[] = [{ pos: [5, 0, 0], vel: [5, 0, 0] }];
    const opts = { ...params, gravity: 0, spin: 10, kineticMu: 0.4 };
    stepLottery(grazing, 1 / 60, opts);
    stepLottery(hard, 1 / 60, opts);
    // Hard hit should produce a tangent change orders of magnitude larger
    // than the grazing contact, because Coulomb friction is force-coupled
    // and the pre-D.2 LERP (which was magnitude-independent) is gone.
    expect(hard[0].vel[1]).toBeGreaterThan(grazing[0].vel[1] * 50);
  });

  it("separates two overlapping balls and bounces them apart (SP9 #80)", () => {
    // Two balls forced into overlap on the X axis with no other forces. After
    // one substep the pairwise pass must (a) push them apart so they no
    // longer overlap, and (b) reverse the approaching component of their
    // relative velocity. Without this pass (the pre-#80 behaviour) the balls
    // would stay overlapped and their velocities would be unchanged — exactly
    // the "stuck pile" visual Vlad called out in msg 1207.
    const balls: Ball[] = [
      { pos: [0, 0, 0], vel: [+2, 0, 0] }, // moving right, into b
      { pos: [0.6, 0, 0], vel: [-2, 0, 0] }, // moving left, into a
    ];
    stepLottery(balls, 1 / 60, {
      ...params,
      gravity: 0,
      ballRadius: 0.5, // 2r = 1, current centre distance 0.6 → overlap 0.4
    });
    const dx = balls[0].pos[0] - balls[1].pos[0];
    const dy = balls[0].pos[1] - balls[1].pos[1];
    const dist = Math.sqrt(dx * dx + dy * dy);
    // Positionally separated — at or past the contact distance (2r=1).
    expect(dist).toBeGreaterThanOrEqual(1 - 1e-9);
    // Velocities exchanged direction so they're now SEPARATING (a goes −X, b goes +X).
    expect(balls[0].vel[0]).toBeLessThan(0);
    expect(balls[1].vel[0]).toBeGreaterThan(0);
  });

  it("with ballRadius=0 (legacy) keeps point-particle behaviour", () => {
    // Regression guard: code that doesn't opt into ball-ball must see the same
    // trajectories it did before SP9 #80.
    const a: Ball[] = [{ pos: [0, 0, 0], vel: [+2, 0, 0] }];
    const b: Ball[] = [{ pos: [0.6, 0, 0], vel: [-2, 0, 0] }];
    const merged: Ball[] = [
      { pos: [...a[0].pos] as [number, number, number], vel: [...a[0].vel] as [number, number, number] },
      { pos: [...b[0].pos] as [number, number, number], vel: [...b[0].vel] as [number, number, number] },
    ];
    stepLottery(merged, 1 / 60, { ...params, gravity: 0 });
    // No overlap resolution → balls pass through each other (centre distance
    // SHRINKS as they integrate); velocities unchanged.
    expect(merged[0].vel[0]).toBeCloseTo(2);
    expect(merged[1].vel[0]).toBeCloseTo(-2);
  });

  it("skips released balls so the chute animation owns them", () => {
    // Phase-2-style regression guard: stepLottery must leave released balls
    // strictly alone, so the renderer's chute animation isn't fought by the
    // cylinder wall.
    const balls: Ball[] = [
      {
        pos: [6, 0, 0], // outside cylinder; would normally be snapped
        vel: [50, 1, 0],
        released: true,
        slotIndex: 0,
      },
    ];
    const before = { pos: [...balls[0].pos], vel: [...balls[0].vel] };
    stepLottery(balls, 1 / 60, params);
    expect(balls[0].pos).toEqual(before.pos);
    expect(balls[0].vel).toEqual(before.vel);
  });
});

describe("quadraticBezier", () => {
  // The chute path animation samples this curve every frame; the tests pin
  // the three boundary conditions that the renderer relies on (start, end,
  // midpoint pulled toward control).

  it("returns p0 at t=0", () => {
    expect(quadraticBezier([1, 2, 3], [10, 10, 10], [4, 5, 6], 0)).toEqual([1, 2, 3]);
  });

  it("returns p2 at t=1", () => {
    expect(quadraticBezier([1, 2, 3], [10, 10, 10], [4, 5, 6], 1)).toEqual([4, 5, 6]);
  });

  it("at t=0.5 lies on the segment from midpoint-of-(p0,p2) toward p1", () => {
    // Quadratic Bezier midpoint = (p0 + 2*p1 + p2) / 4.
    const p0: [number, number, number] = [0, 0, 0];
    const p1: [number, number, number] = [4, 8, 0];
    const p2: [number, number, number] = [8, 0, 0];
    const m = quadraticBezier(p0, p1, p2, 0.5);
    expect(m[0]).toBeCloseTo(4);
    expect(m[1]).toBeCloseTo(4); // (0 + 2*8 + 0) / 4 = 4
    expect(m[2]).toBeCloseTo(0);
  });
});
