// drumScene is the shared geometry + helpers for the lottery-drum stage.
// LotteryIntro is the original consumer; Race3D will mount the same cluster
// inside the unified pre-race+race scene (SP9 #80.6, Vlad msg 1236) so the
// camera no longer crosses between two separate three.js scenes at the
// BC→RACING handoff.
//
// Everything here is PURE three.js + math — no React, no DOM. The only
// behaviour-carrying export is `stepLottery` (re-exported from lotteryDrum
// for caller convenience). Geometry builders return groups; the caller owns
// scene attachment and disposal.

import * as THREE from "three";
import { cradleRise, pathLength, sampleAlongPath, type TroughDims, type Vec3, WIRE_R, wirePath, wireRails } from "./finaleLineup";
import type { Ball, DrumParams } from "./lotteryDrum";

// ── Scene constants (kept in sync with LotteryIntro.tsx pre-#80.6) ─────────
export const MARBLE_RADIUS = 0.55; // fits 8 marbles on one row
export const DRUM_RADIUS = 4;
export const DRUM_DEPTH = 0.7;
export const DRUM_Y = 2.5;
// SP9 #80.5 (Vlad msgs 1231/1239, 2026-05-24) — 1.5 rad/s (≈14 RPM) is below
// the centripetal-lock threshold √(g/R)=1.687 rad/s for our bore. See
// LotteryIntro.tsx (pre-extraction) for the full derivation. Keep below 1.687.
export const DRUM_SPIN = 1.5;

export const SLOT_COUNT = 8;
export const SLOT_PITCH = 2.0;
export const SLOT_Y = -6.5;
export const RAIL_Z = 0;

export const DISPENSER_Y = DRUM_Y - DRUM_RADIUS - 0.5;
export const DISPENSER_W = 1.6;
export const DISPENSER_H = 1.0;
export const DISPENSER_D = 1.6;

// Wire-rail geometry (matches finale podium's wireRails recipe — SP9 #80
// Vlad msg 1221). Slide → U-bend → floor → arch. floorHalfW = (N-1)/2·pitch.
export const RAIL_HALFW = ((SLOT_COUNT - 1) * SLOT_PITCH) / 2;
export const RAIL_FUNNEL_DROP = 1.0;
export const RAIL_DESCENT = 3.5;
// Back-compute the rail FLOOR Y so marble centre rests exactly at SLOT_Y
// after cradleRise(r) — keeps every downstream SLOT_Y-anchored constant valid.
export const RAIL_Y_BOT = SLOT_Y - cradleRise(MARBLE_RADIUS);
export const RAIL_END_Y = RAIL_Y_BOT + RAIL_FUNNEL_DROP + RAIL_DESCENT;
export const RAIL_END: Vec3 = [0, RAIL_END_Y, RAIL_Z];
export const RAIL_DOWN_DIR: Vec3 = [0, 0, 1];
export const RAIL_DIMS: TroughDims = {
  funnelDrop: RAIL_FUNNEL_DROP,
  descent: RAIL_DESCENT,
  halfWidth: RAIL_HALFW,
};

// Marble traversal speed along the dispense polyline (units/second). Per-ball
// duration = pathLength / DISPENSE_SPEED, so balls rolling further (slot 0,
// full floor span) take longer than balls landing near the U-exit — visual
// roll-rate stays constant for every ball.
export const DISPENSE_SPEED = 18;

