// Pure physics for the pre-race "lottery" intro: flag marbles tumbling inside a
// CYLINDRICAL drum (axis along Z). Purely cosmetic — it never touches a race
// outcome, so it is free to use ordinary floating-point motion (no determinism
// contract here). Kept free of three.js/canvas so the confinement and bounce
// behaviour are unit-testable; LotteryIntro.tsx is the thin renderer over it.
//
// SP9 #78 Phase 3 (Vlad msg 1183, 2026-05-24 + reference photo msg 1184): the
// drum is now a flat cylinder viewed face-on, not a sphere. Confinement is
// 2D-circular in the XY plane (the disc face) plus a thin band along Z (the
// disc depth). The drum itself spins around the Z axis — when a ball touches
// the cylinder wall, friction at the contact carries the ball tangentially
// toward the wall's tangential velocity, so the spinning shell agitates the
// pile instead of the old cross-spinner.
//
// SP9 #80 (Vlad msg 1207, 2026-05-24 — «шары сейчас как будто прилипли к
// внутреней поверхности барабана а должны перекатываться внутри»): added
// pairwise ball-ball overlap resolution + impulse exchange in the XY plane
// so balls actually collide with each other instead of orbiting silently
// next to the wall.
//
// SP9 #80.6 Phase D.2 (2026-05-24): wall friction switched from a constant
// velocity-LERP (`spinDrag`) to a proper Coulomb impulse cap. The old model
// removed the same FRACTION of tangent-mismatch per contact regardless of
// how hard the ball hit the wall — a ball just grazing along the wall lost
// the same proportion of tangent slip as a ball slamming into it. That is
// unphysical and produced two visible failure modes: (1) with low spinDrag
// the wall didn't carry the pile enough, balls stayed stagnant; (2) with
// high spinDrag grazing contacts dragged the ball to the wall's velocity in
// a single frame, gluing it to the rim. Coulomb friction caps the friction
// impulse at µ · |jN| where jN is the normal impulse magnitude — grazing
// contacts get a tiny tangent correction, hard hits get a large one, both
// proportional to the contact force. This is the same friction model used
// in standard rigid-body sims.
//
// Phase-2 stepRelease (damped spring to a lineup slot) is removed: Vlad's
// Phase 3 release sequence is a chute-slide along a fixed parametric path,
// not a free spring, so the renderer drives the released balls directly.
// `released` is kept on the Ball so stepLottery still skips them.

export type Vec3 = [number, number, number];

export interface Ball {
  pos: Vec3;
  vel: Vec3;
  // Phase 2/3 — release-sequence bookkeeping. Optional so the existing
  // tumble-only test cases still compile unchanged.
  // While `released` is false the ball is owned by stepLottery and tumbles
  // inside the drum; once true it's owned by the renderer (chute path
  // animation) and stepLottery skips it.
  released?: boolean;
  // Cosmetic stagger time (seconds since the release sequence began) when
  // this ball pops out of the dispenser. The renderer flips `released` when
  // elapsed time reaches releaseAt.
  releaseAt?: number;
  // Slot index 0..N-1 assigned at release time. Filled right-to-left so the
  // first released ball lands in slot 0 (rightmost), the last in slot N-1
  // (leftmost), matching the reference photo's tray-fill order.
  slotIndex?: number;
  // Wall-clock origin for the chute path traversal. The renderer reads
  // (now - pathStartMs) / pathDurationMs to get a 0..1 progress and uses
  // that to drive a Bezier curve into the slot.
  pathStartMs?: number;
}

