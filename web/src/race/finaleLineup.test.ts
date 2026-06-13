import { describe, expect, it } from "vitest";
import {
  ARCH_RADIUS,
  chuteSlots,
  cradleRise,
  IRIS_ANCHOR_RATIO,
  lineupOrder,
  pathLength,
  RAIL_SEP_HALF,
  sampleAlongPath,
  sideAxis,
  slotIndexForId,
  podiumLayout,
  podiumPath,
  podiumSlots,
  podiumStepRaise,
  staircaseLayout,
  staircasePath,
  staircaseSlots,
  stairWorld,
  troughPath,
  troughSlots,
  U_RADIUS,
  WIRE_R,
  wirePath,
  wireRails,
  type PodiumDims,
  type StaircaseDims,
  type TroughDims,
  type Vec3,
} from "./finaleLineup";

const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

describe("lineupOrder", () => {
  it("returns the authoritative finish order winner-first", () => {
    expect(lineupOrder([2, 1, 3], 3)).toEqual([2, 1, 3]);
  });

  it("appends ids missing from finishOrder by ascending id (defensive)", () => {
    // finishOrder names only 2 of 4 marbles → the rest fill trailing slots by id.
    expect(lineupOrder([3, 1], 4)).toEqual([3, 1, 2, 4]);
  });

  it("falls back to ascending ids when finishOrder is undefined", () => {
    expect(lineupOrder(undefined, 3)).toEqual([1, 2, 3]);
  });
});

describe("slotIndexForId", () => {
  it("maps a marble id to its slot (0 = winner) via the finish order", () => {
    expect(slotIndexForId([2, 1, 3], 2, 3)).toBe(0);
    expect(slotIndexForId([2, 1, 3], 1, 3)).toBe(1);
    expect(slotIndexForId([2, 1, 3], 3, 3)).toBe(2);
  });
});

describe("chuteSlots", () => {
  const end: Vec3 = [0, 10, 100];
  const dir: Vec3 = [0, 0, 1]; // down-course +Z, horizontal

  it("lays count colinear slots single-file from the finish along dir", () => {
    const slots = chuteSlots(end, dir, 3, 0.8, 0.4);
    expect(slots).toHaveLength(3);
    // all share the finish x/y (flat queue along +Z), strictly increasing z
    for (const s of slots) {
      expect(s[0]).toBeCloseTo(0);
      expect(s[1]).toBeCloseTo(10);
    }
    expect(slots[0][2]).toBeLessThan(slots[1][2]);
    expect(slots[1][2]).toBeLessThan(slots[2][2]);
  });

  it("spaces adjacent slots by one ball diameter plus the gap", () => {
    const r = 0.8;
    const gap = 0.4;
    const slots = chuteSlots(end, dir, 4, r, gap);
    const spacing = 2 * r + gap;
    for (let i = 1; i < slots.length; i++) {
      const dz = slots[i][2] - slots[i - 1][2];
      expect(dz).toBeCloseTo(spacing);
    }
  });

  it("normalizes a non-unit direction so spacing stays in world units", () => {
    const slots = chuteSlots(end, [0, 0, 5], 2, 0.8, 0.4); // |dir| = 5
    const dz = slots[1][2] - slots[0][2];
    expect(dz).toBeCloseTo(2 * 0.8 + 0.4); // not 5x that
  });

  it("honours an explicit start offset for slot 0 while keeping the spacing", () => {
    // The renderer pushes slot 0 past the finish ring; spacing must be unchanged.
    const slots = chuteSlots([0, 0, 0], [0, 0, 1], 3, 0.8, 0.4, 3.6);
    expect(slots[0][2]).toBeCloseTo(3.6); // winner clears the ring
    expect(slots[1][2] - slots[0][2]).toBeCloseTo(2 * 0.8 + 0.4);
    expect(slots[2][2] - slots[1][2]).toBeCloseTo(2 * 0.8 + 0.4);
  });
});

describe("sideAxis", () => {
  it("returns a unit horizontal axis perpendicular to the flattened downDir", () => {
    const side = sideAxis([0, 0, 1]); // flat = +Z → side = cross(UP,+Z) = (1,0,0)... here (fz,0,-fx)=(1,0,-0)
    expect(side[1]).toBe(0); // horizontal
    expect(Math.hypot(side[0], side[2])).toBeCloseTo(1); // unit
    expect(dot(side, [0, 0, 1])).toBeCloseTo(0); // ⊥ to downDir
  });

  it("ignores the vertical component of downDir (flattens first)", () => {
    const side = sideAxis([0, -5, 5]); // descending +Z → same side as flat +Z
    expect(dot(side, [0, 0, 1])).toBeCloseTo(0);
    expect(Math.hypot(side[0], side[2])).toBeCloseTo(1);
  });
});