// ── Release-sequence timing (seconds since BETTING_CLOSED entry) ───────────
// Server-side MARBLE_BETTING_CLOSED_SEC must match STIR_DURATION + the
// release-and-settle tail (≈9.6s for 8 marbles at 1.15s stagger). Vlad
// msg 1764 (2026-05-28) — «возможность делать ставки должна пропадать только
// непосредственно перед тем как начнет выкатываться первый шар на старт» —
// asked us to shrink the pre-release stir so bets close ≈ the same moment
// the first marble starts rolling, instead of 20s before. The drum already
// stirs visibly during BETTING_OPEN so collapsing the BETTING_CLOSED-side
// stir to a brief 2s lead-in (DRUM_FOCUS + camera pan-lead) keeps the
// release feel without delaying betting close 20s.
export const STIR_DURATION = 2.0;
export const DOOR_OPEN_AT = STIR_DURATION;
export const DOOR_OPEN_DUR = 0.3;
export const RELEASE_START = STIR_DURATION + 0.35;
export const RELEASE_STAGGER = 1.15;
// BAR_LIFT_AT trails the last marble release by ~1.2s; keep it relative to
// STIR_DURATION so tweaking the pre-release window doesn't desync the bar.
export const BAR_LIFT_AT = STIR_DURATION + 9.6;
export const BAR_LIFT_DUR = 0.35;
export const BAR_Y_DOWN = SLOT_Y + MARBLE_RADIUS - 0.05;
export const BAR_Y_CLEAR = SLOT_Y + MARBLE_RADIUS + 1.4;
export const BAR_FLY_UP_SPEED = 4.0;
// Lottery-scene free-fall gravity during the RACING window — slower than
// real g so the start moment plays out at a watchable pace.
export const FALL_GRAVITY = -3.6;

// SP9 #107 (Vlad msg 1294, 2026-05-24): the periodic stir impulse is gone —
// see Race3D.tsx::drumOwnsFrame for the rationale. Mixing now comes from
// gravity + drum spin (Coulomb friction at the wall, SP9 #80.6 Phase D.2) +
// ball-ball collisions (SP9 #80). The constants STIR_IMPULSE_INTERVAL_MS /
// STIR_IMPULSE_MAG are intentionally removed so a future caller cannot
// silently re-introduce the floating-balls bug.

export const DRUM_PARAMS: DrumParams = {
  radius: DRUM_RADIUS - MARBLE_RADIUS,
  depth: DRUM_DEPTH - MARBLE_RADIUS / 2,
  gravity: -9.81,
  restitution: 0.55,
  spin: DRUM_SPIN,
  // SP9 #80.6 Phase D.2 — Coulomb friction coefficient. With the impulse cap
  // (|jT| ≤ µ·|jN|) the same single value gives both behaviours we want:
  // hard hits carry the ball into orbit (large jN → large jT), grazing
  // contacts don't glue it (small jN → tiny jT). Replaces the pre-D.2
  // `spinDrag: 0.16` constant-fraction LERP.
  //
  // SP9 #130 (Vlad msg 1367, 2026-05-25 «скорость перемешивания шаров не
  // соответствует скорости вращения барабана — скорость вращения барабана
  // нормальная, а скорость перемешивания шаров низкая»): bumped 0.45 → 0.85.
  // Root cause analysis: the wall-tangent impulse fires only when a ball is
  // moving INTO the wall (vDotN > 0), and that condition is dominated by
  // the gravity-driven radial press at the BOTTOM of the bore — sides
  // contribute almost no jN because gravity there is purely tangential.
  // With µ=0.45 the per-frame tangent transfer at bottom contact was
  // ~µ·(1+e)·g·dt ≈ 0.45·1.55·9.81·(1/60) ≈ 0.115 m/s per substep, and the
  // wall is moving at spin·radius = 1.5·3.45 ≈ 5.18 m/s — a 45× gap that
  // balls couldn't close before tangent motion carried them off the bottom
  // contact patch and onto the sides where coupling is near zero. Net
  // effect: drum visibly rotates, pile barely co-rotates, mixing reads as
  // slow. µ=0.85 ≈ ABS-on-rubber range, nearly doubles the per-bottom-
  // contact tangent transfer (0.115 → 0.218 m/s per substep at the bottom),
  // so balls now spin up far enough to climb meaningfully up the rising
  // wall before falling back — visibly tumbling at a rate that reads as
  // matching the drum's rotation. The Coulomb cap |jT| ≤ µ·|jN| stays in
  // force, so the side-of-bore "no normal press" case still produces zero
  // tangent impulse → no centrifuge gluing.
  kineticMu: 0.85,
  ballRadius: MARBLE_RADIUS,
  ballRestitution: 0.62,
};