export interface DrumParams {
  radius: number; // inner radius of the disc face (XY plane) — measured to ball CENTRE (already minus ball radius)
  depth: number; // half-depth of the disc band (|z| ≤ depth)
  gravity: number; // downward acceleration (negative pulls toward -Y)
  restitution: number; // 0..1 energy kept on a wall bounce
  spin: number; // drum's angular velocity around Z (rad/s) — sign sets direction
  // SP9 #80.6 Phase D.2 — Coulomb friction coefficient at the wall. The
  // tangent-correcting impulse applied per contact is bounded by
  // |jT| ≤ kineticMu · |jN|, so the maximum tangent change per frame is
  // proportional to the normal impulse, not a fixed fraction of the slip.
  // Typical values: 0.3 (slick plastic-on-plastic), 0.45 (rubber-ish carry),
  // 0.6+ (sticky). Replaces the pre-D.2 `spinDrag` constant.
  kineticMu: number;
  // SP9 #80 — ball radius for pairwise collisions. Optional so the existing
  // unit tests (single ball) work unchanged; when omitted or ≤0 the pairwise
  // pass is a no-op and stepLottery degrades to its pre-#80 single-ball
  // behaviour. The drum's `radius` ABOVE is the wall-to-centre distance and
  // is independent of this — radius=4, ballRadius=0.55 means a 4-unit-radius
  // bore filled with 1.1-unit-diameter balls.
  ballRadius?: number;
  // SP9 #80 — restitution for ball-ball collisions (separate from wall
  // restitution so we can keep wall bounces softer than ball-ball pings).
  // Defaults to `restitution` if undefined.
  ballRestitution?: number;
}