describe("troughSlots", () => {
  const end: Vec3 = [0, 10, 100];
  // SP9 #45 wire rail: slots queue along the wire's RIGHT leg, winner at +side
  // (the lip end). downDir=+Z → side = cross(UP,+Z) = (+X,0,0), so the queue lies
  // along +X with winner closest to the +X end.
  const downDir: Vec3 = [0, 0, 1];
  const r = 0.8;
  const gap = 0.4;
  const dims: TroughDims = { funnelDrop: 2, descent: 4, halfWidth: 4.5 };
  const flat: Vec3 = [0, 0, 1]; // descent direction (perpendicular to the wire axis)
  const side = sideAxis(downDir); // (1,0,0): wire's long axis
  const spacing = 2 * r + gap;

  it("lays a single-file queue at cradle height (marble centre = wire.y + cradleRise(r)), winner (slot 0) closest to the lip (+side end)", () => {
    const count = 4;
    const slots = troughSlots(end, downDir, count, r, gap, dims);
    expect(slots).toHaveLength(count);
    // SP9 #49 (Vlad msg 1050): marble sits CRADLED between the two parallel
    // rails — centre sits cradleRise(r) above the rails' centreline plane
    // (= sqrt((r+WIRE_R)² − RAIL_SEP_HALF²)). Smaller than the SP9 #48
    // single-rail ride of (r + WIRE_R) but the marble still sits high enough
    // that most of the ball is above the rails (Vlad msg 1042 still holds).
    const yWire = end[1] - dims.funnelDrop - dims.descent; // rails' centreline at the right leg
    const yRide = yWire + cradleRise(r);
    for (const s of slots) expect(s[1]).toBeCloseTo(yRide);
    // every slot lies on the wire's right leg: zero lateral (flat) component vs slot 0
    // — the queue does not drift along the descent direction.
    for (const s of slots) expect(dot(sub(s, slots[0]), flat)).toBeCloseTo(0);
    // winner (slot 0) is furthest along +side; each later place one spacing back along −side.
    for (let i = 1; i < count; i++) {
      const back = dot(sub(slots[i - 1], slots[i]), side);
      expect(back).toBeCloseTo(spacing); // earlier slot is +spacing further along +side
    }
  });

  it("rests the winner one (radius+gap) clear of the wire LIP at +halfWidth", () => {
    const count = 3;
    const slots = troughSlots(end, downDir, count, r, gap, dims);
    const lipGap = r + gap;
    // Winner sits at +halfWidth − lipGap along +side from end.
    expect(dot(sub(slots[0], end), side)).toBeCloseTo(dims.halfWidth - lipGap);
  });

  // SP9 #76 (Vlad msg 1160 — «зону упора сместить чуть правее»): TroughDims.lipPad
  // shifts every slot RIGHT by `lipPad`, so the queue docks under the arch
  // overhang instead of one diameter shy. Slot spacing and Y are unchanged.
  it("shifts every slot right by lipPad without changing spacing or Y", () => {
    const count = 4;
    const padDims: TroughDims = { ...dims, lipPad: r };
    const base = troughSlots(end, downDir, count, r, gap, dims);
    const padded = troughSlots(end, downDir, count, r, gap, padDims);
    for (let p = 0; p < count; p++) {
      // each padded slot is r further along +side than the SP9 #54 baseline
      expect(dot(sub(padded[p], base[p]), side)).toBeCloseTo(r);
      // Y (cradle height) unchanged — lipPad doesn't move the rails
      expect(padded[p][1]).toBeCloseTo(base[p][1]);
    }
    // winner now PAST the arch base by (lipPad − lipGap) = r − (r + gap) = −gap
    const lipGap = r + gap;
    expect(dot(sub(padded[0], end), side)).toBeCloseTo(dims.halfWidth - lipGap + r);
  });
});