export const PRE_RACE_STATES: ReadonlySet<string> = new Set([
  "SCHEDULED",
  "BETTING_OPEN",
  "BETTING_CLOSED",
]);

// slotX maps a slot index (0 = leftmost when viewed from +Z) to its world X.
// 8 slots, pitch 2 → X ∈ {+7,+5,+3,+1,−1,−3,−5,−7}.
export function slotX(i: number, n: number): number {
  return ((n - 1) / 2 - i) * SLOT_PITCH;
}

// seedBalls returns `n` ball physics records, uniformly scattered inside the
// drum bore with energetic random velocities so the initial frame already
// shows motion.
export function seedBalls(n: number): Ball[] {
  const balls: Ball[] = [];
  const rMax = DRUM_PARAMS.radius;
  for (let i = 0; i < n; i++) {
    const r = rMax * Math.sqrt(Math.random());
    const a = Math.random() * Math.PI * 2;
    balls.push({
      pos: [r * Math.cos(a), r * Math.sin(a), (Math.random() - 0.5) * DRUM_PARAMS.depth * 0.5],
      vel: [(Math.random() - 0.5) * 10, (Math.random() - 0.5) * 10, (Math.random() - 0.5) * 4],
      released: false,
    });
  }
  return balls;
}

// assignReleaseSchedule shuffles the balls into a random release order and
// stamps `releaseAt` + `slotIndex` on each. Must be called once before the
// BC release window opens (LotteryIntro / Race3D call it on the first
// BETTING_CLOSED frame).
//
// Vlad msg 1878 (28-May-2026): «шары в момент старта меняют позицию — это
// обман игрока, недопустимо». The dispense ends with drum ball i at
// raceSpawns[ball.slotIndex]; the race playback puts race marble i at
// course.spawns[i]. If slotIndex differs from the ball's own index, the
// flag-skinned drum sphere lands at a DIFFERENT lateral position than its
// matching race sphere, so when the drum hides and the race shows, every
// marble visibly jumps from its dispensed slot to its true race slot —
// reading as the simulator rearranging the starting lineup after bets
// closed.
//
// Fix: keep the random RELEASE ORDER (visual stagger — different marbles
// pop out at different times) but anchor slotIndex to the ball's own
// index, not its release index. Ball i (which carries marble #(i+1)'s
// flag in Race3D) now always lands at slot i = raceSpawns[i] = the
// simulator's start position for race marble #(i+1). Dispense end ==
// race start, no jump.
export function assignReleaseSchedule(balls: Ball[]): void {
  const order = balls.map((_, i) => i);
  for (let i = order.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [order[i], order[j]] = [order[j], order[i]];
  }
  for (let k = 0; k < order.length; k++) {
    const idx = order[k];
    const b = balls[idx];
    b.releaseAt = RELEASE_START + k * RELEASE_STAGGER;
    b.slotIndex = idx;
    b.released = false;
    b.pathStartMs = undefined;
  }
}

// ── Geometry builders ─────────────────────────────────────────────────────