// stepLottery advances every non-released ball by dt: gravity, then confines
// each to the cylinder, then resolves pairwise ball-ball overlaps (SP9 #80).
// The radial confinement is the dominant interaction (gravity drags balls to
// the rim, where the drum's spin then drags them tangentially via Coulomb
// friction — SP9 #80.6 Phase D.2). The Z confinement is a soft band that
// keeps balls inside the disc's depth. The ball-ball pass is what makes the
// pile look like it's tumbling rather than a single congealed mass orbiting
// the wall. Mutates in place.
export function stepLottery(balls: Ball[], dt: number, p: DrumParams): void {
  for (const b of balls) {
    if (b.released) continue;
    // Integrate gravity + position.
    b.vel[1] += p.gravity * dt;
    b.pos[0] += b.vel[0] * dt;
    b.pos[1] += b.vel[1] * dt;
    b.pos[2] += b.vel[2] * dt;

    // Radial confinement in the XY plane: if the ball is past the cylinder
    // wall, snap it back, reflect the outward velocity component, then mix in
    // the wall's tangential velocity so the spinning drum drags the ball.
    const rxy = Math.sqrt(b.pos[0] * b.pos[0] + b.pos[1] * b.pos[1]);
    if (rxy > p.radius && rxy > 0) {
      const nx = b.pos[0] / rxy;
      const ny = b.pos[1] / rxy;
      b.pos[0] = nx * p.radius;
      b.pos[1] = ny * p.radius;
      const vDotN = b.vel[0] * nx + b.vel[1] * ny;
      if (vDotN > 0) {
        // Normal impulse magnitude jN = (1 + e) · vDotN; subtract it along
        // the outward normal to reverse + damp the radial component.
        const jN = (1 + p.restitution) * vDotN;
        b.vel[0] -= jN * nx;
        b.vel[1] -= jN * ny;
        // Drum's wall velocity at the contact point is ω×r in the XY plane:
        // for unit outward normal (nx, ny), tangent direction (tx, ty) is
        // (-ny, +nx) and the wall's tangent speed is spin · radius.
        const tx = -ny;
        const ty = +nx;
        const vTan = b.vel[0] * tx + b.vel[1] * ty;
        const wallTan = p.spin * p.radius; // dot of (wallTx,wallTy) with (tx,ty)
        const slip = wallTan - vTan;
        // Coulomb cap (SP9 #80.6 Phase D.2): the tangent-correcting impulse
        // is bounded by µ·jN, so grazing contacts (jN small) can only nudge
        // the tangent, and hard hits (jN large) can carry it. The corrected
        // tangent change is `slip` itself when µ·jN exceeds it (full grip),
        // otherwise clamped to ±µ·jN in the slip's direction (kinetic
        // friction). This replaces the pre-D.2 constant-fraction LERP, which
        // either glued grazing balls (high µ) or failed to carry the pile
        // (low µ); the cap is what makes both regimes work with a single µ.
        const jTmax = p.kineticMu * jN;
        let jT: number;
        if (slip >= 0) jT = Math.min(slip, jTmax);
        else jT = -Math.min(-slip, jTmax);
        b.vel[0] += jT * tx;
        b.vel[1] += jT * ty;
      }
    }
    // Z confinement: thin band along the drum's axis. Outside it, reflect.
    if (b.pos[2] > p.depth) {
      b.pos[2] = p.depth;
      if (b.vel[2] > 0) b.vel[2] = -b.vel[2] * p.restitution;
    } else if (b.pos[2] < -p.depth) {
      b.pos[2] = -p.depth;
      if (b.vel[2] < 0) b.vel[2] = -b.vel[2] * p.restitution;
    }
  }

  // SP9 #80 — pairwise ball-ball collisions in the XY plane.
  //
  // We do this AFTER per-ball integration + wall confinement so each pair
  // collides at its end-of-frame positions (predictor-corrector style). The
  // pass is O(n²) but n is 8 for the lottery, so 28 pair checks per substep
  // — trivial cost. Two responses per overlapping pair:
  //
  //   1. Positional projection: split the overlap evenly along the contact
  //      normal so the balls don't sit interpenetrating into the next frame.
  //   2. Impulse exchange: reflect the normal component of the relative
  //      velocity (equal mass elastic-ish bounce, scaled by ballRestitution).
  //      Tangential component is left alone (no friction model) so balls keep
  //      moving along the wall while bumping each other.
  //
  // The collisions live in the XY plane (the drum's face). The Z coordinate
  // is the disc depth, where the camera is looking ALONG; balls at very
  // different Z would visually overlap on screen anyway, so we don't gate
  // collisions by Z distance. Released balls are excluded — the renderer
  // owns their trajectory.
  const r2 = p.ballRadius ?? 0;
  if (r2 > 0) {
    const minDist = 2 * r2;
    const minDist2 = minDist * minDist;
    const eBall = p.ballRestitution ?? p.restitution;
    for (let i = 0; i < balls.length; i++) {
      const a = balls[i];
      if (a.released) continue;
      for (let j = i + 1; j < balls.length; j++) {
        const b = balls[j];
        if (b.released) continue;
        const dx = a.pos[0] - b.pos[0];
        const dy = a.pos[1] - b.pos[1];
        const d2 = dx * dx + dy * dy;
        if (d2 >= minDist2 || d2 === 0) continue;
        const d = Math.sqrt(d2);
        const nx = dx / d;
        const ny = dy / d;
        // Split the overlap evenly along the contact normal.
        const overlap = minDist - d;
        const half = overlap * 0.5;
        a.pos[0] += nx * half;
        a.pos[1] += ny * half;
        b.pos[0] -= nx * half;
        b.pos[1] -= ny * half;
        // Relative velocity along the contact normal (negative = approaching).
        const rvx = a.vel[0] - b.vel[0];
        const rvy = a.vel[1] - b.vel[1];
        const vn = rvx * nx + rvy * ny;
        if (vn >= 0) continue; // already separating — no impulse
        const jImp = -(1 + eBall) * vn * 0.5; // equal mass split
        a.vel[0] += jImp * nx;
        a.vel[1] += jImp * ny;
        b.vel[0] -= jImp * nx;
        b.vel[1] -= jImp * ny;
      }
    }
  }
}

// quadraticBezier samples a quadratic Bezier curve at t∈[0,1]. Used by the
// renderer to interpolate released-ball positions along the chute path
// (drum exit → chute mid → slot). Exposed from this module so the curve
// shape is the same in tests as in prod, in case we later want to assert
// timing constraints (e.g. "ball reaches slot within RELEASE_PATH_MS").
export function quadraticBezier(p0: Vec3, p1: Vec3, p2: Vec3, t: number): Vec3 {
  const u = 1 - t;
  return [
    u * u * p0[0] + 2 * u * t * p1[0] + t * t * p2[0],
    u * u * p0[1] + 2 * u * t * p1[1] + t * t * p2[1],
    u * u * p0[2] + 2 * u * t * p1[2] + t * t * p2[2],
  ];
}