describe("troughPath", () => {
  const end: Vec3 = [0, 10, 100];
  const downDir: Vec3 = [0, 0, 1];
  const r = 0.8;
  const gap = 0.4;
  const dims: TroughDims = { funnelDrop: 2, descent: 4, halfWidth: 4.5 };
  const side = sideAxis(downDir); // (1,0,0) for +Z descent
  const count = 4;

  it("is a 12-waypoint marble-centre run: hole → neck → slide(3) → U-bend(6) → slot, with wp2..wp10 raised cradleRise(r) above the rails (SP9 #54)", () => {
    // SP9 #54 (Vlad msg 1071): marbles drop through the iris (wp0), exit the
    // spout (wp1), then ride cradled on the rails along the slide (wp2..wp4)
    // through the LEFT U-bend (wp5..wp10) and finally settle into their slot
    // (wp11 = terminal). The path STOPS at the U-exit and goes straight to
    // the slot — it does NOT traverse the floor or arch waypoints (those are
    // wire-only; the marble reaches them by virtue of the slot being on the
    // floor between U-exit and arch base).
    const slots = troughSlots(end, downDir, count, r, gap, dims);
    const p = 1; // 2nd place
    const path = troughPath(end, downDir, count, r, gap, p, dims);
    expect(path).toHaveLength(12);
    // wp0 = iris hole at the track end — marble centre passes through the iris
    expect(path[0]).toEqual(end);
    // wp1 = neck: spout exit, marble centre on spout axis, no ride offset yet
    expect(path[1][0]).toBeCloseTo(end[0]);
    expect(path[1][2]).toBeCloseTo(end[2]);
    expect(path[1][1]).toBeCloseTo(end[1] - dims.funnelDrop);
    // wp2..wp10 sit cradleRise(r) above the rails' centreline (SP9 #49).
    const ride = cradleRise(r);
    const yBot = end[1] - dims.funnelDrop - dims.descent; // rails' centreline at floor level
    const yRide = yBot + ride;
    // wp4 = SLIDE END (= wirePath[3] lifted): at (−halfWidth, yBot + 2·U_RADIUS)
    // for the wire centreline → at (−halfWidth, yBot + 2·U_RADIUS + ride) for the
    // marble centre. This is the entry to the U-bend.
    expect(dot(sub(path[4], end), side)).toBeCloseTo(-dims.halfWidth);
    expect(path[4][1]).toBeCloseTo(yBot + 2 * U_RADIUS + ride);
    // wp10 = U-EXIT (= wirePath[9] lifted): at (−halfWidth, yBot) for the
    // wire centreline → at (−halfWidth, yRide) for the marble centre. The
    // marble emerges going RIGHT along the floor toward its slot.
    expect(dot(sub(path[10], end), side)).toBeCloseTo(-dims.halfWidth);
    expect(path[10][1]).toBeCloseTo(yRide);
    // wp11 = this marble's slot — terminal waypoint, between U-exit and arch.
    // The marble takes a straight floor segment from wp10 to its slot rather
    // than visiting the floor mid / arch waypoints of wirePath.
    expect(path[11]).toEqual(slots[p]);
    expect(path[11][1]).toBeCloseTo(yRide);
  });

  it("shares waypoints 0..10 across marbles and diverges only at the terminal slot (SP9 #54)", () => {
    // All marbles take the same iris-drop → slide → U-bend trajectory; they
    // separate only at the final waypoint (the slot they queue against).
    const a = troughPath(end, downDir, count, r, gap, 0, dims);
    const b = troughPath(end, downDir, count, r, gap, 3, dims);
    expect(a.length).toBe(b.length);
    for (let i = 0; i < a.length - 1; i++) expect(a[i]).toEqual(b[i]);
    expect(a[a.length - 1]).not.toEqual(b[b.length - 1]);
  });
});