export function buildDrum(): THREE.Group {
  const drum = new THREE.Group();
  drum.position.y = DRUM_Y;

  // Glass shell — cylinder along its OWN Y axis; rotate the mesh π/2 around
  // X so its axis points along world Z (drum viewed face-on by the camera).
  const shell = new THREE.Mesh(
    new THREE.CylinderGeometry(DRUM_RADIUS, DRUM_RADIUS, DRUM_DEPTH * 2, 96, 1, true),
    new THREE.MeshPhysicalMaterial({
      color: 0xdfeeff,
      metalness: 0,
      roughness: 0.05,
      transmission: 0.9,
      thickness: 0.45,
      ior: 1.5,
      transparent: true,
      opacity: 0.28,
      clearcoat: 1.0,
      clearcoatRoughness: 0.1,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  );
  shell.rotation.x = Math.PI / 2;
  drum.add(shell);

  // Cap discs (front + back) — slightly opaque glass.
  const capGeom = new THREE.CircleGeometry(DRUM_RADIUS, 96);
  const capMat = new THREE.MeshPhysicalMaterial({
    color: 0xdfeeff,
    metalness: 0,
    roughness: 0.05,
    transmission: 0.92,
    thickness: 0.2,
    ior: 1.5,
    transparent: true,
    opacity: 0.2,
    clearcoat: 1.0,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  const capFront = new THREE.Mesh(capGeom, capMat);
  capFront.position.z = DRUM_DEPTH;
  const capBack = new THREE.Mesh(capGeom, capMat);
  capBack.position.z = -DRUM_DEPTH;
  capBack.rotation.y = Math.PI;
  drum.add(capFront, capBack);

  // Thick chrome rim — the structural frame Vlad called for. Bigger torus
  // radius than Phase 3's wire ring so it reads as a metal hoop, not a line.
  // Two of them, one per cap.
  const rimGeom = new THREE.TorusGeometry(DRUM_RADIUS, 0.18, 24, 96);
  const rimMat = new THREE.MeshStandardMaterial({
    color: 0xd8e0e8,
    metalness: 0.95,
    roughness: 0.18,
  });
  const rimF = new THREE.Mesh(rimGeom, rimMat);
  rimF.position.z = DRUM_DEPTH;
  const rimB = new THREE.Mesh(rimGeom, rimMat);
  rimB.position.z = -DRUM_DEPTH;
  drum.add(rimF, rimB);

  // Bolts on the rim — 12 small spheres around each ring face. Sells the
  // "real machined drum" Vlad asked for.
  const boltMat = new THREE.MeshStandardMaterial({
    color: 0x8a9098,
    metalness: 0.85,
    roughness: 0.35,
  });
  const boltGeom = new THREE.SphereGeometry(0.11, 10, 8);
  const BOLT_COUNT = 12;
  for (let k = 0; k < BOLT_COUNT; k++) {
    const a = (k * Math.PI * 2) / BOLT_COUNT;
    for (const zSide of [+1, -1]) {
      const bolt = new THREE.Mesh(boltGeom, boltMat);
      bolt.position.set(
        Math.cos(a) * DRUM_RADIUS,
        Math.sin(a) * DRUM_RADIUS,
        zSide * (DRUM_DEPTH + 0.08),
      );
      drum.add(bolt);
    }
  }

  // Inner vanes — 6 radial fins whose rotation telegraphs the drum's motion.
  const vaneMat = new THREE.MeshStandardMaterial({
    color: 0xc4d0dc,
    metalness: 0.75,
    roughness: 0.3,
  });
  const vaneGeom = new THREE.BoxGeometry(DRUM_RADIUS * 0.85, 0.06, DRUM_DEPTH * 1.85);
  const VANE_COUNT = 6;
  for (let k = 0; k < VANE_COUNT; k++) {
    const angle = (k * Math.PI * 2) / VANE_COUNT;
    const vane = new THREE.Mesh(vaneGeom, vaneMat);
    vane.position.set(
      Math.cos(angle) * DRUM_RADIUS * 0.45,
      Math.sin(angle) * DRUM_RADIUS * 0.45,
      0,
    );
    vane.rotation.z = angle;
    drum.add(vane);
  }
  return drum;
}

// buildDispenser returns the dispenser housing + a separate hinged door
// (rotates around its hinge group's Z axis to swing open).
export function buildDispenser(): { group: THREE.Group; door: THREE.Group } {
  const group = new THREE.Group();
  const housingMat = new THREE.MeshStandardMaterial({
    color: 0x20262e,
    metalness: 0.65,
    roughness: 0.35,
  });
  const housing = new THREE.Mesh(
    new THREE.BoxGeometry(DISPENSER_W, DISPENSER_H, DISPENSER_D),
    housingMat,
  );
  housing.position.y = DISPENSER_Y;
  group.add(housing);

  const rimMat = new THREE.MeshStandardMaterial({
    color: 0xd8e0e8,
    metalness: 0.95,
    roughness: 0.18,
  });
  const rim = new THREE.Mesh(new THREE.TorusGeometry(0.5, 0.07, 12, 32), rimMat);
  rim.rotation.x = Math.PI / 2;
  rim.position.set(0, DISPENSER_Y + DISPENSER_H / 2 + 0.01, 0);
  group.add(rim);

  const door = new THREE.Group();
  door.position.set(0.5, DISPENSER_Y + DISPENSER_H / 2 + 0.02, 0);
  const flap = new THREE.Mesh(
    new THREE.BoxGeometry(1.0, 0.06, 1.0),
    new THREE.MeshStandardMaterial({
      color: 0x2e343c,
      metalness: 0.7,
      roughness: 0.3,
    }),
  );
  flap.position.set(-0.5, 0, 0);
  door.add(flap);
  group.add(door);
  return { group, door };
}

// buildWireRails renders the start-lineup rails via the finale podium's
// wireRails recipe (SLIDE → U-bend → FLOOR → ARCH), with the arch-top
// BRIDGE joining the two arch tops. Pure scenery — the marble dispense
// path is computed separately via DISPENSE_PREFIX (below).
export function buildWireRails(): THREE.Group {
  const group = new THREE.Group();
  const wireMat = new THREE.MeshStandardMaterial({
    color: 0xeef2f6,
    metalness: 1.0,
    roughness: 0.12,
    emissive: new THREE.Color(0xa8bcc8),
    emissiveIntensity: 0.18,
  });
  const rails = wireRails(RAIL_END, RAIL_DOWN_DIR, MARBLE_RADIUS, RAIL_DIMS);
  const buildRail = (poly: Vec3[]): THREE.Mesh => {
    const ctrl = poly.map((p) => new THREE.Vector3(p[0], p[1], p[2]));
    const curve = new THREE.CatmullRomCurve3(ctrl);
    return new THREE.Mesh(
      new THREE.TubeGeometry(curve, 192, WIRE_R, 12, false),
      wireMat,
    );
  };
  group.add(buildRail(rails.near));
  group.add(buildRail(rails.far));
  const archTopNear = new THREE.Vector3(...rails.near[rails.near.length - 1]);
  const archTopFar = new THREE.Vector3(...rails.far[rails.far.length - 1]);
  const archBridge = new THREE.CatmullRomCurve3([archTopNear, archTopFar]);
  group.add(new THREE.Mesh(new THREE.TubeGeometry(archBridge, 8, WIRE_R, 12, false), wireMat));
  return group;
}

// Shared dispense-path PREFIX (same for every ball) — dispenser exit → iris
// hole → spout neck → slide-intermediates → slide-end → U-bend samples →
// floor LEFT edge. Lifted by cradleRise(r) on the slide+U segments so the
// marble CENTRE rides cradled above the rail centreline (same convention as
// finaleLineup's troughPath). Each ball appends its own slot terminal
// (slotX, SLOT_Y, RAIL_Z) at release time so it stops at the assigned slot.
export const DISPENSE_PREFIX: Vec3[] = (() => {
  const wp = wirePath(RAIL_END, RAIL_DOWN_DIR, RAIL_DIMS);
  const ride = cradleRise(MARBLE_RADIUS);
  // wirePath layout: wp[0]=neck, wp[1..3]=slide intermediates+endpoint,
  // wp[4..3+N_ARC]=U-bend samples, wp[4+N_ARC]=floor midpoint,
  // wp[5+N_ARC..]=arch. The marble traverses wp[1..3+N_ARC] lifted by `ride`,
  // then jumps to its slot. N_ARC=6 (finaleLineup).
  const U_EXIT_IDX = 3 + 6;
  const path: Vec3[] = [];
  path.push([0, DISPENSER_Y - 0.2, RAIL_Z]); // dispenser door exit
  path.push([RAIL_END[0], RAIL_END[1], RAIL_END[2]]); // iris hole (marble drops in)
  path.push([RAIL_END[0], RAIL_END[1] - RAIL_FUNNEL_DROP, RAIL_END[2]]); // neck/spout exit
  for (let i = 1; i <= U_EXIT_IDX; i++) {
    path.push([wp[i][0], wp[i][1] + ride, wp[i][2]]);
  }
  return path;
})();

// buildLiftBar — single horizontal bar across the lineup that slides up at
// race-start to release all marbles in one motion (Vlad msg 1192).
export function buildLiftBar(): THREE.Mesh {
  const mat = new THREE.MeshStandardMaterial({
    color: 0xe24848,
    metalness: 0.55,
    roughness: 0.35,
    emissive: new THREE.Color(0x400000),
    emissiveIntensity: 0.7,
  });
  const span = (SLOT_COUNT - 1) * SLOT_PITCH + MARBLE_RADIUS * 2 + 0.6;
  const bar = new THREE.Mesh(new THREE.BoxGeometry(span, 0.22, 0.18), mat);
  bar.position.set(0, BAR_Y_DOWN, RAIL_Z + MARBLE_RADIUS + 0.2);
  return bar;
}

// SP9 #137 (Vlad msg 1434 «нужно расширить начало трека как показано на
// рисунке и флаги поставить на трек»): the legacy ceremonial pennants at
// the drum level have moved DOWN to the back corners of the widened
// start plaza, and the flag itself is now a SQUARE chess-pattern flag
// (see web/src/race/chessFlagTexture.ts). buildFlags() and the
// pennants[] field on DrumCluster are gone; the new flags are built in
// Race3D.tsx::buildPlazaFlags(course) where the plaza geometry is in
// scope.

// ── Cluster assembly + dispense-track builder ─────────────────────────────

// DispenseTrack — per-ball precomputed polyline + total arc length so the
// render loop can sample at constant DISPENSE_SPEED without recomputing
// pathLength every frame.
export type DispenseTrack = { poly: Vec3[]; length: number; durationMs: number };

// makeDispenseTrack builds the polyline for a single ball into its assigned
// slot, and computes the constant-speed duration.
export function makeDispenseTrack(slotIndex: number, marbleCount: number): DispenseTrack {
  const slotTerm: Vec3 = [slotX(slotIndex, marbleCount), SLOT_Y, RAIL_Z];
  const poly: Vec3[] = [...DISPENSE_PREFIX, slotTerm];
  const length = pathLength(poly);
  return {
    poly,
    length,
    durationMs: (length / DISPENSE_SPEED) * 1000,
  };
}

// sampleDispense returns the marble's world position at progress fraction
// `u` (0 → exit, 1 → slot). Clamped at both ends, so balls freeze at their
// slot once they arrive.
export function sampleDispense(track: DispenseTrack, u: number): Vec3 {
  const clamped = Math.max(0, Math.min(1, u));
  return sampleAlongPath(track.poly, clamped * track.length);
}

// DrumCluster — all the scene objects + per-ball state for the lottery
// stage. `attach(scene)` adds the groups; `dispose()` is a no-op (caller's
// scene disposal frees geometry/material via disposeObject3D).
export interface DrumCluster {
  group: THREE.Group; // parent group holding drum + dispenser + rails + bar
  drum: THREE.Group;
  door: THREE.Group;
  bar: THREE.Mesh;
}

// buildDrumCluster assembles a single parented group so the unified scene
// can position the whole stage by setting cluster.group.position. The drum
// itself stays at DRUM_Y inside the local frame.
//
// SP9 #137: ceremonial flags moved off this cluster — they now live at the
// back corners of the widened start plaza (Race3D.tsx::buildStartPlaza),
// which means the drum cluster no longer owns/animates any flag geometry.
export function buildDrumCluster(): DrumCluster {
  const group = new THREE.Group();
  const drum = buildDrum();
  group.add(drum);
  const { group: dispenserGroup, door } = buildDispenser();
  group.add(dispenserGroup);
  group.add(buildWireRails());
  const bar = buildLiftBar();
  group.add(bar);
  return { group, drum, door, bar };
}