describe("wirePath", () => {
  // wirePath is the WIRE RAIL geometry — what the renderer feeds to TubeGeometry.
  // Decoupled from troughPath because the marble's centre rides (r + WIRE_R)
  // above this; the rail itself stays at its centreline heights. (SP9 #48.)
  const end: Vec3 = [0, 10, 100];
  const downDir: Vec3 = [0, 0, 1];
  const dims: TroughDims = { funnelDrop: 2, descent: 4, halfWidth: 4.5 };
  const side = sideAxis(downDir); // (1,0,0) for +Z descent
  const yBot = end[1] - dims.funnelDrop - dims.descent;

  it("returns 18 waypoints tracing neck → slide(3) → U-bend(6) → floor mid → arch(7) (SP9 #54)", () => {
    // SP9 #54 (Vlad msg 1071 — "делай загибы рельс полукруглыми"): the wire
    // centreline is a diagonal slide from the iris flank down to the left,
    // a true 180° semicircle wrapping the leftmost marble, a horizontal
    // floor, and a true 180° semicircle curling up at the right end. Both
    // bends use 6 sub-samples (N_ARC=6 → ≈30° per chord) so CatmullRom
    // traces a clean half-circle.
    const wp = wirePath(end, downDir, dims);
    expect(wp).toHaveLength(18);
    // wp0 = neck: directly under the iris, one funnelDrop below the mouth.
    expect(wp[0][0]).toBeCloseTo(end[0]);
    expect(wp[0][2]).toBeCloseTo(end[2]);
    expect(wp[0][1]).toBeCloseTo(end[1] - dims.funnelDrop);
    expect(dot(sub(wp[0], end), side)).toBeCloseTo(0);
    // wp3 = SLIDE END: at (−halfWidth, yBot + 2·U_RADIUS). Going LEFT-horizontal
    // at this point to match the U-bend top tangent.
    expect(dot(sub(wp[3], end), side)).toBeCloseTo(-dims.halfWidth);
    expect(wp[3][1]).toBeCloseTo(yBot + 2 * U_RADIUS);
    // wp9 = U-EXIT (last of 6 U-bend samples, θ=3π/2): at (−halfWidth, yBot),
    // going RIGHT-horizontal. The floor begins here.
    expect(dot(sub(wp[9], end), side)).toBeCloseTo(-dims.halfWidth);
    expect(wp[9][1]).toBeCloseTo(yBot);
    // wp10 = FLOOR MID: at centreline (s=0, y=yBot) — keeps CatmullRom flat
    // between the U-exit and the arch entry.
    expect(dot(sub(wp[10], end), side)).toBeCloseTo(0);
    expect(wp[10][1]).toBeCloseTo(yBot);
    // wp11 = ARCH ENTRY (k=0, θ=3π/2): at (+halfWidth, yBot) — the floor's
    // right end, the lip the winner packs against.
    expect(dot(sub(wp[11], end), side)).toBeCloseTo(dims.halfWidth);
    expect(wp[11][1]).toBeCloseTo(yBot);
    // wp17 = ARCH TOP (k=6, θ=5π/2=π/2): at (+halfWidth, yBot + 2·ARCH_RADIUS) —
    // the arch's apex, joined across rails by the cross-rail bridge in Race3D.
    expect(dot(sub(wp[17], end), side)).toBeCloseTo(dims.halfWidth);
    expect(wp[17][1]).toBeCloseTo(yBot + 2 * ARCH_RADIUS);
  });

  it("samples the U-bend as a true semicircle of radius U_RADIUS around (−halfWidth, yBot + U_RADIUS)", () => {
    // SP9 #54: the U-bend must be a half-circle, not an arbitrary smooth
    // curve. Every U-bend sample (wp4..wp9) must lie exactly U_RADIUS away
    // from the U's centre in the (side, up) plane — otherwise CatmullRom
    // would render an ellipse or noisy arc, breaking Vlad's "полукруглыми".
    const wp = wirePath(end, downDir, dims);
    const cs = -dims.halfWidth; // U centre side-coord
    const cy = yBot + U_RADIUS; // U centre height
    for (let k = 4; k <= 9; k++) {
      const s = dot(sub(wp[k], end), side);
      const dy = wp[k][1] - cy;
      const ds = s - cs;
      expect(Math.hypot(ds, dy)).toBeCloseTo(U_RADIUS);
    }
  });

  it("samples the arch as a true semicircle of radius ARCH_RADIUS around (+halfWidth, yBot + ARCH_RADIUS)", () => {
    // Same invariant on the RIGHT arch: every arch sample (wp11..wp17) must
    // lie exactly ARCH_RADIUS from the arch centre.
    const wp = wirePath(end, downDir, dims);
    const cs = +dims.halfWidth; // arch centre side-coord
    const cy = yBot + ARCH_RADIUS; // arch centre height
    for (let k = 11; k <= 17; k++) {
      const s = dot(sub(wp[k], end), side);
      const dy = wp[k][1] - cy;
      const ds = s - cs;
      expect(Math.hypot(ds, dy)).toBeCloseTo(ARCH_RADIUS);
    }
  });

  it("sits cradleRise(r) below the corresponding troughPath waypoints (marble cradled between two rails)", () => {
    // troughPath wp_i = wirePath[i - 1] + cradleRise(r) for i in 2..10 (the
    // SLIDE + U-bend run the marble traverses on the rails). Below we sample
    // the slide endpoint (path wp4 ↔ wp3) and the U-exit (path wp10 ↔ wp9)
    // to confirm the marble centre rides exactly cradleRise(r) above the
    // wire centreline along this whole stretch.
    const r = 0.8;
    const gap = 0.4;
    const ride = cradleRise(r);
    const wp = wirePath(end, downDir, dims);
    const path = troughPath(end, downDir, 4, r, gap, 0, dims);
    for (const [pathIdx, wireIdx] of [[4, 3], [10, 9]] as const) {
      expect(path[pathIdx][1] - wp[wireIdx][1]).toBeCloseTo(ride);
      expect(path[pathIdx][0]).toBeCloseTo(wp[wireIdx][0]);
      expect(path[pathIdx][2]).toBeCloseTo(wp[wireIdx][2]);
    }
  });
});

describe("cradleRise", () => {
  // Geometric sanity for the two-rail cradle (SP9 #49). A sphere of radius r
  // resting on two cylinders of radius WIRE_R offset ±RAIL_SEP_HALF: each
  // contact point sits (r + WIRE_R) from the sphere centre; the vertical leg
  // of that right triangle is the rise above the rails' centreline plane.
  it("equals sqrt((r + WIRE_R)² − RAIL_SEP_HALF²)", () => {
    const r = 0.8;
    const reach = r + WIRE_R;
    const expected = Math.sqrt(reach * reach - RAIL_SEP_HALF * RAIL_SEP_HALF);
    expect(cradleRise(r)).toBeCloseTo(expected);
  });

  it("is strictly less than the single-rail ride (r + WIRE_R)", () => {
    // Since RAIL_SEP_HALF > 0, the marble dips slightly between the rails
    // compared to riding on top of a single one.
    const r = 0.8;
    expect(cradleRise(r)).toBeLessThan(r + WIRE_R);
  });

  it("keeps the marble bottom above the rails' bottoms (most of ball above rails — Vlad msg 1042 still holds)", () => {
    // Marble bottom = ride − r. Rail bottom = −WIRE_R (rail centreline at 0).
    // For Vlad's "большая часть шара должна быть выше проволки" to read true,
    // the marble bottom must sit above the rail bottoms.
    const r = 0.8;
    expect(cradleRise(r) - r).toBeGreaterThan(-WIRE_R);
  });
});

describe("wireRails", () => {
  // SP9 #50 (Vlad msg 1055 — "рельсы должны начинаться по бокам от входного
  // отверстия воронки"): each rail now has 5 waypoints. wp0 is an irisAnchor at
  // the iris LEVEL with flat-offset ±aHalf = ±(radius · IRIS_ANCHOR_RATIO) so
  // the rail visibly flanks the funnel intake. wp1 is a neckFlank at the spout
  // exit at the SAME ±aHalf (vertical leg alongside the spout). wp2..wp4 keep
  // the SP9 #49 cradle width ±RAIL_SEP_HALF so the marble still cradles between
  // the rails on the bottom flat run.
  const end: Vec3 = [0, 10, 100];
  const downDir: Vec3 = [0, 0, 1]; // descent +Z → flat = +Z, side = +X
  const dims: TroughDims = { funnelDrop: 2, descent: 4, halfWidth: 4.5 };
  const r = 0.8;

  it("returns 20-waypoint rails: irisAnchor (iris level, aHalf) → neckFlank (spout exit, aHalf) → wirePath[0..17] shifted by ±RAIL_SEP_HALF (SP9 #54)", () => {
    // SP9 #54: each rail = 2 iris-flank prefix waypoints + the full 18-waypoint
    // wirePath polyline shifted along ±flat to cradle width. Length 2 + 18 = 20.
    const wp = wirePath(end, downDir, dims);
    const { near, far } = wireRails(end, downDir, r, dims);
    expect(near).toHaveLength(20);
    expect(far).toHaveLength(20);
    const aHalf = r * IRIS_ANCHOR_RATIO;
    // wp0 irisAnchor: at iris LEVEL (end.y), flat-offset ±aHalf (+Z here)
    expect(near[0][0]).toBeCloseTo(end[0]);
    expect(far[0][0]).toBeCloseTo(end[0]);
    expect(near[0][1]).toBeCloseTo(end[1]);
    expect(far[0][1]).toBeCloseTo(end[1]);
    expect(near[0][2]).toBeCloseTo(end[2] - aHalf);
    expect(far[0][2]).toBeCloseTo(end[2] + aHalf);
    // wp1 neckFlank: at spout-exit level, SAME ±aHalf (vertical leg alongside spout)
    expect(near[1][0]).toBeCloseTo(end[0]);
    expect(near[1][1]).toBeCloseTo(end[1] - dims.funnelDrop);
    expect(far[1][1]).toBeCloseTo(end[1] - dims.funnelDrop);
    expect(near[1][2]).toBeCloseTo(end[2] - aHalf);
    expect(far[1][2]).toBeCloseTo(end[2] + aHalf);
    // wp2..wp19: wirePath[0..17] shifted by ±RAIL_SEP_HALF along flat (+Z here)
    for (let i = 0; i < wp.length; i++) {
      expect(near[i + 2][0]).toBeCloseTo(wp[i][0]);
      expect(near[i + 2][1]).toBeCloseTo(wp[i][1]);
      expect(near[i + 2][2]).toBeCloseTo(wp[i][2] - RAIL_SEP_HALF);
      expect(far[i + 2][0]).toBeCloseTo(wp[i][0]);
      expect(far[i + 2][1]).toBeCloseTo(wp[i][1]);
      expect(far[i + 2][2]).toBeCloseTo(wp[i][2] + RAIL_SEP_HALF);
    }
  });

  it("keeps every cradle waypoint (wp2..wp19) parallel at exactly 2·RAIL_SEP_HALF so the marble cradles between the rails along the whole slide + U + floor + arch", () => {
    const { near, far } = wireRails(end, downDir, r, dims);
    for (let i = 2; i < near.length; i++) {
      const dx = far[i][0] - near[i][0];
      const dz = far[i][2] - near[i][2];
      expect(Math.hypot(dx, dz)).toBeCloseTo(2 * RAIL_SEP_HALF);
      expect(far[i][1]).toBeCloseTo(near[i][1]);
    }
  });

  it("keeps the iris and spout-flank waypoints (wp0, wp1) at exactly 2·aHalf — vertical legs flank the spout", () => {
    const { near, far } = wireRails(end, downDir, r, dims);
    const aHalf = r * IRIS_ANCHOR_RATIO;
    for (const i of [0, 1] as const) {
      const dx = far[i][0] - near[i][0];
      const dz = far[i][2] - near[i][2];
      expect(Math.hypot(dx, dz)).toBeCloseTo(2 * aHalf);
      expect(far[i][1]).toBeCloseTo(near[i][1]);
    }
    // and the leg is VERTICAL (wp0 and wp1 share x/z, only y changes)
    expect(near[1][0]).toBeCloseTo(near[0][0]);
    expect(near[1][2]).toBeCloseTo(near[0][2]);
    expect(far[1][0]).toBeCloseTo(far[0][0]);
    expect(far[1][2]).toBeCloseTo(far[0][2]);
  });

  it("places the iris anchors past the iris hole rim (= radius·1.3225 in Race3D) so the rails visibly flank the funnel intake (Vlad msg 1055)", () => {
    // The iris hole radius in Race3D.buildFinalePodium = neckR · 1.15 =
    // (radius · 1.15) · 1.15 = radius · 1.3225. aHalf must be ≥ that so the
    // rail's iris anchor sits at or past the hole rim, not inside the hole.
    expect(IRIS_ANCHOR_RATIO).toBeGreaterThanOrEqual(1.3225);
  });
});

describe("sampleAlongPath / pathLength", () => {
  const path: Vec3[] = [
    [0, 0, 0],
    [0, 0, 4],
    [3, 0, 4],
  ];

  it("pathLength sums the segment lengths", () => {
    expect(pathLength(path)).toBeCloseTo(7); // 4 + 3
  });

  it("clamps s≤0 to the start and s≥length to the end", () => {
    expect(sampleAlongPath(path, -1)).toEqual([0, 0, 0]);
    expect(sampleAlongPath(path, 999)).toEqual([3, 0, 4]);
  });

  it("samples a midpoint by arc length", () => {
    expect(sampleAlongPath(path, 2)).toEqual([0, 0, 2]); // halfway up the first segment
    expect(sampleAlongPath(path, 5.5)).toEqual([1.5, 0, 4]); // 1.5 into the second
  });
});

describe("finish staircase (Vlad msgs 2058–2082)", () => {
  const end: Vec3 = [0, 100, 0];
  const down: Vec3 = [0, 0, 1]; // stairWorld with this: local s → world +x (side), d → world +z
  const dims: StaircaseDims = {
    drop: 6,
    nUp: 7,
    nLo: 7,
    gUp: 1.36,
    gLo: 1.6,
    treadW: 3.2,
    depthUp: 1.92,
    depthLo: 4.96,
    railH: 1.76,
  };
  const R = 0.8;

  it("stairWorld maps local (s,d,yRel) into the (side, downDir) frame at end", () => {
    expect(stairWorld(end, down, 2, 3, -1)).toEqual([2, 99, 3]);
  });

  it("lays count slots on the lawn, winner furthest +side, level & single-file", () => {
    const slots = staircaseSlots(end, down, 8, R, 0, dims);
    expect(slots).toHaveLength(8);
    for (let p = 1; p < slots.length; p++) expect(slots[p][0]).toBeLessThan(slots[p - 1][0]); // winner-first (+side)
    for (const s of slots) expect(s[1]).toBeCloseTo(100 - dims.drop + R, 6); // lawn height
    for (const s of slots) expect(s[2]).toBeCloseTo(dims.depthLo, 6); // single-file at lower-flight depth
  });

  it("path starts at the track end and ends at the marble's lawn slot", () => {
    const slots = staircaseSlots(end, down, 8, R, 0, dims);
    const path = staircasePath(end, down, 8, R, 0, 0, dims);
    expect(path[0]).toEqual([0, 100 + R, 0]);
    expect(path[path.length - 1]).toEqual(slots[0]);
  });

  it("descends left-then-right: side-coord goes negative (налево) then positive (направо)", () => {
    const xs = staircasePath(end, down, 8, R, 0, 0, dims).map((p) => p[0]);
    expect(xs[1]).toBeLessThan(0); // first step heads −side
    const minX = Math.min(...xs);
    const minAt = xs.indexOf(minX);
    expect(minX).toBeLessThan(-1); // the turn reaches well into −side
    expect(minAt).toBeGreaterThan(1);
    expect(minAt).toBeLessThan(xs.length - 1); // turn is in the middle, not the ends
    expect(xs[xs.length - 1]).toBeGreaterThan(0); // lands on the +side lawn slot
  });

  it("descends monotonically in height from the track end to the lawn", () => {
    const ys = staircasePath(end, down, 8, R, 0, 0, dims).map((p) => p[1]);
    expect(ys[0]).toBeCloseTo(100 + R, 6);
    expect(ys[ys.length - 1]).toBeCloseTo(100 - dims.drop + R, 6);
    for (let i = 1; i < ys.length; i++) expect(ys[i]).toBeLessThanOrEqual(ys[i - 1] + 1e-9);
  });

  it("routes each finisher to a distinct slot by finish order (winner → slot 0)", () => {
    const finish = [3, 1, 4, 2, 5, 8, 6, 7];
    const slots = staircaseSlots(end, down, 8, R, 0, dims);
    const winnerSlot = slotIndexForId(finish, 3, 8); // marble 3 finished first
    expect(winnerSlot).toBe(0);
    const p = staircasePath(end, down, 8, R, 0, winnerSlot, dims);
    expect(p[p.length - 1]).toEqual(slots[0]);
  });

  it("layout splits the drop half per flight with the landing at mid-height", () => {
    const lay = staircaseLayout(dims);
    expect(lay.steps).toHaveLength(dims.nUp + dims.nLo);
    expect(lay.landing.yRel).toBeCloseTo(-dims.drop / 2, 6);
    expect(lay.yLawnRel).toBeCloseTo(-dims.drop, 6);
    // upper steps run −side, lower steps run +side
    expect(lay.steps[0].sideSign).toBe(-1);
    expect(lay.steps[dims.nUp].sideSign).toBe(1);
    // treads alternate black/white continuously across the landing seam
    for (let i = 1; i < lay.steps.length; i++) expect(lay.steps[i].parity).not.toBe(lay.steps[i - 1].parity);
  });
});

describe("finish podium (Vlad msgs 2278-2295)", () => {
  const end: Vec3 = [0, 10, 0];
  const downDir: Vec3 = [0, 0, 1]; // descend toward +z; side = sideAxis = [1,0,0]
  const r = 0.8;
  const gap = 0;
  const count = 8;
  const sDims: StaircaseDims = {
    drop: 4.2, nUp: 4, nLo: 4, gUp: 1.0, gLo: 1.12, treadW: 3.2, depthUp: 1.92, depthLo: 4.96, railH: 1.76,
  };
  const pod: PodiumDims = { plinthH: 1.6, lidH: 0.18, stepB: 0.28, stepS: 0.58, stepG: 0.9 };

  it("raises only the top-3 by their step height, winner highest", () => {
    expect(podiumStepRaise(0, pod)).toBe(pod.stepG);
    expect(podiumStepRaise(1, pod)).toBe(pod.stepS);
    expect(podiumStepRaise(2, pod)).toBe(pod.stepB);
    expect(podiumStepRaise(3, pod)).toBe(0);
    expect(pod.stepG).toBeGreaterThan(pod.stepS);
    expect(pod.stepS).toBeGreaterThan(pod.stepB);
  });

  it("podiumSlots: flat row (4-8) shares one Y; top-3 step up; winner highest", () => {
    const flat = staircaseSlots(end, downDir, count, r, gap, sDims);
    const slots = podiumSlots(end, downDir, count, r, gap, sDims, pod);
    // x/z match the staircase lineup exactly (same single-file line)
    for (let p = 0; p < count; p++) {
      expect(slots[p][0]).toBeCloseTo(flat[p][0]);
      expect(slots[p][2]).toBeCloseTo(flat[p][2]);
    }
    // places 4..8 all at the lid height (== staircase lawn Y, no raise)
    for (let p = 3; p < count; p++) expect(slots[p][1]).toBeCloseTo(flat[3][1]);
    // top-3 raised in strict order, winner highest of all
    expect(slots[0][1]).toBeGreaterThan(slots[1][1]);
    expect(slots[1][1]).toBeGreaterThan(slots[2][1]);
    expect(slots[2][1]).toBeGreaterThan(slots[3][1]);
    expect(slots[0][1]).toBe(Math.max(...slots.map((s) => s[1])));
  });

  it("podiumSlots: winner sits furthest +side, places march back along -side", () => {
    const side = sideAxis(downDir);
    const slots = podiumSlots(end, downDir, count, r, gap, sDims, pod);
    // projection on side decreases from winner (slot 0) to last place
    for (let p = 1; p < count; p++) {
      const prev = dot(slots[p - 1], side);
      const cur = dot(slots[p], side);
      expect(prev).toBeGreaterThan(cur);
    }
  });

  it("podiumPath ends exactly at the marble's podium slot", () => {
    const slots = podiumSlots(end, downDir, count, r, gap, sDims, pod);
    for (const idx of [0, 1, 2, 5]) {
      const path = podiumPath(end, downDir, count, r, gap, idx, sDims, pod);
      const last = path[path.length - 1];
      expect(last[0]).toBeCloseTo(slots[idx][0]);
      expect(last[1]).toBeCloseTo(slots[idx][1]);
      expect(last[2]).toBeCloseTo(slots[idx][2]);
    }
    // winner's path terminus is lifted onto the gold step vs the staircase lawn
    const stairEnd = staircasePath(end, downDir, count, r, gap, 0, sDims);
    const podEnd = podiumPath(end, downDir, count, r, gap, 0, sDims, pod);
    expect(podEnd[podEnd.length - 1][1]).toBeGreaterThan(stairEnd[stairEnd.length - 1][1]);
  });

  it("podiumLayout: plinth/lid stack, lid top == staircase foot, steps over top-3", () => {
    const lay = podiumLayout(count, r, gap, sDims, pod);
    const sLay = staircaseLayout(sDims);
    // lid top sits at the staircase foot height (so marbles roll onto the lid)
    expect(lay.lid.yRelTop).toBeCloseTo(sLay.yLawnRel);
    // plinth body sits directly under the lid
    expect(lay.lid.yRelBot).toBeCloseTo(lay.plinth.yRelTop);
    expect(lay.plinth.yRelTop - lay.plinth.yRelBot).toBeCloseTo(pod.plinthH);
    expect(lay.lid.yRelTop - lay.lid.yRelBot).toBeCloseTo(pod.lidH);
    // exactly 3 steps (top-3), each starting at the lid top with its step height
    expect(lay.steps.length).toBe(3);
    expect(lay.steps[0].h).toBe(pod.stepG);
    for (const st of lay.steps) expect(st.yRelBot).toBeCloseTo(lay.lid.yRelTop);
    // one engraved number per place, on the front (+downDir) face
    expect(lay.numbers.length).toBe(count);
    expect(lay.frontDRel).toBeGreaterThan(sDims.depthLo);
    // plinth spans the whole lineup laterally (winner + last place within sHalf)
    const slots = podiumSlots(end, downDir, count, r, gap, sDims, pod);
    const side = sideAxis(downDir);
    for (const p of [0, count - 1]) {
      const sCoord = dot(slots[p], side); // since end is origin on side here
      expect(Math.abs(sCoord - lay.plinth.sCenter)).toBeLessThanOrEqual(lay.plinth.sHalf + 1e-6);
    }
  });
});
