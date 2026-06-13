// Race3D renders the marble run in 3D with three.js. The static course geometry
// comes from GET /api/course (single-sourced with the server physics); the
// marbles are driven frame-by-frame from the revealed timeline's `points`
// channel via points3DFrameAt. This is the render path; it never computes
// outcomes, so the fairness guarantee is untouched.

import { useEffect, useRef, useState } from "react";
import * as THREE from "three";
import { EffectComposer } from "three/examples/jsm/postprocessing/EffectComposer.js";
import { RenderPass } from "three/examples/jsm/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/examples/jsm/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/examples/jsm/postprocessing/OutputPass.js";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import type { RaceDescriptor, Frame, NodeState } from "../api/types";
import { RequestError } from "../api/client";
import { flagTexture } from "./flagTexture";
import { chessFlagTexture } from "./chessFlagTexture";
import { makeNumberBadge } from "./numberBadge";
import { buildProgressTrack, computeLeadAheadRig, continuousProgress } from "./cameraRig";
import {
  advanceCameraSM,
  type CameraSM,
  drumFocusFrame,
  effectiveLerp,
  newCameraFrame,
  newCameraSM,
  pickCameraState,
  releasePanFrame,
  startEnsembleFrame,
} from "./cameraStateMachine";
import { type ColliderDesc, type CourseDesc, fetchRoundCourse, type NodeDesc } from "./courseGeometry";
import {
  assignReleaseSchedule,
  BAR_FLY_UP_SPEED,
  BAR_LIFT_AT,
  BAR_LIFT_DUR,
  BAR_Y_CLEAR,
  BAR_Y_DOWN,
  buildDrumCluster,
  type DispenseTrack,
  DISPENSE_SPEED,
  DOOR_OPEN_AT,
  DOOR_OPEN_DUR,
  DRUM_PARAMS,
  DRUM_SPIN,
  DRUM_Y,
  FALL_GRAVITY,
  MARBLE_RADIUS as DRUM_MARBLE_RADIUS,
  PRE_RACE_STATES,
  RAIL_Z,
  sampleDispense,
  seedBalls,
  slotX,
  SLOT_Y,
} from "./drumScene";
import { stepLottery } from "./lotteryDrum";
import { buildStartCastle, type StartCastle } from "./startCastle";
import { hedgeTexture, ruinedWallIvyTexture, stairTexture, stoneTileTexture } from "./courseTextures";
import { separateOverlapsXZ } from "./marbleSeparation";
import { finishedAt, nodesFrameAt, points3DFrameAt } from "./playback";
import { lineupOrder, pathLength, podiumLayout, podiumPath, podiumSlots, sampleAlongPath, slotIndexForId, staircaseLayout, stairWorld, WIRE_R, wireRails, type PodiumDims, type StaircaseDims, type TroughDims, type Vec3 } from "./finaleLineup";
import { disposeObject3D } from "./threeCleanup";

// Fallback marble sphere size, used only if the course payload omits a radius
// (older servers). The live radius comes from CourseDesc.radius so the drawn
// ball always matches the sim — vertical@v4 reports 0.8 (the SP8 #3 doubled ball).
const MARBLE_RADIUS = 0.8;

// SP9 #110.1 (Vlad msg 1309 «КДЕ БЛЯД ТРЕК ???»): server-side the procedural
// course centerline lives at y∈[-25, +220] (244 u of vertical descent),
// while the drum cluster + dispense rail + start-lineup pill rail render
// at y∈[-6.5, +6.5]. The two regions are spatially DISJOINT — DRUM_FOCUS
// (cameraStateMachine.ts) frames y∈[-17.6, +7.6], so during BETTING_CLOSED
// the player sees the drum but not the upcoming track the marbles are
// about to race down. Translating ALL course-coordinate-bearing geometry
// (centerline, colliders, dynamic nodes, finale podium, marble timeline
// samples) by -229 units along Y puts course-top at world y=-9, just
// below the start-lineup pill at y=-6.5: drum + dispense + start-lineup +
// first ~8u of the descending tube share one camera frame. The rest of the
// 244u descent extends into fog below the visible bottom (scene fog 34→120
// already in place) and is revealed as the LEAD_TRACK chase rig follows
// marbles down during RACING.
//
// Provably-fair invariant unaffected: this is a PURE RENDER transform.
// The server-side sim runs at untranslated y=220→-25 and produces the
// timeline; the client adds COURSE_Y_OFFSET to the y component of every
// marble sample before draw, and to every geometry y at construction
// (translateCourse). Golden replay tests compare server-side outcomes,
// never client render positions, so byte-for-byte parity is preserved.
const COURSE_Y_OFFSET = -229;

// translateVec3 shifts a 3-vector along Y by dy. Returns undefined if the
// input is undefined, so optional ColliderDesc fields pass through cleanly.
function translateVec3(p: Vec3 | undefined, dy: number): Vec3 | undefined {
  if (!p) return undefined;
  return [p[0], p[1] + dy, p[2]];
}

// translateCollider shifts only the POSITION fields (center, a, b). Direction
// vectors (axes, n=plane-normal), extent vectors (half), and scalars (r, d)
// are coordinate-frame-invariant under a Y-translation and pass through
// untouched. Planes aren't currently drawn (addCollider returns null for
// "plane") and physics is server-side, so the d (plane offset n·x=d) isn't
// adjusted here — if a future course relies on rendered planes, d' = d + n_y·dy
// will need to be added.
function translateCollider(c: ColliderDesc, dy: number): ColliderDesc {
  return {
    ...c,
    center: translateVec3(c.center, dy),
    a: translateVec3(c.a, dy),
    b: translateVec3(c.b, dy),
  };
}

// translateCourse returns a SHALLOW COPY of the course with every position
// shifted by dy along Y. The arrays are new (no shared references with the
// fetched/cached CourseDesc) so this is safe to call multiple times on the
// same fetch result without compounding the shift. centerline, spawns, and
// every collider in `colliders` + `nodes[].collider` are translated; gravity,
// gates (arc-length indices), and radius are coord-frame-invariant.
function translateCourse(c: CourseDesc, dy: number): CourseDesc {
  return {
    ...c,
    centerline: c.centerline.map((p) => [p[0], p[1] + dy, p[2]] as Vec3),
    spawns: c.spawns.map((p) => [p[0], p[1] + dy, p[2]] as Vec3),
    colliders: c.colliders.map((cc) => translateCollider(cc, dy)),
    nodes: c.nodes?.map((n: NodeDesc): NodeDesc => ({
      ...n,
      collider: translateCollider(n.collider, dy),
    })),
  };
}

// SP9 #126 (Vlad msg 1349, 2026-05-25 «барабан для перемешивания шаров должен
// крутиться (в одну сторону) а не болтаться как сейчас, шары должны
// перемешиваться за счет ротации»): revert the SP9 #113 + #119 oscillating-
// wall scheme back to a steady one-direction spin. The reversal "tumble
// dryer" approach was making the drum look like it was wobbling rather than
// rotating; Vlad wants it to clearly TURN, with mixing coming from the
// paddles + gravity churning the pile as it climbs and falls in a single
// rotating frame — like a real lottery drum.
//
// We keep DRUM_SPIN at its centripetal-safe cap (1.5 rad/s, below the
// √(g/R)=1.687 lock threshold so balls still drop off the rim instead of
// gluing on as a centrifuge). At that speed the eye reads continuous
// rotation, the paddles slice the pile every quarter turn, and the balls
// tumble through each other as the pile rebuilds at the bottom. The old
// SPIN_HOLD / SPIN_REVERSE constants are removed; drumSpinAt is now a pure
// constant the parameter list keeps only for ABI compatibility with the
// render loop, which still calls it once per frame.
function drumSpinAt(_tSec: number): number {
  return DRUM_SPIN;
}

// SP9 #80.6 Phase A regression fix: /api/course?round_id=… returns 404
// UNKNOWN_COURSE while a round sits in pre-race (the geometry is the
// seed-derived procedural layout and is published only at RACING — see
// internal/api/server.go handleCourse). Now that we mount Race3D during
// PRE_RACE_STATES so the canvas can stay alive across BC→RACING, the
// initial fetch lands in that 404 window for every fresh round. Letting
// the raw RequestError reach Race3D's .catch() trips setRender3DFailed
// for the whole session, latching the 2D fallback after the very first
// pre-race mount. Treat UNKNOWN_COURSE specifically as "not yet" and
// retry on a capped backoff until either geometry publishes or the
// effect disposes; every other failure (real network error, malformed
// payload, WebGL ctor blow-up) still propagates to onError as before.
async function fetchRoundCourseWhenReady(
  roundId: string,
  isDisposed: () => boolean,
): Promise<CourseDesc> {
  // Backoff caps at ~4s — fast enough that the chase camera comes up
  // within one tick of RACING start, slow enough that a long pre-race
  // window doesn't pound the orchestrator's CourseForRound lookup.
  const BACKOFF_MS = [250, 500, 1000, 2000, 4000];
  for (let attempt = 0; ; attempt++) {
    if (isDisposed()) throw new Error("Race3D unmounted before course resolved");
    try {
      return await fetchRoundCourse(roundId);
    } catch (e) {
      const notReady =
        e instanceof RequestError && e.status === 404 && e.code === "UNKNOWN_COURSE";
      if (!notReady) throw e;
      const wait = BACKOFF_MS[Math.min(attempt, BACKOFF_MS.length - 1)];
      await new Promise((r) => setTimeout(r, wait));
    }
  }
}

interface Race3DProps {
  roundId: string;
  descriptor: RaceDescriptor;
  timeline: Frame[];
  winner: number; // 1-based marble id, 0 if undecided
  // finishOrder is the authoritative gate-crossing order (Outcome.Finish, 1-based
  // ids, winner first). Drives ONLY the cosmetic finale chute: each finished marble
  // peels into the slot matching its place here, so the single-file lineup reads as
  // the final order and agrees with the Standings panel (which uses the same input).
  finishOrder?: number[];
  // getVirtualTime returns the current playback time (virtual seconds) each
  // animation frame, so RoundView stays the single owner of race timing.
  getVirtualTime: () => number;
  // SP9 #80.6 Phase A: the live round state, threaded into the long-lived
  // render loop via a ref so the same canvas can show pre-race scenery
  // (drum + lineup placeholders here, real drum cluster in Phase B) and
  // then race playback without remounting. Optional + defaults to RACING
  // for backwards-compat with any test/caller that omits it; in production
  // RoundView always passes the current Snapshot.state.
  state?: string;
  // Authoritative ms until RACING begins (Snapshot.race_starts_in_ms), updated
  // each snapshot. Drives the pre-race magical countdown so zero lands exactly
  // on the start regardless of the per-round scene-rebuild lag (Vlad msg 2265).
  // Undefined/0 outside the pre-race phases.
  raceStartsInMs?: number;
  // Authoritative ms until this finished round's podium display ends and the
  // next round replaces the scene (Snapshot.round_ends_in_ms). Drives the
  // finale dissipation burst (marbles + leader crown dissolve in the final
  // ~2.5 s, Vlad msg 2342). Undefined/0 outside SETTLED/ARCHIVED.
  roundEndsInMs?: number;
  // onError fires when the 3D path fails asynchronously (course fetch, WebGL
  // context creation), letting the parent fall back to the 2D lane view. Async
  // failures escape React error boundaries, so this callback is how they reach
  // the parent.
  onError?: () => void;
}

function v(p: [number, number, number]): THREE.Vector3 {
  return new THREE.Vector3(p[0], p[1], p[2]);
}

// addCollider appends one renderable mesh for a collider to the group and
// returns it (null for planes / unknown kinds, which are not drawn). The caller
// uses the returned mesh to add a neon edge outline to the track boxes.
function addCollider(group: THREE.Group, c: ColliderDesc, mat: THREE.Material): THREE.Mesh | null {
  switch (c.kind) {
    case "box": {
      if (!c.half || !c.center || !c.axes) return null;
      const geo = new THREE.BoxGeometry(c.half[0] * 2, c.half[1] * 2, c.half[2] * 2);
      const mesh = new THREE.Mesh(geo, mat);
      const m = new THREE.Matrix4().makeBasis(v(c.axes[0]), v(c.axes[1]), v(c.axes[2]));
      m.setPosition(v(c.center));
      mesh.matrixAutoUpdate = false;
      mesh.matrix.copy(m);
      group.add(mesh);
      return mesh;
    }
    case "sphere": {
      if (!c.center || c.r === undefined) return null;
      const mesh = new THREE.Mesh(new THREE.SphereGeometry(c.r, 24, 16), mat);
      mesh.position.copy(v(c.center));
      group.add(mesh);
      return mesh;
    }
    case "capsule": {
      if (!c.a || !c.b || c.r === undefined) return null;
      const a = v(c.a);
      const b = v(c.b);
      const len = a.distanceTo(b);
      const mesh = new THREE.Mesh(new THREE.CapsuleGeometry(c.r, len, 8, 16), mat);
      // CapsuleGeometry runs along +Y; rotate Y onto the A->B direction and sit
      // the mesh at the segment midpoint.
      const dir = b.clone().sub(a).normalize();
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
      mesh.position.copy(a.clone().add(b).multiplyScalar(0.5));
      group.add(mesh);
      return mesh;
    }
    case "tube": {
      // The containment bore: an open-ended glass cylinder of inner radius r the
      // marbles run inside. Draw both faces so the wall reads from inside and out,
      // and slightly oversize the radius so the glass sits just outside the
      // physics bore rather than z-fighting the marbles that graze it.
      if (!c.a || !c.b || c.r === undefined) return null;
      const a = v(c.a);
      const b = v(c.b);
      const len = a.distanceTo(b);
      const mesh = new THREE.Mesh(
        new THREE.CylinderGeometry(c.r + 0.05, c.r + 0.05, len, 28, 1, true),
        mat,
      );
      // CylinderGeometry runs along +Y; align it to the A->B bore axis.
      const dir = b.clone().sub(a).normalize();
      mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
      mesh.position.copy(a.clone().add(b).multiplyScalar(0.5));
      group.add(mesh);
      return mesh;
    }
    default:
      return null; // plane / unknown: not drawn
  }
}

// SP9 #122 (Vlad msg 1348, 2026-05-25 «поменяй фигурки (препятствия) на
// шахматные фигуры (черны и белые)»): the SP9 #117 stone statues are
// replaced with explicit chess pieces in classic white/black tournament
// finish. Six kinds (king, queen, rook, bishop, knight, pawn) cycle along
// the descent, and every piece's plinth + body share a flat smooth material
// (one white, one black) so the silhouette reads as poured/painted chess
// rather than carved sandstone.
//
// Geometry is still primitive-built (Cylinders + Spheres + Cones + a Box
// plinth) — no extruded shapes, no lathe. The shapes deliberately read like
// the simplified WPC/plastic tournament set: stout, blocky, immediately
// identifiable from across the track. Each piece is a Group anchored at
// y=0 (plinth bottom). buildCourseGroup positions it where the original
// sphere collider sat, lifting by `r` so plinth rests on the obstacle's
// lowest point.
export type ChessKind = "king" | "queen" | "rook" | "bishop" | "knight" | "pawn";

function buildChessPiece(kind: ChessKind, mat: THREE.Material, r: number): THREE.Group {
  const g = new THREE.Group();

  // Squat round plinth — same on every piece so swapping kinds keeps the
  // pieces sitting at the same height. CylinderGeometry at 18 sides reads
  // smooth from BO camera distance without the segment count showing.
  const plinthH = r * 0.45;
  const plinth = new THREE.Mesh(
    new THREE.CylinderGeometry(r * 1.05, r * 1.15, plinthH, 18),
    mat,
  );
  plinth.position.y = plinthH * 0.5;
  g.add(plinth);

  // Common stem ring just above the plinth (the "collar" classic Staunton
  // pieces share). Pulls the silhouette away from a single tapered cylinder.
  const collarH = r * 0.18;
  const collar = new THREE.Mesh(
    new THREE.CylinderGeometry(r * 0.6, r * 0.75, collarH, 18),
    mat,
  );
  collar.position.y = plinthH + collarH * 0.5;
  g.add(collar);

  const stemBase = plinthH + collarH; // y where each piece's body starts

  // Helper to add a tapered cylinder body and return its top y.
  const addStem = (
    bottomY: number,
    height: number,
    rTop: number,
    rBot: number,
    seg = 18,
  ): number => {
    const m = new THREE.Mesh(new THREE.CylinderGeometry(rTop, rBot, height, seg), mat);
    m.position.y = bottomY + height * 0.5;
    g.add(m);
    return bottomY + height;
  };
  const addSphere = (y: number, rr: number, seg = 16): void => {
    const m = new THREE.Mesh(new THREE.SphereGeometry(rr, seg, seg), mat);
    m.position.y = y;
    g.add(m);
  };

  if (kind === "pawn") {
    // Squat: stem + ball head.
    const topY = addStem(stemBase, r * 1.05, r * 0.32, r * 0.55);
    addSphere(topY + r * 0.32, r * 0.45);
  } else if (kind === "rook") {
    // Cylindrical tower + 4 crenellations.
    const topY = addStem(stemBase, r * 1.75, r * 0.7, r * 0.8);
    // Crown ring.
    const ring = new THREE.Mesh(
      new THREE.CylinderGeometry(r * 0.78, r * 0.7, r * 0.18, 18),
      mat,
    );
    ring.position.y = topY + 0.09 * r;
    g.add(ring);
    const battGeo = new THREE.BoxGeometry(r * 0.32, r * 0.32, r * 0.32);
    for (let i = 0; i < 4; i++) {
      const ang = (i / 4) * Math.PI * 2;
      const b = new THREE.Mesh(battGeo, mat);
      b.position.set(Math.cos(ang) * r * 0.55, topY + r * 0.32, Math.sin(ang) * r * 0.55);
      g.add(b);
    }
  } else if (kind === "bishop") {
    // Tapered stem, ball head, slanted slot (mitre split).
    const topY = addStem(stemBase, r * 2.0, r * 0.4, r * 0.65);
    addSphere(topY + r * 0.34, r * 0.42);
    // Tiny cone tip (the mitre point).
    const tip = new THREE.Mesh(new THREE.ConeGeometry(r * 0.16, r * 0.45, 12), mat);
    tip.position.y = topY + r * 0.92;
    g.add(tip);
    // Slot bar — a small Box cutting across the mitre. We don't BSP-subtract
    // (too expensive for one obstacle), we just stick a dark-coloured block
    // across the front to read as the slot. Use the same material so it
    // disappears in colour and just reads as a tiny silhouette nub.
    const slot = new THREE.Mesh(new THREE.BoxGeometry(r * 0.65, r * 0.07, r * 0.18), mat);
    slot.position.set(0, topY + r * 0.55, 0);
    slot.rotation.z = 0.5;
    g.add(slot);
  } else if (kind === "knight") {
    // Stout horse profile — boxy chest, tilted head wedge, snout, ears.
    const chestH = r * 1.35;
    const chest = new THREE.Mesh(new THREE.BoxGeometry(r * 0.9, chestH, r * 0.7), mat);
    chest.position.y = stemBase + chestH * 0.5;
    g.add(chest);
    // Forward-tilted head: a longer box pivoting forward at the chest top.
    const head = new THREE.Mesh(new THREE.BoxGeometry(r * 0.55, r * 1.05, r * 0.9), mat);
    head.position.set(0, stemBase + chestH + r * 0.35, r * 0.18);
    head.rotation.x = -0.4;
    g.add(head);
    // Snout — small forward block.
    const snout = new THREE.Mesh(new THREE.BoxGeometry(r * 0.5, r * 0.35, r * 0.55), mat);
    snout.position.set(0, stemBase + chestH + r * 0.55, r * 0.65);
    snout.rotation.x = -0.25;
    g.add(snout);
    // Two ears.
    const earGeo = new THREE.ConeGeometry(r * 0.12, r * 0.32, 8);
    for (const dx of [-r * 0.18, r * 0.18]) {
      const ear = new THREE.Mesh(earGeo, mat);
      ear.position.set(dx, stemBase + chestH + r * 1.0, -r * 0.15);
      ear.rotation.x = -0.2;
      g.add(ear);
    }
  } else if (kind === "queen") {
    // Slender stem + bulbous neck + small crown ring with little spheres.
    const topY = addStem(stemBase, r * 2.2, r * 0.45, r * 0.7);
    addSphere(topY + r * 0.28, r * 0.4);
    // Crown ring with 8 tiny spheres.
    const crownH = r * 0.16;
    const crown = new THREE.Mesh(
      new THREE.CylinderGeometry(r * 0.45, r * 0.42, crownH, 18),
      mat,
    );
    crown.position.y = topY + r * 0.75;
    g.add(crown);
    const tinyGeo = new THREE.SphereGeometry(r * 0.1, 8, 6);
    for (let i = 0; i < 8; i++) {
      const ang = (i / 8) * Math.PI * 2;
      const s = new THREE.Mesh(tinyGeo, mat);
      s.position.set(Math.cos(ang) * r * 0.42, topY + r * 0.92, Math.sin(ang) * r * 0.42);
      g.add(s);
    }
    // Tip ball.
    addSphere(topY + r * 1.05, r * 0.13);
  } else {
    // king: tallest stem, bulb neck, cross on top.
    const topY = addStem(stemBase, r * 2.3, r * 0.45, r * 0.72);
    addSphere(topY + r * 0.28, r * 0.4);
    // Crown ring.
    const crown = new THREE.Mesh(
      new THREE.CylinderGeometry(r * 0.42, r * 0.4, r * 0.15, 18),
      mat,
    );
    crown.position.y = topY + r * 0.72;
    g.add(crown);
    // Cross on top — vertical bar + horizontal bar.
    const vBar = new THREE.Mesh(new THREE.BoxGeometry(r * 0.12, r * 0.55, r * 0.12), mat);
    vBar.position.y = topY + r * 1.1;
    g.add(vBar);
    const hBar = new THREE.Mesh(new THREE.BoxGeometry(r * 0.36, r * 0.12, r * 0.12), mat);
    hBar.position.y = topY + r * 1.05;
    g.add(hBar);
  }
  return g;
}

// buildIvyFence builds the LEFT-flavour replacement for the SP9 #118 capsule
// rail: a low fence overgrown with ivy where the top edge is jagged like a
// half-ruined wall. Vlad msg 1348 «низкий заборчик увитый плющом (в виде
// полуразрушеной сверху стены)». Oriented along the capsule's A→B segment
// (the caller sets group.position to the midpoint and group.quaternion to
// rotate Y onto A→B), the fence is a sequence of stout vertical posts
// linked by horizontal cap-rails, with shorter random-height boards along
// the top so the silhouette reads as crumbled. The supplied `mat` is the
// ruined-wall-with-ivy material so the planks already carry the foliage.
function buildIvyFence(length: number, r: number, mat: THREE.Material): THREE.Group {
  const g = new THREE.Group();
  // CapsuleGeometry sat with its long axis on local Y, so we lay the fence
  // along local Y too (the caller's quaternion will rotate it to A→B).
  const wallH = r * 2.6; // tall enough to read past the marbles
  const wallT = r * 0.65; // shallow thickness — it's a fence, not a battlement

  // Main wall body — a single elongated box with the ivy texture.
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(wallT, length, wallT * 1.3),
    mat,
  );
  body.position.y = 0;
  g.add(body);

  // Crumbled top edge — short random-height boards along the length,
  // sitting on top of the wall. Mulberry-style seeded jitter would be
  // overkill for ~12 cubes; THREE's Math.random is fine since each
  // capsule rebuilds once at course-load.
  const boardCount = Math.max(8, Math.floor(length / (r * 1.6)));
  for (let i = 0; i < boardCount; i++) {
    const yLocal = -length / 2 + (i + 0.5) * (length / boardCount);
    const hExtra = (0.3 + Math.random() * 0.6) * r * 1.1; // 0.33..0.99·r tall
    if (Math.random() < 0.18) continue; // skip ~18% so the top reads broken
    const board = new THREE.Mesh(
      new THREE.BoxGeometry(wallT * 0.95, hExtra, wallT * 1.25),
      mat,
    );
    board.position.set(0, yLocal, 0);
    // Drift each board up by half its height so it sits on the wall body
    // rather than overlapping it.
    board.position.x = wallH * 0.5 - wallT * 0.3 + (Math.random() - 0.5) * 0.08 * r;
    g.add(board);
  }
  // Height bias: lift the whole fence so the capsule centre matches the
  // mid-height of the wall body (caller positions group at the capsule
  // centre, which is where the original capsule's centre was).
  return g;
}

// buildHedgeWall builds the «подстриженный кустарник» variant of the side
// decoration mix added for Vlad msg 1600. Same outer envelope as buildIvyFence
// (so it slots into the capsule dispatch without sizing surprises), but the
// top is a regular row of trimmed bumps instead of crumbled boards — the look
// of a manicured boxwood hedge along a castle walkway. The hedge texture is
// already on the supplied material; we tile it along the wall length so each
// hedge reads as a continuous trim, not a single stretched leaf print.
function buildHedgeWall(length: number, r: number, mat: THREE.Material): THREE.Group {
  const g = new THREE.Group();
  const wallH = r * 2.6;
  const wallT = r * 0.65;
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(wallT, length, wallT * 1.3),
    mat,
  );
  g.add(body);
  // Trimmed top — regular row of half-sphere bumps so the canopy reads as
  // tightly clipped boxwood. Bumps stagger slightly in radius (±10%) to kill
  // the perfect-cookie-cutter look.
  const bumpCount = Math.max(6, Math.floor(length / (r * 1.5)));
  const bumpR = wallT * 0.7;
  for (let i = 0; i < bumpCount; i++) {
    const yLocal = -length / 2 + (i + 0.5) * (length / bumpCount);
    const sizeJitter = 0.9 + ((i * 7919) % 100) / 500; // 0.9..1.1, deterministic
    const bump = new THREE.Mesh(
      new THREE.SphereGeometry(bumpR * sizeJitter, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2),
      mat,
    );
    bump.position.set(wallH * 0.5 - wallT * 0.3, yLocal, 0);
    g.add(bump);
  }
  return g;
}

// ── Approved decorative walls (msg 1683, msg 1698, integration msg 1711) ──
//
// Two side-wall variants, alternated bay-by-bay along the track per msg 1711:
//   - Fence: brick pillars + stone panel + wrought-iron filigree + colored
//     glass orb in iron cradle (full design at docs/design/fence.md).
//   - Hedge: dense leaf-sprite foliage in dark wrought-iron frame with iron
//     spike crown (full design at docs/design/hedge_wall.md).
//
// All bays are oriented so their local axes are (X=along the track length,
// Y=world up, Z=outward away from track). The caller positions and rotates
// the returned Group to align with each track segment.

// Sand texture — coarse soft patches (dune-scale lightness variation) plus
// fine per-pixel grain. Vlad msg 1842: a single-tone fill reads as paint, not
// sand. We need NON-UNIFORM but featureless (no pebbles, no shapes) — i.e.,
// real sand has subtle ripples, patches of slightly lighter and darker areas,
// fine grain, but nothing you can pick out as a discrete object.
let __sandTexCache: THREE.CanvasTexture | null = null;
function makeSandTexture(): THREE.CanvasTexture {
  if (__sandTexCache) return __sandTexCache;
  const size = 512;
  const c = document.createElement("canvas");
  c.width = size;
  c.height = size;
  const ctx = c.getContext("2d")!;

  // Base warm-beige sand color.
  ctx.fillStyle = "#bd9968";
  ctx.fillRect(0, 0, size, size);

  // Coarse soft patches — radial gradients of varying lightness blended with
  // the base. These create the dune-scale variation you see in real dry sand,
  // without forming distinct features (low alpha, smooth edges, randomized).
  ctx.globalCompositeOperation = "source-over";
  for (let i = 0; i < 220; i++) {
    const cx = Math.random() * size;
    const cy = Math.random() * size;
    const r = 24 + Math.random() * 70;
    const lighter = Math.random() < 0.5;
    const a = 0.06 + Math.random() * 0.10;
    const grad = ctx.createRadialGradient(cx, cy, 0, cx, cy, r);
    if (lighter) {
      grad.addColorStop(0, `rgba(245, 225, 180, ${a})`);
    } else {
      grad.addColorStop(0, `rgba(90, 65, 35, ${a * 0.9})`);
    }
    grad.addColorStop(1, "rgba(0,0,0,0)");
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Fine grain on top — per-pixel additive noise, slightly biased toward
  // warm browns so the grain reads as sand particles rather than digital snow.
  const img = ctx.getImageData(0, 0, size, size);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const n = (Math.random() - 0.5) * 36;
    d[i] = Math.max(0, Math.min(255, d[i] + n));
    d[i + 1] = Math.max(0, Math.min(255, d[i + 1] + n * 0.9));
    d[i + 2] = Math.max(0, Math.min(255, d[i + 2] + n * 0.7));
  }
  ctx.putImageData(img, 0, 0);

  const t = new THREE.CanvasTexture(c);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  __sandTexCache = t;
  return t;
}

let __approvedTexCache: {
  brick: THREE.CanvasTexture;
  stoneFlag: THREE.CanvasTexture;
  leafSprite: THREE.CanvasTexture;
  leafBacking: THREE.CanvasTexture;
} | null = null;

function approvedWallTextures() {
  if (__approvedTexCache) return __approvedTexCache;
  // Brick (clay-fired, mortar gaps, dirt streaks). Mirrors /tmp/fence_preview.html.
  const brick = (() => {
    const c = document.createElement("canvas");
    c.width = 256;
    c.height = 512;
    const g = c.getContext("2d")!;
    g.fillStyle = "#221814";
    g.fillRect(0, 0, c.width, c.height);
    const brickW = 70;
    const brickH = 26;
    const gap = 3;
    let row = 0;
    for (let y = -brickH; y < c.height + brickH; y += brickH + gap, row++) {
      const offset = row % 2 === 0 ? 0 : brickW / 2;
      for (let x = -brickW + offset; x < c.width + brickW; x += brickW + gap) {
        const r = 105 + Math.floor(Math.random() * 50);
        const gn = 35 + Math.floor(Math.random() * 25);
        const b = 25 + Math.floor(Math.random() * 20);
        g.fillStyle = `rgb(${r},${gn},${b})`;
        g.fillRect(x, y, brickW, brickH);
        g.strokeStyle = `rgba(${r - 30},${gn - 15},${b - 12},0.6)`;
        g.lineWidth = 1;
        g.strokeRect(x + 0.5, y + 0.5, brickW - 1, brickH - 1);
      }
    }
    const t = new THREE.CanvasTexture(c);
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    t.anisotropy = 4;
    return t;
  })();
  // Flagstone panels — irregular polygons in beige/tan palette.
  const stoneFlag = (() => {
    const c = document.createElement("canvas");
    c.width = 512;
    c.height = 384;
    const g = c.getContext("2d")!;
    g.fillStyle = "#2c241e";
    g.fillRect(0, 0, c.width, c.height);
    const palette = [
      [205, 175, 130],
      [185, 150, 105],
      [160, 125, 88],
      [220, 195, 155],
      [140, 115, 85],
      [175, 165, 145],
      [195, 165, 120],
      [150, 130, 100],
    ];
    for (let i = 0; i < 80; i++) {
      const cx = Math.random() * c.width;
      const cy = Math.random() * c.height;
      const sides = 4 + Math.floor(Math.random() * 4);
      const radius = 20 + Math.random() * 45;
      const pts: Array<[number, number]> = [];
      for (let s = 0; s < sides; s++) {
        const a = (s / sides) * Math.PI * 2 + Math.random() * 0.4;
        const r = radius * (0.7 + Math.random() * 0.6);
        pts.push([cx + Math.cos(a) * r, cy + Math.sin(a) * r * 0.85]);
      }
      const [pr, pg, pb] = palette[Math.floor(Math.random() * palette.length)]!;
      g.fillStyle = `rgb(${pr},${pg},${pb})`;
      g.beginPath();
      g.moveTo(pts[0]![0], pts[0]![1]);
      for (let p = 1; p < pts.length; p++) g.lineTo(pts[p]![0], pts[p]![1]);
      g.closePath();
      g.fill();
      g.strokeStyle = `rgba(${pr - 50},${pg - 40},${pb - 30},0.9)`;
      g.lineWidth = 2;
      g.stroke();
    }
    const t = new THREE.CanvasTexture(c);
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    return t;
  })();
  // Single leaf sprite (lance-ovate with center vein) — used as alpha-mapped
  // billboard for hedge foliage.
  const leafSprite = (() => {
    const c = document.createElement("canvas");
    c.width = 96;
    c.height = 144;
    const g = c.getContext("2d")!;
    const drawShape = () => {
      g.beginPath();
      g.moveTo(48, 4);
      g.bezierCurveTo(82, 22, 82, 114, 48, 140);
      g.bezierCurveTo(14, 114, 14, 22, 48, 4);
    };
    g.fillStyle = "#3a7035";
    drawShape();
    g.fill();
    const grad = g.createRadialGradient(34, 38, 4, 48, 76, 68);
    grad.addColorStop(0, "rgba(150,220,110,0.75)");
    grad.addColorStop(0.55, "rgba(120,200,90,0.25)");
    grad.addColorStop(1, "rgba(120,200,90,0)");
    g.fillStyle = grad;
    drawShape();
    g.fill();
    const sg = g.createRadialGradient(60, 112, 4, 60, 112, 60);
    sg.addColorStop(0, "rgba(15,40,18,0.55)");
    sg.addColorStop(1, "rgba(15,40,18,0)");
    g.fillStyle = sg;
    drawShape();
    g.fill();
    g.strokeStyle = "rgba(20,45,20,0.7)";
    g.lineWidth = 2;
    g.beginPath();
    g.moveTo(48, 8);
    g.lineTo(48, 136);
    g.stroke();
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    return t;
  })();
  // Dark forest-green leafy backing (re-uses the existing tileable hedge texture
  // but rendered darker so gaps between sprites read as deep shade).
  const leafBacking = (() => {
    const c = document.createElement("canvas");
    c.width = 256;
    c.height = 256;
    const g = c.getContext("2d")!;
    g.fillStyle = "#16331a";
    g.fillRect(0, 0, c.width, c.height);
    for (let i = 0; i < 800; i++) {
      const x = Math.random() * c.width;
      const y = Math.random() * c.height;
      const r = 4 + Math.random() * 10;
      g.fillStyle = `rgba(${30 + Math.random() * 35},${70 + Math.random() * 40},${30 + Math.random() * 25},${0.5 + Math.random() * 0.4})`;
      g.beginPath();
      g.ellipse(x, y, r, r * 0.6, Math.random() * Math.PI, 0, Math.PI * 2);
      g.fill();
    }
    const t = new THREE.CanvasTexture(c);
    t.wrapS = THREE.RepeatWrapping;
    t.wrapT = THREE.RepeatWrapping;
    return t;
  })();
  __approvedTexCache = { brick, stoneFlag, leafSprite, leafBacking };
  return __approvedTexCache;
}

// Shared dark wrought-iron material for fence filigree, orb cradles, and
// hedge-wall frames. Single instance keeps the metal reading consistent
// across variants.
const __approvedIronMat = new THREE.MeshStandardMaterial({
  color: 0x141014,
  metalness: 0.6,
  roughness: 0.5,
});

// buildApprovedFenceBay returns one bay of the approved brick-pillar / stone-
// panel / iron-filigree fence with a coloured glass orb on each pillar held by
// a wrought-iron cradle. `length` is the bay's along-track length; the bay
// scales pillar/panel proportions to fit. Pillars stand at both ends + middle
// (for length ≥ ~6m the middle pillar is included).
function buildApprovedFenceBay(length: number, orbColorHex: number): THREE.Group {
  const tex = approvedWallTextures();
  const g = new THREE.Group();
  const pillarW = 0.6;
  const pillarH = 2.4;
  const pillarD = 0.4;
  const baseH = 0.22;
  const panelH = 1.7;
  const includeMid = length >= 6.0;
  const nPillars = includeMid ? 3 : 2;
  const xs: number[] = [];
  for (let i = 0; i < nPillars; i++) xs.push(-length / 2 + (length / (nPillars - 1)) * i);
  const panelW = (length - nPillars * pillarW) / (nPillars - 1);

  // Concrete plinth running the full length
  const plinth = new THREE.Mesh(
    new THREE.BoxGeometry(length, baseH, pillarD + 0.18),
    new THREE.MeshStandardMaterial({ color: 0x9a9a92, roughness: 0.95 }),
  );
  plinth.position.set(0, baseH / 2, 0);
  g.add(plinth);

  // Pillars + capstones + orbs+cradles
  const pillarMat = new THREE.MeshStandardMaterial({
    map: tex.brick,
    roughness: 0.85,
    metalness: 0.02,
  });
  const capMat = new THREE.MeshStandardMaterial({ color: 0x8a6850, roughness: 0.7 });
  const orbMat = new THREE.MeshPhysicalMaterial({
    color: orbColorHex,
    emissive: new THREE.Color(orbColorHex),
    emissiveIntensity: 0.18,
    metalness: 0,
    roughness: 0.05,
    transmission: 0.9,
    thickness: 0.35,
    ior: 1.5,
    attenuationDistance: 1.2,
    attenuationColor: new THREE.Color(orbColorHex),
    clearcoat: 1,
    clearcoatRoughness: 0.05,
  });
  for (const px of xs) {
    const pl = new THREE.Mesh(new THREE.BoxGeometry(pillarW, pillarH, pillarD), pillarMat);
    pl.position.set(px, baseH + pillarH / 2, 0);
    g.add(pl);
    const cap = new THREE.Mesh(
      new THREE.BoxGeometry(pillarW + 0.12, 0.1, pillarD + 0.12),
      capMat,
    );
    cap.position.set(px, baseH + pillarH + 0.05, 0);
    g.add(cap);
    // Orb + cradle on top
    const orbR = 0.2;
    const orbY = baseH + pillarH + 0.28;
    const orb = new THREE.Mesh(new THREE.SphereGeometry(orbR, 28, 18), orbMat);
    orb.position.set(px, orbY, 0);
    g.add(orb);
    // Base ring
    const baseRing = new THREE.Mesh(
      new THREE.TorusGeometry(orbR * 0.82, 0.022, 6, 18),
      __approvedIronMat,
    );
    baseRing.position.set(px, orbY - orbR * 0.45, 0);
    baseRing.rotation.x = Math.PI / 2;
    g.add(baseRing);
    // 4 half-arcs
    for (let a = 0; a < 4; a++) {
      const arm = new THREE.Mesh(
        new THREE.TorusGeometry(orbR * 1.02, 0.018, 5, 14, Math.PI),
        __approvedIronMat,
      );
      arm.position.set(px, orbY, 0);
      arm.rotation.z = -Math.PI / 2;
      arm.rotation.y = (a / 4) * Math.PI * 2 + Math.PI / 4;
      g.add(arm);
    }
    // Top finial ring + tiny spike
    const topRing = new THREE.Mesh(
      new THREE.TorusGeometry(orbR * 0.16, 0.02, 5, 14),
      __approvedIronMat,
    );
    topRing.position.set(px, orbY + orbR + 0.02, 0);
    topRing.rotation.x = Math.PI / 2;
    g.add(topRing);
    const spike = new THREE.Mesh(
      new THREE.ConeGeometry(0.02, 0.08, 6),
      __approvedIronMat,
    );
    spike.position.set(px, orbY + orbR + 0.08, 0);
    g.add(spike);
  }

  // Stone panels + iron filigree between pillars
  const stoneMat = new THREE.MeshStandardMaterial({ map: tex.stoneFlag, roughness: 0.92 });
  for (let i = 0; i < xs.length - 1; i++) {
    const midX = (xs[i]! + xs[i + 1]!) / 2;
    const panel = new THREE.Mesh(new THREE.BoxGeometry(panelW, panelH, pillarD * 0.6), stoneMat);
    panel.position.set(midX, baseH + panelH / 2, 0);
    g.add(panel);
    // Iron filigree band above the panel
    const filH = 0.42;
    const railGeo = new THREE.BoxGeometry(panelW, 0.04, 0.05);
    const railTop = new THREE.Mesh(railGeo, __approvedIronMat);
    railTop.position.set(midX, baseH + panelH + filH, 0);
    g.add(railTop);
    const railBot = new THREE.Mesh(railGeo, __approvedIronMat);
    railBot.position.set(midX, baseH + panelH + 0.02, 0);
    g.add(railBot);
    const baluCount = Math.max(3, Math.round(panelW / 0.28));
    const baluGeo = new THREE.BoxGeometry(0.025, filH, 0.03);
    for (let j = 0; j < baluCount; j++) {
      const lx = midX - panelW / 2 + (j + 0.5) * (panelW / baluCount);
      const rod = new THREE.Mesh(baluGeo, __approvedIronMat);
      rod.position.set(lx, baseH + panelH + filH / 2, 0);
      g.add(rod);
    }
  }
  return g;
}

// buildApprovedHedgeBay returns one bay of the approved boxwood-foliage wall:
// dense leaf-sprite cloud in a dark wrought-iron frame with a spike crown.
// `length` is the bay's along-track length. Foliage density scales with
// length and a `densityFactor` < 1 trims sprite count for distant or many-
// bay scenes where GPU budget matters.
function buildApprovedHedgeBay(length: number, densityFactor = 1): THREE.Group {
  const tex = approvedWallTextures();
  const g = new THREE.Group();
  const panelH = 2.2;
  const baseH = 0.18;
  const postW = 0.14;
  const postH = panelH + 0.32;

  // Iron frame posts at both ends
  for (const sx of [-length / 2 - postW / 2, length / 2 + postW / 2]) {
    const post = new THREE.Mesh(
      new THREE.BoxGeometry(postW, postH, postW),
      __approvedIronMat,
    );
    post.position.set(sx, baseH + postH / 2, 0);
    g.add(post);
    const cap = new THREE.Mesh(
      new THREE.BoxGeometry(postW + 0.05, 0.06, postW + 0.05),
      __approvedIronMat,
    );
    cap.position.set(sx, baseH + postH + 0.03, 0);
    g.add(cap);
    const finial = new THREE.Mesh(
      new THREE.ConeGeometry(postW * 0.55, 0.14, 4),
      __approvedIronMat,
    );
    finial.position.set(sx, baseH + postH + 0.13, 0);
    finial.rotation.y = Math.PI / 4;
    g.add(finial);
  }

  // Backing panel with dark leaf canvas
  const backingMat = new THREE.MeshStandardMaterial({ map: tex.leafBacking, roughness: 0.95 });
  const backing = new THREE.Mesh(
    new THREE.BoxGeometry(length, panelH, 0.06),
    backingMat,
  );
  backing.position.set(0, baseH + panelH / 2 + 0.06, -0.04);
  g.add(backing);

  // Leaf sprite InstancedMesh
  const leafGeo = new THREE.PlaneGeometry(0.13, 0.19);
  const leafMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: tex.leafSprite,
    alphaTest: 0.45,
    transparent: true,
    side: THREE.DoubleSide,
    roughness: 0.85,
  });
  const targetDensity = 90; // sprites per m² of panel face
  const count = Math.max(60, Math.floor(length * panelH * targetDensity * densityFactor));
  const inst = new THREE.InstancedMesh(leafGeo, leafMat, count);
  const dummy = new THREE.Object3D();
  const greens = [0x2e5e2a, 0x3b7235, 0x4a8a44, 0x52a050, 0x5fb35d, 0x2a5826, 0x6fc36c];
  for (let i = 0; i < count; i++) {
    const x = (Math.random() - 0.5) * (length - 0.05);
    const y = baseH + 0.08 + Math.random() * panelH;
    const z = (Math.random() * 0.5 - 0.05) * 0.35;
    dummy.position.set(x, y, z);
    const s = 0.8 + Math.random() * 0.55;
    dummy.scale.set(s, s, s);
    dummy.rotation.set(
      Math.random() * Math.PI,
      Math.random() * Math.PI,
      Math.random() * Math.PI,
    );
    dummy.updateMatrix();
    inst.setMatrixAt(i, dummy.matrix);
    const tint = new THREE.Color(greens[Math.floor(Math.random() * greens.length)]!);
    const yFrac = (y - baseH) / panelH;
    tint.multiplyScalar(0.62 + yFrac * 0.55);
    inst.setColorAt(i, tint);
  }
  inst.instanceMatrix.needsUpdate = true;
  if (inst.instanceColor) inst.instanceColor.needsUpdate = true;
  g.add(inst);

  // Concrete plinth
  const plinth = new THREE.Mesh(
    new THREE.BoxGeometry(length + postW * 2 + 0.05, baseH, 0.22),
    new THREE.MeshStandardMaterial({ color: 0x9a9a92, roughness: 0.95 }),
  );
  plinth.position.set(0, baseH / 2, 0);
  g.add(plinth);

  // Iron spike crown across the top
  const railTop = new THREE.Mesh(
    new THREE.BoxGeometry(length + postW * 2 + 0.05, 0.04, 0.05),
    __approvedIronMat,
  );
  railTop.position.set(0, baseH + panelH + 0.15, 0);
  g.add(railTop);
  const spikeCount = Math.max(6, Math.round(length / 0.18));
  const spikeGeo = new THREE.ConeGeometry(0.03, 0.18, 6);
  const spikeBaseGeo = new THREE.BoxGeometry(0.04, 0.05, 0.05);
  for (let i = 0; i < spikeCount; i++) {
    const x = -length / 2 + ((i + 0.5) / spikeCount) * length;
    const base = new THREE.Mesh(spikeBaseGeo, __approvedIronMat);
    base.position.set(x, baseH + panelH + 0.175, 0);
    g.add(base);
    const sp = new THREE.Mesh(spikeGeo, __approvedIronMat);
    sp.position.set(x, baseH + panelH + 0.27, 0);
    g.add(sp);
  }
  return g;
}

// buildApprovedBench — Vlad-approved marble bench (msg 1469, design saved in
// memory `marble_bench.md` and prototype at `.tmp-verify/bench-mockup.html`).
// Balinese carved-wood reference translated to white-veined marble + warm
// onyx accents: cabriole legs (TubeGeometry along an S-curve), scrolled
// armrests (LatheGeometry of a logarithmic spiral), carved apron with
// floral medallion, 3-panel back (onyx wash + 6-petal rosette + S-curls),
// ornate crown with finial. Local axes: X = length, Y = up, Z = depth;
// back at local -Z, seat front at +Z so the (T, U, Rleft) basis used by
// the wall placement also positions the bench's back toward the wall.
//
// Native size ≈ 3.4 × 1.10 × 2.05 m (length × depth × overall height) —
// large enough on its own to read at race-camera distance without a scale
// multiplier (msg 1740's «увеличить в три раза» referred to the previous
// tiny park bench, which was ~1.6 × 0.42; this design is already that big).

class __CabrioleCurve extends THREE.Curve<THREE.Vector3> {
  outwardSign: number;
  constructor(outwardSign = +1) {
    super();
    this.outwardSign = outwardSign;
  }
  getPoint(t: number, target = new THREE.Vector3()): THREE.Vector3 {
    const y = 0.78 * (1 - t);
    const knee = 0.18 * Math.sin(Math.PI * Math.min(1, t / 0.55));
    const ankle = 0.06 * Math.sin(Math.PI * Math.max(0, (t - 0.55) / 0.45));
    const x = this.outwardSign * (knee - ankle * 1.2);
    return target.set(x, y, 0);
  }
}

let __benchTexCache: {
  marble: THREE.CanvasTexture;
} | null = null;

function __benchTextures() {
  if (__benchTexCache) return __benchTexCache;
  const size = 1024;
  const cv = document.createElement("canvas");
  cv.width = cv.height = size;
  const ctx = cv.getContext("2d")!;
  const grad = ctx.createLinearGradient(0, 0, size, size);
  grad.addColorStop(0, "#f9f2e6");
  grad.addColorStop(0.5, "#f0e6d0");
  grad.addColorStop(1, "#e6d9bf");
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);
  ctx.lineCap = "round";
  for (let i = 0; i < 18; i++) {
    ctx.beginPath();
    ctx.strokeStyle = `rgba(${100 + ((Math.random() * 40) | 0)},${80 + ((Math.random() * 30) | 0)},${60 + ((Math.random() * 25) | 0)},${0.16 + Math.random() * 0.22})`;
    ctx.lineWidth = 1 + Math.random() * 2.6;
    let x = Math.random() * size;
    let y = Math.random() * size;
    ctx.moveTo(x, y);
    const segs = 60 + ((Math.random() * 60) | 0);
    for (let s = 0; s < segs; s++) {
      x += (Math.random() - 0.5) * 30;
      y += (Math.random() - 0.5) * 30;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }
  const id = ctx.getImageData(0, 0, size, size);
  for (let p = 0; p < id.data.length; p += 4) {
    const n = (Math.random() - 0.5) * 14;
    id.data[p] = Math.max(0, Math.min(255, id.data[p]! + n));
    id.data[p + 1] = Math.max(0, Math.min(255, id.data[p + 1]! + n));
    id.data[p + 2] = Math.max(0, Math.min(255, id.data[p + 2]! + n));
  }
  ctx.putImageData(id, 0, 0);
  const marble = new THREE.CanvasTexture(cv);
  marble.colorSpace = THREE.SRGBColorSpace;
  marble.wrapS = marble.wrapT = THREE.RepeatWrapping;
  marble.anisotropy = 8;
  __benchTexCache = { marble };
  return __benchTexCache;
}

let __benchMaterialsCache: {
  marble: THREE.MeshStandardMaterial;
  accent: THREE.MeshStandardMaterial;
  polished: THREE.MeshStandardMaterial;
} | null = null;

function __benchMaterials() {
  if (__benchMaterialsCache) return __benchMaterialsCache;
  const t = __benchTextures();
  __benchMaterialsCache = {
    marble: new THREE.MeshStandardMaterial({ map: t.marble, color: 0xffffff, roughness: 0.34, metalness: 0.02 }),
    accent: new THREE.MeshStandardMaterial({ color: 0xc99858, roughness: 0.3, metalness: 0.25, emissive: 0x3a230a, emissiveIntensity: 0.55 }),
    polished: new THREE.MeshStandardMaterial({ color: 0xe8d9b8, roughness: 0.55, metalness: 0.02 }),
  };
  return __benchMaterialsCache;
}

function buildApprovedBench(): THREE.Group {
  const mats = __benchMaterials();
  const marbleMat = mats.marble;
  const accentMat = mats.accent;
  const polishedMat = mats.polished;

  const BENCH_LEN = 3.4;
  const BENCH_DEPTH = 1.1;
  const SEAT_TOP_Y = 0.85;
  const SEAT_THICK = 0.13;
  const BACK_TOP_Y = 1.7;
  const CROWN_TOP_Y = 2.05;

  const bench = new THREE.Group();

  const buildLeg = (outwardSign: number) => {
    const group = new THREE.Group();
    const curve = new __CabrioleCurve(outwardSign);
    const tube = new THREE.TubeGeometry(curve, 40, 0.062, 8, false);
    const leg = new THREE.Mesh(tube, marbleMat);
    group.add(leg);
    const footProfile = [
      new THREE.Vector2(0.02, 0.0),
      new THREE.Vector2(0.16, 0.01),
      new THREE.Vector2(0.2, 0.04),
      new THREE.Vector2(0.16, 0.07),
      new THREE.Vector2(0.08, 0.09),
      new THREE.Vector2(0.0, 0.1),
    ];
    const foot = new THREE.Mesh(new THREE.LatheGeometry(footProfile, 24), marbleMat);
    group.add(foot);
    const knee = new THREE.Mesh(new THREE.SphereGeometry(0.1, 20, 16), marbleMat);
    knee.scale.set(1, 0.85, 1);
    knee.position.set(outwardSign * 0.18, 0.43, 0);
    group.add(knee);
    const topBlock = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.1, 0.18), marbleMat);
    topBlock.position.set(0, 0.83, 0);
    group.add(topBlock);
    const rose = new THREE.Mesh(new THREE.TorusGeometry(0.045, 0.013, 10, 20), accentMat);
    rose.rotation.x = Math.PI / 2;
    rose.position.set(outwardSign * 0.2, 0.43, 0.1);
    group.add(rose);
    const dot = new THREE.Mesh(new THREE.SphereGeometry(0.018, 12, 10), accentMat);
    dot.position.copy(rose.position);
    group.add(dot);
    return group;
  };
  const LEG_INSET_X = 0.4;
  const LEG_INSET_Z = 0.32;
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const l = buildLeg(+1);
      l.position.set(sx * (BENCH_LEN / 2 - LEG_INSET_X), 0, sz * (BENCH_DEPTH / 2 - LEG_INSET_Z));
      l.rotation.y = Math.atan2(sz, sx);
      bench.add(l);
    }
  }

  // Seat slab + recessed polished centre
  const seat = new THREE.Mesh(new THREE.BoxGeometry(BENCH_LEN, SEAT_THICK, BENCH_DEPTH), marbleMat);
  seat.position.set(0, SEAT_TOP_Y - SEAT_THICK / 2, 0);
  bench.add(seat);
  const polished = new THREE.Mesh(
    new THREE.BoxGeometry(BENCH_LEN - 0.7, 0.04, BENCH_DEPTH - 0.42),
    polishedMat,
  );
  polished.position.set(0, SEAT_TOP_Y - 0.01, 0.05);
  bench.add(polished);

  // Carved apron (front skirt) with floral medallion
  {
    const W = BENCH_LEN - 2 * LEG_INSET_X + 0.2;
    const apronShape = new THREE.Shape();
    apronShape.moveTo(-W / 2, 0);
    apronShape.lineTo(W / 2, 0);
    apronShape.bezierCurveTo(W / 2 - 0.08, -0.1, W / 2 - 0.18, -0.22, W / 2 - 0.4, -0.22);
    apronShape.bezierCurveTo(0.55, -0.22, 0.3, -0.06, 0.0, -0.34);
    apronShape.bezierCurveTo(-0.3, -0.06, -0.55, -0.22, -W / 2 + 0.4, -0.22);
    apronShape.bezierCurveTo(-W / 2 + 0.18, -0.22, -W / 2 + 0.08, -0.1, -W / 2, 0);
    const apron = new THREE.Mesh(
      new THREE.ExtrudeGeometry(apronShape, {
        depth: 0.1,
        bevelEnabled: true,
        bevelSegments: 4,
        bevelSize: 0.025,
        bevelThickness: 0.018,
        curveSegments: 28,
      }),
      marbleMat,
    );
    apron.position.set(0, SEAT_TOP_Y - SEAT_THICK, BENCH_DEPTH / 2 - 0.05);
    bench.add(apron);
    const med = new THREE.Mesh(new THREE.TorusGeometry(0.1, 0.024, 12, 28), accentMat);
    med.rotation.x = Math.PI / 2;
    med.position.set(0, SEAT_TOP_Y - SEAT_THICK - 0.18, BENCH_DEPTH / 2 + 0.06);
    bench.add(med);
    const seed = new THREE.Mesh(new THREE.SphereGeometry(0.04, 16, 12), accentMat);
    seed.position.copy(med.position);
    bench.add(seed);
  }

  // Back rest: frame + 3 carved panels + crown
  const BACK_Z = -BENCH_DEPTH / 2 + 0.12;
  const BACK_THK = 0.13;
  const STILE_W = 0.16;
  const RAIL_H = 0.16;
  const FRAME_H = BACK_TOP_Y - SEAT_TOP_Y;
  const FRAME_Y = SEAT_TOP_Y + FRAME_H / 2;
  for (const sx of [-BENCH_LEN / 2 + STILE_W / 2 + 0.08, BENCH_LEN / 2 - STILE_W / 2 - 0.08]) {
    const stile = new THREE.Mesh(new THREE.BoxGeometry(STILE_W, FRAME_H, BACK_THK), marbleMat);
    stile.position.set(sx, FRAME_Y, BACK_Z);
    bench.add(stile);
  }
  const PANEL_SPAN = BENCH_LEN - 2 * 0.08 - 2 * STILE_W;
  const PANEL_W = PANEL_SPAN / 3;
  for (const sx of [-PANEL_W / 2 - STILE_W * 0.25, PANEL_W / 2 + STILE_W * 0.25]) {
    const m = new THREE.Mesh(
      new THREE.BoxGeometry(STILE_W * 0.55, FRAME_H - RAIL_H * 0.4, BACK_THK - 0.02),
      marbleMat,
    );
    m.position.set(sx, FRAME_Y, BACK_Z);
    bench.add(m);
  }
  for (const ry of [SEAT_TOP_Y + RAIL_H / 2, BACK_TOP_Y - RAIL_H / 2]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(BENCH_LEN - 0.16, RAIL_H, BACK_THK), marbleMat);
    rail.position.set(0, ry, BACK_Z);
    bench.add(rail);
  }
  const panelXs = [-PANEL_W - STILE_W * 0.75, 0, PANEL_W + STILE_W * 0.75];
  for (const px of panelXs) {
    const wash = new THREE.Mesh(
      new THREE.BoxGeometry(PANEL_W - 0.04, FRAME_H - RAIL_H * 1.4, 0.03),
      accentMat,
    );
    wash.position.set(px, FRAME_Y, BACK_Z - 0.06);
    bench.add(wash);
    const flower = new THREE.Group();
    flower.position.set(px, FRAME_Y, BACK_Z + 0.04);
    flower.add(new THREE.Mesh(new THREE.SphereGeometry(0.04, 16, 12), accentMat));
    for (let i = 0; i < 6; i++) {
      const a = (i * Math.PI) / 3;
      const petal = new THREE.Mesh(new THREE.SphereGeometry(0.055, 16, 10), marbleMat);
      petal.scale.set(1, 0.55, 0.45);
      petal.position.set(0.085 * Math.cos(a), 0.085 * Math.sin(a), 0);
      petal.rotation.z = a;
      flower.add(petal);
    }
    bench.add(flower);
    for (const dy of [+0.2, -0.2]) {
      for (const sx of [-1, +1]) {
        const curl = new THREE.Mesh(
          new THREE.TorusGeometry(0.05, 0.012, 10, 22, Math.PI * 1.2),
          marbleMat,
        );
        curl.position.set(px + sx * 0.12, FRAME_Y + dy, BACK_Z + 0.04);
        curl.rotation.z = (dy > 0 ? 0 : Math.PI) + (sx > 0 ? 0 : Math.PI);
        bench.add(curl);
      }
      const dot = new THREE.Mesh(new THREE.SphereGeometry(0.018, 10, 8), accentMat);
      dot.position.set(px, FRAME_Y + dy, BACK_Z + 0.06);
      bench.add(dot);
    }
  }

  // Crown
  {
    const W = BENCH_LEN - 0.24;
    const crownShape = new THREE.Shape();
    crownShape.moveTo(-W / 2, 0);
    crownShape.lineTo(W / 2, 0);
    crownShape.bezierCurveTo(W / 2 - 0.04, 0.1, W / 2 - 0.18, 0.18, W / 2 - 0.3, 0.18);
    crownShape.bezierCurveTo(W / 2 - 0.55, 0.2, 0.85, 0.1, 0.55, 0.22);
    crownShape.bezierCurveTo(0.3, 0.32, 0.2, 0.36, 0.08, 0.32);
    crownShape.bezierCurveTo(0.04, 0.4, 0.04, 0.52, 0.0, 0.56);
    crownShape.bezierCurveTo(-0.04, 0.52, -0.04, 0.4, -0.08, 0.32);
    crownShape.bezierCurveTo(-0.2, 0.36, -0.3, 0.32, -0.55, 0.22);
    crownShape.bezierCurveTo(-0.85, 0.1, -W / 2 + 0.55, 0.2, -W / 2 + 0.3, 0.18);
    crownShape.bezierCurveTo(-W / 2 + 0.18, 0.18, -W / 2 + 0.04, 0.1, -W / 2, 0);
    const crown = new THREE.Mesh(
      new THREE.ExtrudeGeometry(crownShape, {
        depth: 0.12,
        bevelEnabled: true,
        bevelSegments: 4,
        bevelSize: 0.022,
        bevelThickness: 0.02,
        curveSegments: 36,
      }),
      marbleMat,
    );
    crown.position.set(0, BACK_TOP_Y, BACK_Z + 0.005);
    bench.add(crown);
    const finBase = new THREE.Mesh(new THREE.SphereGeometry(0.06, 16, 12), accentMat);
    finBase.position.set(0, CROWN_TOP_Y - 0.05, BACK_Z + 0.06);
    bench.add(finBase);
    const finCone = new THREE.Mesh(new THREE.ConeGeometry(0.04, 0.14, 16), accentMat);
    finCone.position.set(0, CROWN_TOP_Y + 0.05, BACK_Z + 0.06);
    bench.add(finCone);
  }

  // Scrolled armrests
  const buildArm = (sideSign: number) => {
    const group = new THREE.Group();
    const ARM_TOP_Y = SEAT_TOP_Y + 0.22;
    const ARM_LEN_Z = BENCH_DEPTH - 0.24;
    const ARM_W = 0.18;
    const arm = new THREE.Mesh(new THREE.BoxGeometry(ARM_W, 0.09, ARM_LEN_Z), marbleMat);
    arm.position.set(0, ARM_TOP_Y, -0.05);
    group.add(arm);
    const stub = new THREE.Mesh(
      new THREE.BoxGeometry(ARM_W, ARM_TOP_Y - SEAT_TOP_Y + 0.04, ARM_W),
      marbleMat,
    );
    stub.position.set(0, (ARM_TOP_Y + SEAT_TOP_Y) / 2 + 0.02, BENCH_DEPTH / 2 - ARM_W / 2 - 0.04);
    group.add(stub);
    const profile: THREE.Vector2[] = [];
    const TURNS = 1.35;
    const PTS = 36;
    for (let i = 0; i <= PTS; i++) {
      const t = i / PTS;
      const a = t * TURNS * Math.PI * 2;
      const r = 0.16 * (1 - t * 0.55);
      profile.push(new THREE.Vector2(0.02 + r * Math.cos(a), r * Math.sin(a) + 0.02));
    }
    profile.push(new THREE.Vector2(0.0, profile[profile.length - 1]!.y));
    const scrollGeo = new THREE.LatheGeometry(profile, 28);
    scrollGeo.rotateZ(Math.PI / 2);
    scrollGeo.scale(1, 0.85, 1);
    const scroll = new THREE.Mesh(scrollGeo, marbleMat);
    scroll.position.set(0, ARM_TOP_Y, BENCH_DEPTH / 2 - 0.12);
    group.add(scroll);
    const armMed = new THREE.Mesh(new THREE.TorusGeometry(0.06, 0.014, 10, 20), accentMat);
    armMed.rotation.y = Math.PI / 2;
    armMed.position.set(ARM_W / 2 + 0.01, ARM_TOP_Y - 0.02, BENCH_DEPTH / 2 - 0.12);
    group.add(armMed);
    const armSeed = new THREE.Mesh(new THREE.SphereGeometry(0.022, 12, 10), accentMat);
    armSeed.position.copy(armMed.position);
    group.add(armSeed);
    group.position.x = sideSign * (BENCH_LEN / 2 - ARM_W / 2 - 0.1);
    if (sideSign < 0) group.scale.x = -1;
    return group;
  };
  bench.add(buildArm(+1));
  bench.add(buildArm(-1));

  return bench;
}

// buildStatueWall builds the «изящные статуи» variant: a low stone balustrade
// running the full capsule length (no gap for marbles), with a single chess
// piece on a column pedestal at the midpoint. The low wall keeps the side
// containment continuous; the centerpiece is the "elegant statue" Vlad
// described. Piece kind cycles by capsule index so a long fence run shows
// variety rather than six kings in a row.
function buildStatueWall(
  length: number,
  r: number,
  stoneMat: THREE.Material,
  pieceMat: THREE.Material,
  kind: ChessKind,
): THREE.Group {
  const g = new THREE.Group();
  const wallH = r * 1.5; // shorter than hedge/ruined — reads as a railing
  const wallT = r * 0.65;
  // Low balustrade body.
  const body = new THREE.Mesh(
    new THREE.BoxGeometry(wallT, length, wallT * 1.3),
    stoneMat,
  );
  g.add(body);
  // Cap rail along the top — a slimmer flat box, slightly wider than the
  // body, to read as a polished stone coping.
  const cap = new THREE.Mesh(
    new THREE.BoxGeometry(wallT * 1.4, length, wallT * 0.18),
    stoneMat,
  );
  cap.position.set(wallH * 0.45 - wallT * 0.3, 0, 0);
  g.add(cap);
  // Mid-length pedestal column. Cylindrical, axis along local +X (outward)
  // so after the caller rotates local +Y onto A→B the column stands roughly
  // perpendicular to the track. Resting on the wall top.
  const pedH = r * 0.9;
  const pedR = wallT * 1.05;
  const pedestal = new THREE.Mesh(
    new THREE.CylinderGeometry(pedR, pedR * 1.1, pedH, 16),
    stoneMat,
  );
  // CylinderGeometry's axis is +Y in its own local frame; rotate so the axis
  // lies along the group-local +X (outward from the wall body).
  pedestal.rotation.z = Math.PI / 2;
  pedestal.position.set(wallH * 0.45 - wallT * 0.3 + pedH * 0.5, 0, 0);
  g.add(pedestal);
  // Chess piece on top of the pedestal. buildChessPiece builds along +Y in
  // its own local frame (plinth at y=0, piece growing upward). Rotate to
  // stand along group-local +X.
  const pieceR = r * 0.55;
  const piece = buildChessPiece(kind, pieceMat, pieceR);
  piece.rotation.z = -Math.PI / 2; // piece's +Y → group-local +X
  piece.position.set(wallH * 0.45 - wallT * 0.3 + pedH, 0, 0);
  g.add(piece);
  return g;
}

// buildParkBench builds the RIGHT-flavour replacement: a stylised park
// bench — two cast-iron leg pillars with a slatted seat and a low slatted
// back. Vlad msg 1348 «Парковые фигурные скамейки». The bench's seat runs
// along the capsule axis; legs sit at each end. Material is shared with
// the surrounding stone walkway (sandstone), so the bench reads as carved
// stone rather than wrought iron — keeps the courtyard's medieval palette
// even though the silhouette is "park bench".
function buildParkBench(length: number, r: number, mat: THREE.Material): THREE.Group {
  const g = new THREE.Group();
  // Same local-Y axis convention as buildIvyFence.
  const seatThick = r * 0.32;
  const backH = r * 1.4;
  const legW = r * 0.45;

  // Two end legs (square pillars).
  const legGeo = new THREE.BoxGeometry(legW, r * 1.1, legW);
  for (const ySign of [-1, 1]) {
    const leg = new THREE.Mesh(legGeo, mat);
    leg.position.set(0, ySign * (length / 2 - legW * 0.5), 0);
    leg.position.x = -r * 0.05;
    g.add(leg);
  }
  // Middle leg if the bench is long.
  if (length > r * 6) {
    const leg = new THREE.Mesh(legGeo, mat);
    leg.position.set(-r * 0.05, 0, 0);
    g.add(leg);
  }

  // Seat: 3 horizontal slats running the bench length, slightly inset.
  const slatGeo = new THREE.BoxGeometry(r * 1.05, length - legW * 1.1, seatThick * 0.95);
  for (let i = 0; i < 3; i++) {
    const slat = new THREE.Mesh(slatGeo, mat);
    slat.position.set(0, 0, (i - 1) * seatThick * 1.1);
    slat.position.x = r * 0.1;
    g.add(slat);
  }

  // Back: 2 thinner horizontal slats above the seat, set behind it.
  const backSlat = new THREE.BoxGeometry(r * 0.7, length - legW * 1.6, seatThick * 0.7);
  for (let i = 0; i < 2; i++) {
    const slat = new THREE.Mesh(backSlat, mat);
    slat.position.set(0, 0, -(i + 1) * seatThick * 1.4);
    slat.position.x = r * 0.45 + i * r * 0.18; // step the slats back-and-up
    g.add(slat);
  }
  // Two back-support posts (vertical) connecting back slats to seat.
  const postGeo = new THREE.BoxGeometry(legW * 0.6, backH, legW * 0.6);
  for (const ySign of [-1, 1]) {
    const post = new THREE.Mesh(postGeo, mat);
    post.position.set(r * 0.3, ySign * (length / 2 - legW), -seatThick * 1.3);
    g.add(post);
  }
  return g;
}

// SP9 #138 (Vlad msgs 1447–1452 + 1455, 2026-05-25): plaza removed. The new
// vertical@v10 horn (19u → 9u widening over 6 facets, see
// internal/sim/course_procedural.go::hornStart) puts every released marble
// inside the floor walls and bore at t=0 in the SIM ITSELF — making the
// purely-visual plaza redundant. With the plaza gone, the chess flags it
// used to carry need a new mount; they now flank the horn entrance on
// outboard poles and FLUTTER per frame (Vlad msg 1455 «флаги должны
// смотреть в другую сторону и развиваться»).
//
// buildHornGatewayFlags returns a group of two pole-mounted chess-pattern
// flag planes flanking the horn entrance, oriented to face OUTWARD (left
// flag's outward face points -X, right flag's points +X — the literal
// «другую сторону» of the old plaza flags which faced inboard). Each flag's
// PlaneGeometry is built with width-segments so a per-frame sine wave on
// the X-positions of its vertices produces a visible wind ripple; the
// returned `flutter` callback is hooked into the render loop and ticked
// with elapsed seconds.
//
// Render-only: no collider, no sim contact, no fairness exposure. The
// returned flutter() mutates only THREE.BufferAttribute positions and
// flags them needsUpdate — no React or sim state touched.
function buildHornGatewayFlags(
  course: CourseDesc,
  mounts?: { pos: THREE.Vector3; perp: THREE.Vector3; side: number; ballR: number }[],
): { group: THREE.Group; flutter: (tSec: number) => void } {
  const group = new THREE.Group();
  const start = course.centerline[0];
  if (!start) return { group, flutter: () => {} };

  // Poles flank the horn entrance OUTSIDE its widest facet (facet 1 W=19,
  // walls ±9.5). 11u sits ~1.5u outboard of the wall so the poles read as
  // gateway posts rather than embedded in the track.
  // msg 1992: when the caller passes the staircase rails' front-newel world
  // positions (mounts), seat small flags on short poles ON TOP of the railing
  // posts. Otherwise fall back to the original tall standalone gateway poles.
  const MOUNTED = !!(mounts && mounts.length === 2);
  const POLE_X = 11.0;
  const POLE_Z = -1.0; // slightly behind the centerline start so flags lead the track
  const POLE_H = MOUNTED ? 1.4 : 6.5;
  const POLE_R = MOUNTED ? 0.06 : 0.10;
  // Mounted flags ride the newels, so they're small (≈1u) and don't dominate;
  // standalone flags sit far out at DRUM_FOCUS, where a 2.6u square reads.
  const FLAG_W = MOUNTED ? 1.0 : 2.6;
  const FLAG_H = MOUNTED ? 0.8 : 2.0;
  const FLAG_DROP_FROM_TOP = MOUNTED ? 0.1 : 0.25;
  // Segment the plane along its width so a vertex-wave flutter is visible.
  // 16 width segments × 6 height segments is cheap (≈100 verts/flag) and
  // smooth enough that the ripple reads as cloth, not stair-step.
  const FLAG_WSEG = 16;
  const FLAG_HSEG = 6;

  // msg 2235: the flag pole is GOLD too, matching the gold handrails it rises from.
  const poleMat = new THREE.MeshStandardMaterial({
    color: 0xc9a23a,
    roughness: 0.3,
    metalness: 0.9,
  });
  const flagTex = chessFlagTexture();
  const flagMat = new THREE.MeshStandardMaterial({
    map: flagTex,
    side: THREE.DoubleSide,
    roughness: 0.85,
    metalness: 0.0,
  });

  // Per-flag flutter state: keep a reference to each plane geometry's
  // position attribute and its rest (un-fluttered) X positions, so each
  // frame we can recompute X = restX + amplitude·sin(t·freq + phase) per
  // vertex without accumulating drift.
  type FlutterState = {
    posAttr: THREE.BufferAttribute;
    restX: Float32Array;
    // Phase varies per-pole so the two flags don't ripple in lockstep.
    phaseOffset: number;
    // Sign of outward direction (-1 left, +1 right) — used to point the
    // ripple AWAY from the centerline.
    outSign: number;
  };
  const flutterState: FlutterState[] = [];

  for (const sx of [-1, 1]) {
    const mount = MOUNTED ? mounts!.find((m) => m.side === sx) : undefined;
    // Outboard horizontal unit (away from the centerline): along the rail's
    // perpendicular when mounted, else simply world ±X.
    let outX = sx, outZ = 0;
    if (mount) {
      const L = Math.hypot(mount.perp.x, mount.perp.z) || 1;
      outX = (mount.perp.x / L) * sx;
      outZ = (mount.perp.z / L) * sx;
    }
    const cornerX = mount ? mount.pos.x : start[0] + sx * POLE_X;
    const baseY = mount ? mount.pos.y : start[1];
    const cornerZ = mount ? mount.pos.z : start[2] + POLE_Z;
    // msg 2235: the flag stands ON the gold newel ball — start the pole at the
    // top of that ball so the flag visibly rises out of it.
    const stackBaseY = baseY + (mount ? mount.ballR * 0.8 : 0);

    // Pole + finial cap (identical recipe to the old plaza flags).
    const pole = new THREE.Mesh(
      new THREE.CylinderGeometry(POLE_R, POLE_R, POLE_H, 12),
      poleMat,
    );
    pole.position.set(cornerX, stackBaseY + POLE_H / 2, cornerZ);
    group.add(pole);
    const cap = new THREE.Mesh(
      new THREE.SphereGeometry(POLE_R * 2.2, 12, 8),
      poleMat,
    );
    cap.position.set(cornerX, stackBaseY + POLE_H + POLE_R, cornerZ);
    group.add(cap);

    // Flag plane: hangs OUTBOARD of the pole (toward ±x, the «другую сторону»
    // — opposite of where plaza flags hung inboard). Top of flag just below
    // the cap; mounted hem (the X-coordinate closest to the pole) is at the
    // pole face, so the flag streams outward away from the centerline.
    const flag = new THREE.Mesh(
      new THREE.PlaneGeometry(FLAG_W, FLAG_H, FLAG_WSEG, FLAG_HSEG),
      flagMat,
    );
    const flagCentreY = stackBaseY + POLE_H - FLAG_DROP_FROM_TOP - FLAG_H / 2;
    // Outboard centre: pole face is at cornerX ± POLE_R; flag centre is
    // pole_face + sx·FLAG_W/2 so the flag extends fully outboard.
    const flagCentreX = cornerX + outX * (FLAG_W / 2 + POLE_R);
    const flagCentreZ = cornerZ + outZ * (FLAG_W / 2 + POLE_R);
    flag.position.set(flagCentreX, flagCentreY, flagCentreZ);
    // Plane normal default is +Z. With DoubleSide both faces draw, but we
    // still rotate so the texture's "top-left BLACK" cell stays at the
    // visually-top-left of each flag from the player's PoV.
    flag.rotation.y = sx > 0 ? 0 : Math.PI;
    group.add(flag);

    // Capture flutter state: snapshot the un-displaced X positions so the
    // per-frame update is rest + sin(t), not last + sin(t) which would drift.
    const posAttr = flag.geometry.getAttribute("position") as THREE.BufferAttribute;
    const restX = new Float32Array(posAttr.count);
    for (let i = 0; i < posAttr.count; i++) restX[i] = posAttr.getX(i);
    flutterState.push({
      posAttr,
      restX,
      phaseOffset: sx > 0 ? 0 : Math.PI * 0.5, // left flag 90° out of phase
      outSign: sx,
    });
  }

  // flutter mutates each flag's plane vertices to produce a wind ripple.
  // The displacement is in the plane's LOCAL X (which is world X for the
  // right flag, world -X for the left flag because of its π rotation —
  // the outSign accounts for this so both ripples appear to stream away
  // from the centerline in world space).
  //
  // Wave parameters: amplitude 0.18u (~7% of flag width — visible cloth-
  // motion, not floppy), spatial freq 1.8 rad/u (≈1.4 visible peaks across
  // the 2.6u width), temporal freq 2.4 rad/s (~0.4 Hz, gentle flag pace).
  // The hem-near vertices get attenuated amplitude so the flag stays
  // anchored at the pole side instead of pumping bodily; ramp = max(0,
  // (restX - hemX)·outSign / FLAG_W) gives 0 at the pole-side hem and 1
  // at the trailing edge.
  const AMP = 0.18;
  const KX = 1.8;
  const OMEGA = 2.4;
  const hemHalfW = FLAG_W / 2; // local X-extent: ±FLAG_W/2
  // For BOTH flags the pole-side hem is at local x = -hemHalfW after the
  // π-rotation of the left flag (flag.position.x is the OUTBOARD edge
  // distance + center, and the π rotation flips local +X to world -X, so
  // the world-pole-adjacent vertices map to local -X in both cases). The
  // ramp grows from 0 at the hem to 1 at the trailing edge so flutter
  // amplitude is zero where the flag is "attached" to the pole and full
  // at the free end.
  const flutter = (tSec: number) => {
    for (const fs of flutterState) {
      const { posAttr, restX, phaseOffset } = fs;
      for (let i = 0; i < posAttr.count; i++) {
        const x0 = restX[i];
        const ramp = Math.max(0, (x0 + hemHalfW) / FLAG_W);
        const wave = Math.sin(KX * x0 + OMEGA * tSec + phaseOffset);
        // Out-of-plane displacement only (local +Z); X/Y stay at rest, so
        // the chess pattern doesn't smear and the hem stays pinned.
        posAttr.setZ(i, AMP * ramp * wave);
      }
      posAttr.needsUpdate = true;
    }
  };

  return { group, flutter };
}

// buildCourseGroup turns a CourseDesc into a renderable group plus a finish
// marker at the last centerline point. SP9 #138 adds a second return value,
// `hornFlutter(tSec)`, that the render loop calls every frame to ripple the
// horn-gateway flag vertices (chess-pattern planes flanking the v10 horn
// entrance — see buildHornGatewayFlags). The callback is a no-op if no
// flags were added (legacy course without a centerline).
function buildCourseGroup(course: CourseDesc): { group: THREE.Group; hornFlutter: (tSec: number) => void } {
  // msg 1992: front-newel mounts of the start staircase rails, captured in the
  // collider loop below, so the gateway flags can be re-seated on the posts.
  const hornNewelMounts: { pos: THREE.Vector3; perp: THREE.Vector3; side: number; ballR: number }[] = [];
  const group = new THREE.Group();
  // SP9 #114 (Vlad msg 1326 «стилизация под дорожку перед средневековым замком»).
  // SP9 #117 (msg 1334) → SP9 #122 (msg 1348, 2026-05-25 «поменяй фигурки
  // (препятствия) на шахматные фигуры (черны и белые)»): the rough-hewn stone
  // statues are now explicit white/black chess pieces (king, queen, rook,
  // bishop, knight, pawn cycled with alternating colour per index). See
  // buildChessPiece() above.
  // SP9 #118 (msg 1335) → SP9 #123 (msg 1348 «гандолы поменяй на: 1) низкий
  // заборчик увитый плющом 2) Парковые фигурные скамейки»): every capsule
  // collider's visual mesh swaps the CapsuleGeometry for one of two Group
  // builders, alternating per capsule index — ivy fence (#118 ruined-wall
  // material retained), park bench (sandstone material).
  // SP9 #124 (msg 1348 «Боковые ограждения (стены) - поменяй на подстриженные
  // зеленые кусты такой же высоты, достаточно поменять текстуру»): track
  // SIDE-WALL boxes (the boxes whose smallest half-extent is X — see
  // segment.go addFloorOver) now carry the hedgeTexture() instead of
  // stoneTileTexture(). Floor boxes (smallest half-extent = Y) still get
  // stone, so the walkway stays sandstone end-to-end.
  //
  // Material map after #122/#123/#124:
  //   1. floor box (Y tiny)      → sandstone tiles
  //   2. wall box (X tiny)       → trimmed hedge texture
  //   3. plane                   → sandstone tiles (sensible default)
  //   4. capsule (even idx)      → low ivy fence (ruined-wall material)
  //   5. capsule (odd idx)       → park bench (sandstone material)
  //   6. tube                    → faint-cyan glass (unchanged)
  //   7. sphere bumper           → white/black chess piece, kind cycles 6×,
  //                                colour alternates B/W per index
  //
  // Pure render change — geometry/physics/fairness unchanged.

  // Stone-tile material (track surface + plinth tiles).
  const stoneTex = stoneTileTexture();
  // Hedge texture for side walls.
  const hedgeTex = hedgeTexture();
  // Ruined-wall + ivy material — drives the ivy-fence boards.
  const ruinedTex = ruinedWallIvyTexture();
  const ruinedMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: ruinedTex,
    metalness: 0.05,
    roughness: 0.92,
  });
  // Sandstone shared material for park benches (and chess-piece plinth tone
  // matches it implicitly because pieces use their own white/black mats).
  const sandstoneMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: stoneTex.clone(),
    metalness: 0.05,
    roughness: 0.95,
  });
  sandstoneMat.map!.wrapS = THREE.RepeatWrapping;
  sandstoneMat.map!.wrapT = THREE.RepeatWrapping;
  sandstoneMat.map!.repeat.set(2, 2);
  sandstoneMat.map!.needsUpdate = true;
  // Faint cyan glass — the pre-#112 baseline, restored verbatim.
  // (SP9 #131 step 2 attempt — recolouring the first tube as grass — was
  // reverted per Vlad msg 1381 «я понял что полукружность: это первая
  // стеклянная труба … откати эту правку верни стеклянную трубу как она
  // была». The dome IS the first containment tube; Vlad wants it to stay
  // cyan glass, not lawn. The standalone lawn mesh deletion from step 1
  // remains in effect — see the comment block above the scene lights.)
  const glass = new THREE.MeshStandardMaterial({
    color: 0x9fdcef,
    metalness: 0.1,
    roughness: 0.05,
    transparent: true,
    opacity: 0.1,
    emissive: 0x2a6378,
    emissiveIntensity: 0.18,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  // Chess piece materials — flat painted finish, one warm white + one
  // near-black. Slight specular so the cylinder body still catches light
  // and the silhouette doesn't read as a paper cutout.
  const whitePieceMat = new THREE.MeshStandardMaterial({
    color: 0xf0e6cf, // ivory
    metalness: 0.05,
    roughness: 0.5,
  });
  const blackPieceMat = new THREE.MeshStandardMaterial({
    color: 0x1a1a1c, // ebony
    metalness: 0.1,
    roughness: 0.55,
  });
  // Hedge material — boxwood texture wrapped per capsule, driving the trimmed
  // hedge variant of the side-decoration dispatch added for Vlad msg 1600.
  const hedgeMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    map: hedgeTex.clone(),
    metalness: 0.05,
    roughness: 0.95,
  });
  hedgeMat.map!.wrapS = THREE.RepeatWrapping;
  hedgeMat.map!.wrapT = THREE.RepeatWrapping;
  hedgeMat.map!.repeat.set(1, 1);
  hedgeMat.map!.needsUpdate = true;
  // Cream-stone balustrade material — plain polished stone for the statue-
  // wall variant. The chess-marble stoneTex would compete visually with the
  // chess piece sitting on top and tile-stripe a continuous balustrade into
  // little squares; a flat cream-stone tone reads as carved limestone.
  const balustradeMat = new THREE.MeshStandardMaterial({
    color: 0xe2d5b8,
    metalness: 0.08,
    roughness: 0.65,
  });

  const CHESS_KINDS: ChessKind[] = ["king", "queen", "rook", "bishop", "knight", "pawn"];
  let chessIdx = 0;
  let capsuleIdx = 0;
  // Vlad msg 2249 (2026-05-30): the seam artifacts that shimmer during camera
  // movement are z-fighting. The simulator deliberately OVERLAPS adjacent floor
  // box colliders along the track (probe of a live course: 82/83 adjacent floor
  // pairs overlap in Z by 1.2–3.5u) so the physics surface has no gaps. Each
  // collider is drawn as a full tilted Box, so two overlapping treads present
  // near-coplanar top faces in the joint region → a depth-buffer tie the GPU
  // breaks inconsistently frame-to-frame → the flickering hatched patches at
  // the seams Vlad's arrows point to. Display-only fix: sort the floor segments
  // along the track and give consecutive ones an alternating polygonOffset, so
  // at every overlap one segment is the deterministic depth winner (no flicker).
  // Physics colliders are untouched — this only biases the render depth test.
  const floorZParity = new Map<ColliderDesc, number>();
  {
    const floors = course.colliders.filter(
      (c) =>
        c.kind === "box" &&
        c.half &&
        c.center &&
        !(c.half[0] < c.half[1] && c.half[0] < c.half[2]) && // not a side wall
        c.half[0] < 9, // not the wide horn floor (rendered as stacked steps)
    );
    floors.sort((a, b) => a.center![2] - b.center![2]);
    floors.forEach((c, i) => floorZParity.set(c, i % 2));
  }
  for (const c of course.colliders) {
    if (c.kind === "sphere") {
      if (!c.center || c.r === undefined) continue;
      const kind = CHESS_KINDS[chessIdx % CHESS_KINDS.length]!;
      const isWhite = chessIdx % 2 === 0;
      chessIdx++;
      const piece = buildChessPiece(kind, isWhite ? whitePieceMat : blackPieceMat, c.r);
      // Plinth bottom sits at the original sphere's lowest point.
      piece.position.set(c.center[0], c.center[1] - c.r, c.center[2]);
      group.add(piece);
      continue;
    }
    if (c.kind === "capsule") {
      // Vlad msg 1604 (2026-05-27): rolled back the msg 1600 hedge/ruined/
      // statue dispatch — those didn't survive in-browser review and side
      // fencing will be redesigned from scratch. Render nothing for capsules
      // for now; the bore tube + the chess-marble floor are enough visible
      // structure for the marbles to read against. Sim colliders unchanged.
      void buildHedgeWall;
      void buildIvyFence;
      void buildParkBench;
      void buildStatueWall;
      void hedgeMat;
      void ruinedMat;
      void sandstoneMat;
      void balustradeMat;
      capsuleIdx++;
      continue;
    }
    // box / plane / tube → routed by collider kind + dimensions.
    let mat: THREE.Material;
    if (c.kind === "box" || c.kind === "plane") {
      // Decide stone vs hedge by which half-extent is smallest. See
      // sim/segment.go addFloorOver: a floor box has Half = {width/2,
      // thickness/2, length/2} → thickness (Y, index 1) is the tiny one.
      // A side-wall box has Half = {wallThickness/2, wallHeight/2,
      // length/2} → wallThickness (X, index 0) is the tiny one. Planes
      // carry no half[] and default to stone.
      let isWall = false;
      if (c.kind === "box" && c.half) {
        const [hx, hy, hz] = c.half;
        if (hx < hy && hx < hz) isWall = true; // X is smallest → side wall
      }
      // Vlad msgs 1590/1591 (2026-05-27): the hedge-textured side walls read as
      // "obstacles" flanking the track. The bore tube already contains marbles
      // laterally, so the wall colliders only contribute visual clutter. Skip
      // building any mesh for them; the simulator still uses the collider,
      // so physics is unchanged.
      if (isWall) continue;
      // Vlad msg 1594 (2026-05-27): «нужно плавно сузить начало до ширины всей
      // оставшейся дорожки». The horn floor in v12 is a single rectangular Box
      // at the wider end's width (wStart=19u, half[0]=9.5) for the full horn
      // length; the convergence from 19→9 came from the (now-hidden) tilted
      // walls, leaving the rendered floor as an abrupt 19u→9u drop. Detect the
      // horn floor by its outsized width (half[0] >= 9 — every other floor on
      // vertical@v12 is ≤ pWidth/2=4.5 except the finish basin at half=5.5, well
      // under 9). Replace its mesh with a trapezoid that tapers 19u→9u along
      // the segment direction, so the floor visually flows into the rest of the
      // track. Sim collider is untouched — marbles still ride the rectangular
      // box, and that's fine because they never reach the outer 5u that the
      // walls would have walled off.
      if (c.kind === "box" && !isWall && c.half && c.half[0] >= 9 && c.center && c.axes) {
        // Vlad msgs 1607–1609 (2026-05-27): the horn must be a real 3D
        // staircase descending from the wide entry into the narrow chess-
        // marble walkway — NOT a flat tapered slab with a stair-texture
        // pasted on. Reference photos showed irregular stone trapezoid
        // stairs with horizontal treads and visible vertical risers.
        //
        // Build N horizontal slab "steps" stacked along the centerline. Each
        // step is a world-axis-aligned BoxGeometry so its top face is
        // perfectly horizontal regardless of the underlying slope. Step
        // width tapers linearly from wStart (19u) at the back to wEnd (9u)
        // at the front. Step TOP Y matches the original floor's top Y at
        // that along-position, so marbles in physics (still rolling on the
        // smooth Box collider underneath) appear to land on each step in
        // sequence as the camera sweeps down. The Box collider itself is
        // untouched — render-only change, no version bump.
        const wStart = c.half[0] * 2;     // 19u
        const wEnd = 9;                    // pWidth, matches the segment that follows
        const halfThick = c.half[1];
        const right = new THREE.Vector3(c.axes[0][0], c.axes[0][1], c.axes[0][2]);
        const up = new THREE.Vector3(c.axes[1][0], c.axes[1][1], c.axes[1][2]);
        const dir = new THREE.Vector3(c.axes[2][0], c.axes[2][1], c.axes[2][2]);
        // Horizontal projections of the segment's local axes — used to
        // orient each step so its sides line up with the track's heading
        // (groundDir = along the slope's horizontal footprint, perpHoriz =
        // across the track horizontally). worldUp is the step's vertical.
        const groundDir = new THREE.Vector3(dir.x, 0, dir.z).lengthSq() > 1e-6
          ? new THREE.Vector3(dir.x, 0, dir.z).normalize()
          : new THREE.Vector3(0, 0, 1);
        const perpHoriz = new THREE.Vector3(right.x, 0, right.z).lengthSq() > 1e-6
          ? new THREE.Vector3(right.x, 0, right.z).normalize()
          : new THREE.Vector3(1, 0, 0);
        const worldUp = new THREE.Vector3(0, 1, 0);
        // Quaternion that takes a default-oriented Box (axes aligned with
        // world X/Y/Z) to (perpHoriz/worldUp/groundDir): place each step in
        // local coords (width on X, height on Y, length on Z) and let this
        // rotation carry it into the horn's heading.
        const stepBasis = new THREE.Matrix4().makeBasis(perpHoriz, worldUp, groundDir);
        const stepQuat = new THREE.Quaternion().setFromRotationMatrix(stepBasis);
        // msg 1610 follow-up: the previous render was 6 thin floating slabs
        // — Vlad called them «отдельные блоки» because the corners of one
        // step ended exactly where the next began, with no connecting side
        // material. New approach: each step is a TALL COLUMN extending from
        // its own tread Y all the way DOWN to a shared base. Wider rear
        // columns visually wrap around the narrower front columns, so the
        // exposed strips on the sides (between adjacent steps' widths) plus
        // the visible riser strips above each tread fuse the whole horn
        // into one pyramidal stone mass, instead of disconnected slabs.
        // msg 1645: doubled step count (8 → 16) so each riser is half as tall
        // while the total descent stays the same. Finer stair grain matches
        // a more refined stone-staircase look.
        const N = 16;
        const halfLen = c.half[2];
        // msg 1625: revert step 0 depth redistribution. All N steps get
        // uniform spacing again so the staircase visual matches Vlad's
        // reference image (post-msg-1614 state: pyramidal columns + rails
        // at the slope's natural handrail line). msg 1617's "step 0
        // deeper" requirement is geometrically incompatible with msg
        // 1621's "step 0 height unchanged" + msg 1625's "rails unchanged"
        // — deepening step 0 forces the slope to drop further before the
        // next step's tread, making the riser bigger; lowering step 0's
        // tread Y to compensate then drags the rail's back endpoint down
        // and sinks it into the subsequent steps. Until we have a clear
        // resolution from Vlad on which constraint wins, hold the uniform
        // layout.
        const normalSpacing = (2 * halfLen) / N;
        const horizFactor = Math.sqrt(Math.max(0, 1 - dir.y * dir.y));
        // baseY: a notch below the deepest step's tread, so even the
        // shortest column (step N-1) still has visible vertical mass.
        const baseY = c.center[1] + dir.y * halfLen - up.y * halfThick - 0.5;
        // Plain warm-grey stone — matches the rough-cut staircase reference
        // photos. Per-step shade jitter via material clone so no two steps
        // render identically (rough stone never does).
        const stepStoneMat = new THREE.MeshStandardMaterial({
          color: 0xb5b0a8,
          metalness: 0.05,
          roughness: 0.85,
        });
        // msg 1637: side faces (vertical surfaces, top-to-bottom — risers
        // and lateral walls) get a cooler neutral grey distinct from the
        // warm-grey tread. Stays stone-like, just less beige.
        const sideGreyMat = new THREE.MeshStandardMaterial({
          color: 0x9a9690,
          metalness: 0.05,
          roughness: 0.85,
        });
        const stepLenHoriz = normalSpacing * horizFactor;
        // BoxGeometry face order is [+X, -X, +Y, -Y, +Z, -Z]. Top (+Y) is
        // the tread; the other 4 vertical faces (-Y is hidden inside the
        // pyramid mass) get the side grey.
        const makeStepMaterials = (treadMat: THREE.Material) =>
          [sideGreyMat, sideGreyMat, treadMat, sideGreyMat, sideGreyMat, sideGreyMat];
        for (let i = 0; i < N; i++) {
          const alongCenter = -halfLen + (i + 0.5) * normalSpacing;
          // Vlad msg 1835: step tops must align with the box surface so marbles
          // physically resting on the slope visually rest on the step face.
          // The original `- up * halfThick` placed each step's top face one
          // half-thickness BELOW the box top, leaving marbles floating 1.5 m
          // above the visible tread. The `+ up * halfThick` form puts the step
          // top exactly on the box surface at the step's Z centre.
          const topX = c.center[0] + dir.x * alongCenter + up.x * halfThick;
          const topY = c.center[1] + dir.y * alongCenter + up.y * halfThick;
          const topZ = c.center[2] + dir.z * alongCenter + up.z * halfThick;
          const tCenter = (i + 0.5) / N;
          const stepWidth = wStart - tCenter * (wStart - wEnd);
          const stepHeight = Math.max(0.6, topY - baseY);
          const tinted = stepStoneMat.clone();
          const j = ((i * 31) % 100) / 100 - 0.5;
          tinted.color = new THREE.Color().copy(stepStoneMat.color).offsetHSL(0, 0, j * 0.04);
          const stepGeo = new THREE.BoxGeometry(stepWidth, stepHeight, stepLenHoriz);
          const stepMesh = new THREE.Mesh(stepGeo, makeStepMaterials(tinted));
          stepMesh.quaternion.copy(stepQuat);
          stepMesh.position.set(topX, (topY + baseY) / 2, topZ);
          group.add(stepMesh);
        }
        // msg 1628: BACKWARD landing pad — extends step 0's tread toward the
        // dispenser (negative alongLocal beyond -halfLen) by 2× normalSpacing,
        // so the combined visible tread is 3× a regular step's depth. Sits
        // at step 0's tread Y, step 0's width — no balcony over the next
        // steps, no neighbor shifts.
        {
          // Vlad msg 1866: landing-pad and rail offsets must match the step
          // render's +up*halfThick alignment, otherwise the pad/rail elements
          // sink below the new step top faces.
          const origStep0AlongCenter = -halfLen + normalSpacing * 0.5;
          const step0TopY = c.center[1] + dir.y * origStep0AlongCenter + up.y * halfThick;
          const step0TC = 0.5 / N;
          const step0Width = wStart - step0TC * (wStart - wEnd);
          const padExtra = 2 * normalSpacing;
          const padAlongCenter = -halfLen - padExtra * 0.5;
          const padX = c.center[0] + dir.x * padAlongCenter + up.x * halfThick;
          const padZ = c.center[2] + dir.z * padAlongCenter + up.z * halfThick;
          const padLenHoriz = padExtra * horizFactor;
          const padHeight = step0TopY - baseY;
          const padTread = stepStoneMat.clone();
          const padGeo = new THREE.BoxGeometry(step0Width, padHeight, padLenHoriz);
          const padMesh = new THREE.Mesh(padGeo, makeStepMaterials(padTread));
          padMesh.quaternion.copy(stepQuat);
          padMesh.position.set(padX, (step0TopY + baseY) / 2, padZ);
          group.add(padMesh);
        }
        // msg 1614: side handrails ("перила") running along the outer
        // edges of the staircase, narrowing smoothly in lockstep with the
        // tapering width. Slim cylindrical rails sit railHeight above the
        // slope's centerline at each end and follow a straight line in
        // between (matches Vlad's "плавно сужаться" — smooth, not stepped).
        const railRadius = 0.3;
        const railHeight = 1.4;
        // Vlad msg 2235: the side handrails («поручни») are GOLD.
        const railMat = new THREE.MeshStandardMaterial({
          color: 0xc9a23a,
          metalness: 0.9,
          roughness: 0.3,
        });
        // Prominent gold ball at the rail START (wide/gate end) — the checkered
        // flag stands on it (msg 2235). The far end gets a smaller cap ball.
        const startBallR = railRadius * 2.4;
        const endBallR = railRadius * 1.6;
        for (const side of [-1, +1]) {
          const ends: THREE.Vector3[] = [];
          for (const along of [-halfLen, +halfLen]) {
            const t = (along + halfLen) / (2 * halfLen);
            const widthHere = wStart - t * (wStart - wEnd);
            // Vlad msg 1866: rail endpoints must use the same +up*halfThick
            // alignment as the step tops so the rail rides along the visible
            // step face line, not below it.
            const tX = c.center[0] + dir.x * along + up.x * halfThick;
            const tY = c.center[1] + dir.y * along + up.y * halfThick;
            const tZ = c.center[2] + dir.z * along + up.z * halfThick;
            const railX = tX + side * widthHere * 0.5 * perpHoriz.x + railHeight * worldUp.x;
            const railY = tY + side * widthHere * 0.5 * perpHoriz.y + railHeight * worldUp.y;
            const railZ = tZ + side * widthHere * 0.5 * perpHoriz.z + railHeight * worldUp.z;
            ends.push(new THREE.Vector3(railX, railY, railZ));
          }
          const [a, b] = ends;
          // msg 1992: remember each rail's newel at the -halfLen end (a) — the
          // WIDE landing-edge posts (±9.5) near the gate ("начало перил"). These
          // read as the foreground railing posts in the BETTING_OPEN framing and
          // are the posts Vlad's arrows point to. (+halfLen end b is the narrow
          // far bottom of the descent, off-frame.) buildHornGatewayFlags seats
          // the shrunk gateway flags on them.
          if (hornNewelMounts.length < 2) {
            hornNewelMounts.push({ pos: a.clone(), perp: perpHoriz.clone(), side, ballR: startBallR });
          }
          const railLen = a.distanceTo(b);
          const railGeo = new THREE.CylinderGeometry(railRadius, railRadius, railLen, 12);
          const railMesh = new THREE.Mesh(railGeo, railMat);
          railMesh.position.copy(a.clone().add(b).multiplyScalar(0.5));
          const axis = b.clone().sub(a).normalize();
          railMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis);
          group.add(railMesh);
          // Gold newel ball at each end — the START end (a) is a bigger ball the
          // flag stands on (msg 2235); the far end (b) is a smaller cap.
          const ballStart = new THREE.Mesh(new THREE.SphereGeometry(startBallR, 18, 14), railMat);
          ballStart.position.copy(a);
          group.add(ballStart);
          const ballEnd = new THREE.Mesh(new THREE.SphereGeometry(endBallR, 12, 8), railMat);
          ballEnd.position.copy(b);
          group.add(ballEnd);
        }
        // Stair texture import stays referenced via stairTexture() — kept
        // available on the shelf for when the texture-only horn is the
        // right answer for some future variant.
        void stairTexture;
        continue;
      }
      const baseTex = isWall ? hedgeTex : stoneTex;
      const m = new THREE.MeshStandardMaterial({
        color: 0xffffff,
        map: baseTex.clone(),
        metalness: 0.05,
        roughness: isWall ? 0.95 : 0.95,
        side: THREE.DoubleSide,
      });
      m.map!.wrapS = THREE.RepeatWrapping;
      m.map!.wrapT = THREE.RepeatWrapping;
      // Tile size targets:
      //   - floor: one stone tile every ~6 world units → repeat ≈ half/3
      //   - wall: one hedge tile every ~3 world units along Z (length) and
      //     a single tile vertically (the hedge is the full wall height)
      if (c.kind === "box" && c.half) {
        if (isWall) {
          // For walls: U axis runs along world-Z (the track), V axis runs
          // vertically (world Y). Since BoxGeometry maps texture to faces,
          // we use the LARGER of the two non-tiny extents for U (track
          // length) and ~1 for V (single vertical tile per wall height).
          const along = Math.max(c.half[1], c.half[2]) * 2; // diameter of the long face
          m.map!.repeat.set(Math.max(1, along / 3.0), 1);
        } else {
          m.map!.repeat.set(Math.max(1, c.half[0] / 3), Math.max(1, c.half[2] / 3));
        }
      } else {
        m.map!.repeat.set(1, 1);
      }
      m.map!.needsUpdate = true;
      // msg 2249: alternate the depth bias on consecutive floor segments so the
      // overlapping coplanar treads (see floorZParity above) resolve to a stable
      // winner instead of z-fighting. Offset is tiny (1 unit) — enough to break
      // the tie at the seam without the segment punching in front of the chess
      // pieces / walls that sit on top of it.
      const parity = floorZParity.get(c);
      if (parity !== undefined) {
        m.polygonOffset = true;
        m.polygonOffsetFactor = parity === 1 ? -1 : 0;
        m.polygonOffsetUnits = parity === 1 ? -1 : 0;
      }
      mat = m;
    } else if (c.kind === "tube") {
      mat = glass;
    } else {
      continue; // unknown kind
    }
    addCollider(group, c, mat);
  }

  // msg 1711 / msg 1723: continuous decorative walls along both edges of
  // the track. Walk the centerline by arc length and lay a single line of
  // back-to-back bays per side — no per-collider bays, so seams between
  // facets vanish and the smallest possible bay count covers the whole run.
  //
  // We need: a horn-end distance so we skip the wide entry (the staircase
  // already supplies that mass), a half-width for the offset off the track
  // centerline, and the centerline arc-length parameterisation for placing
  // bays end-to-end.
  {
    const fenceOrbColors = [0xe23a4d, 0x2a6dff, 0x2bc46a];
    const worldUp = new THREE.Vector3(0, 1, 0);

    // Horn length: sum the along-axis length of every floor box whose
    // half[0] >= 9 (the wide horn floor). All such boxes sit at the top of
    // the course, so cumulative arc length up to that point is the distance
    // we need to skip.
    let hornLen = 0;
    let trackHalfWidth = 4.5; // pWidth/2 fallback
    for (const c of course.colliders) {
      if (c.kind !== "box" || !c.half) continue;
      const [hx, hy, hz] = c.half;
      if (hx < hy && hx < hz) continue;
      if (hx >= 9) {
        hornLen += hz * 2;
      } else {
        // Update half-width estimate from a regular floor box.
        trackHalfWidth = Math.max(trackHalfWidth, hx);
      }
    }

    // Build cumulative arc-length table for the centerline polyline.
    const cl = course.centerline;
    if (cl.length >= 2) {
      const cum: number[] = [0];
      for (let i = 1; i < cl.length; i++) {
        const a = cl[i - 1]!;
        const b = cl[i]!;
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const dz = b[2] - a[2];
        cum.push(cum[i - 1]! + Math.sqrt(dx * dx + dy * dy + dz * dz));
      }
      const totalLen = cum[cum.length - 1]!;

      // Sample (position, 3D tangent) at arc length s. Tangent keeps its
      // Y component so walls can tilt with the local slope (msg 1728).
      const sampleAt = (s: number): { p: THREE.Vector3; tan: THREE.Vector3 } => {
        const segPick = (i0: number, i1: number, frac: number) => {
          const a = cl[i0]!;
          const b = cl[i1]!;
          const p = new THREE.Vector3(
            a[0] + (b[0] - a[0]) * frac,
            a[1] + (b[1] - a[1]) * frac,
            a[2] + (b[2] - a[2]) * frac,
          );
          const tan = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
          if (tan.lengthSq() < 1e-9) tan.set(0, 0, 1);
          else tan.normalize();
          return { p, tan };
        };
        if (s <= 0) return segPick(0, 1, 0);
        if (s >= totalLen) return segPick(cl.length - 2, cl.length - 1, 1);
        let i = 1;
        while (i < cum.length && cum[i]! < s) i++;
        const segLen = cum[i]! - cum[i - 1]!;
        const frac = segLen > 0 ? (s - cum[i - 1]!) / segLen : 0;
        return segPick(i - 1, i, frac);
      };

      // Walk from horn-end to end, placing bays of fixed nominal length so
      // every bay is the same size (post spacing reads uniform along the
      // whole run). Snap the final-bay length to absorb the remainder.
      const startS = Math.min(hornLen + 0.5, totalLen);
      const remaining = totalLen - startS;
      if (remaining > 1) {
        const nominalBay = 4.4;
        const nBays = Math.max(1, Math.round(remaining / nominalBay));
        const bayPitch = remaining / nBays;       // center-to-center spacing along the track
        // msg 1766: leave a small gap between adjacent bays so neighbouring
        // bay textures don't overlap and the silhouette reads as a row of
        // distinct fence/hedge segments rather than a continuous smear.
        // msg 2005: adjacent bays were OVERLAPPING at their edges. A fence bay's
        // end pillars + capstones reach ≈0.36 m beyond ±length/2, so its true
        // footprint is length+0.72 — the old 0.35 budget was entirely swallowed
        // by that overhang (net ≈0.37 m overlap). Subtract the overhang AND keep
        // a real visible gap between neighbours.
        const capOverhang = 0.36;
        const bayGap = 0.4; // visible gap between adjacent bays
        const bayLen = Math.max(1.2, bayPitch - 2 * capOverhang - bayGap);
        // msg 1766 + 1814: walls sit ON the track surface with their OUTER
        // face flush with the track edge — no overhang past the edge, no
        // gap inside it. Pillar depth ≈ 0.4 m so the bay centre is
        // 0.20 m inside the edge, putting the outer face exactly at
        // trackHalfWidth. Benches stay just inboard of the wall.
        const wallDepthHalf = 0.20;
        const sideOff = Math.max(0.4, trackHalfWidth - wallDepthHalf);
        const benchDepth = 1.1;
        const benchInsetExtra = 0.25;
        const benchSideOff = Math.max(0.4, sideOff - wallDepthHalf - benchDepth / 2 - benchInsetExtra);

        // msg 2005: a well-mixed hash of a unique (bay#, side) key gives each side
        // a natural ~50/50 fence/hedge mix and makes the two sides differ (no
        // mirror-paired gates, no rigid F/H alternation).
        const bayHash = (k: number): number => {
          let n = k >>> 0;
          n = (n ^ 61) ^ (n >>> 16); n = (n + (n << 3)) >>> 0;
          n = n ^ (n >>> 4); n = (n * 0x27d4eb2d) >>> 0; n = (n ^ (n >>> 15)) >>> 0;
          return n;
        };
        let bayIdx = 0;
        for (let i = 0; i < nBays; i++) {
          const sMid = startS + (i + 0.5) * bayPitch;
          const { p, tan } = sampleAt(sMid);
          // msg 1728: walls tilt with the segment slope. Gram-Schmidt to
          // build a right-handed (T, U, Rleft) basis where:
          //   T = the 3D tangent along the track (with Y slope),
          //   U = worldUp projected perpendicular to T (the wall's local
          //       "up" — tilted from worldUp by exactly the slope angle),
          //   Rleft = T × U (left-of-travel; horizontal when no roll).
          // Position offset uses -side * Rleft so side=+1 lands on the
          // right of travel and side=-1 on the left.
          const dotUT = worldUp.dot(tan);
          const U = new THREE.Vector3().copy(worldUp).sub(tan.clone().multiplyScalar(dotUT));
          if (U.lengthSq() < 1e-9) U.copy(worldUp);
          U.normalize();
          const Rleft = new THREE.Vector3().crossVectors(tan, U).normalize();
          const basis = new THREE.Matrix4().makeBasis(tan, U, Rleft);
          const sharedQuat = new THREE.Quaternion().setFromRotationMatrix(basis);

          for (const side of [+1, -1]) {
            bayIdx++;
            const hash = bayHash((i + 1) * 2 + (side === 1 ? 0 : 1));
            // Vlad msg 2152 «ограждение вдоль трека … чередовались по очереди два
            // вида ограждения»: the two railing kinds (iron fence / boxwood hedge)
            // now ALTERNATE regularly bay-by-bay along the track — reversing the
            // msg-2005 random hash mix. Both flanks switch together (bay i: both
            // fence, bay i+1: both hedge, …) so each stretch reads as one clear
            // kind that alternates as you go down the run. (`hash` still drives the
            // fence orb colour for variety.)
            const isFence = (i & 1) === 0;
            const densityFactor = bayLen < 3 ? 0.6 : bayLen < 5 ? 0.85 : 1;
            const bay = isFence
              ? buildApprovedFenceBay(bayLen, fenceOrbColors[hash % fenceOrbColors.length]!)
              : buildApprovedHedgeBay(bayLen, densityFactor);
            // Bay base sits ON the track surface (msg 1766) — no vertical
            // sinking; a tiny +0.02 lift keeps it from z-fighting the floor.
            bay.position.set(
              p.x - Rleft.x * side * sideOff,
              p.y - Rleft.y * side * sideOff + 0.02,
              p.z - Rleft.z * side * sideOff,
            );
            bay.quaternion.copy(sharedQuat);
            group.add(bay);
          }
        }

        // msg 1735 + msg 1766 + msg 2005: benches scattered along the track via a
        // deterministic hash chain (same layout for everyone in a given race),
        // each sitting on the track surface with its back near the wall and its
        // seat facing the centerline. msg 2005: instead of BOTH sides at every
        // position, place ONE bench per position and ALTERNATE the side.
        const benchPositions = 10;
        let bSeed = 0x9e3779b1;
        const benchHash = () => {
          bSeed = ((bSeed * 2654435769) + 1) >>> 0;
          return bSeed;
        };
        for (let b = 0; b < benchPositions; b++) {
          const t = (benchHash() / 0xffffffff) * 0.92 + 0.04; // 0.04..0.96 along run
          const sMid = startS + t * (totalLen - startS);
          const { p, tan } = sampleAt(sMid);
          const dotUT2 = worldUp.dot(tan);
          const U2 = new THREE.Vector3().copy(worldUp).sub(tan.clone().multiplyScalar(dotUT2));
          if (U2.lengthSq() < 1e-9) U2.copy(worldUp);
          U2.normalize();
          const Rleft2 = new THREE.Vector3().crossVectors(tan, U2).normalize();
          const basis2 = new THREE.Matrix4().makeBasis(tan, U2, Rleft2);
          // Basis (T, U, Rleft) maps bench local +Z to world Rleft (LEFT of
          // travel). Bench's local -Z is the back. So without flip:
          //   - RIGHT-side bench (placed at -Rleft world dir) has back at
          //     -Rleft = away from centerline → correct (facing the track).
          //   - LEFT-side bench (placed at +Rleft world dir) has back at
          //     -Rleft = toward centerline → wrong (facing AWAY from track).
          // msg 2005: one bench per position, alternating sides (b even → right
          // of travel, b odd → left). LEFT-side benches are flipped 180° around U
          // so their back still faces +Rleft (away from the centerline).
          const side = b % 2 === 0 ? 1 : -1;
          const bench = buildApprovedBench();
          bench.position.set(
            p.x - Rleft2.x * side * benchSideOff,
            p.y - Rleft2.y * side * benchSideOff + 0.02,
            p.z - Rleft2.z * side * benchSideOff,
          );
          bench.quaternion.setFromRotationMatrix(basis2);
          if (side === -1) {
            const flip = new THREE.Quaternion().setFromAxisAngle(U2, Math.PI);
            bench.quaternion.premultiply(flip);
          }
          group.add(bench);
        }
      }
    }
  }

  // SP9 #138: the plaza is gone — the v10 sim's own widening horn (19u → 9u
  // over 6 facets) catches every released marble inside its walls and bore
  // at t=0. What remains is the ceremonial gateway: two outward-facing chess
  // flags flanking the horn entrance, rippling per frame.
  const horn = buildHornGatewayFlags(course, hornNewelMounts.length === 2 ? hornNewelMounts : undefined);
  group.add(horn.group);

  // Finish marker: a ring at the final centerline point.
  const end = course.centerline[course.centerline.length - 1];
  if (end) {
    const ring = new THREE.Mesh(
      new THREE.TorusGeometry(2.4, 0.18, 12, 36),
      new THREE.MeshStandardMaterial({ color: 0xffffff, emissive: 0xffffff, emissiveIntensity: 0.4 }),
    );
    ring.position.copy(v(end));
    ring.rotation.x = Math.PI / 2;
    group.add(ring);
  }
  return { group, hornFlutter: horn.flutter };
}

// buildFinalePodium builds the cosmetic finale scenery the finished marbles sort
// into. SP9 evolution: #39 ramp → #42 boxed trough (parallel) → #43 perpendicular
// trough (Vlad msg 1029) → #44 spiral iris funnel (msg 1032) → #45 wire rail
// (msg 1034) → #51 vertical-leg + horizontal-floor (msg 1061) → #54 (Vlad msg
// 1071 — "сделай рельсы как показано красным ... делай загибы рельс
// полукруглыми"): the rail shape is now a DIAGONAL SLIDE from the iris flanks
// going down-and-LEFT, a SEMI-CIRCULAR U-BEND at the LEFT end (the marble
// "rolls down to the end LEFT and there turns around"), a horizontal FLOOR
// running RIGHT where the marbles queue, and a SEMI-CIRCULAR ARCH curling UP
// at the RIGHT end (the lip the winner packs against). Both bends are TRUE
// half-circles (per Vlad's red overlay), not sharp right-angle corners.
// `downDir` is the final centerline tangent (flattened to `flat` here);
// `side = cross(UP, flat)` is the wire's long axis (perpendicular to the
// descent — Vlad's "перпендикулярно треку"). The marbles are driven along
// their troughPath waypoints by the render loop; this function is only the
// surrounding scenery, freed by disposeObject3D. Physics untouched.
// Vlad msg 1807: kept exported in case the podium gets restored, but no
// longer called by the render path. ESLint-disable suppresses the unused
// warning without deleting the geometry recipe (deleting it would lose the
// historical detail comments above).
// @ts-expect-error retained for future re-enable
// eslint-disable-next-line @typescript-eslint/no-unused-vars
function buildFinalePodium(end: Vec3, downDir: Vec3, radius: number, dims: TroughDims): THREE.Group {
  const group = new THREE.Group();
  // `rail` (turquoise neon) is kept for the iris-opening accents — outerRim,
  // innerRim — so the iris funnel still reads as one neon-cyan dish flush with
  // the rest of the cyan-rail course palette.
  const rail = new THREE.MeshStandardMaterial({
    color: 0x3fd0ea,
    metalness: 0.85,
    roughness: 0.25,
    emissive: 0x1d93b4,
    emissiveIntensity: 0.7,
  });
  // `wire` (chrome) replaces the turquoise rail material for the actual
  // PROVOLOCHNYE RAILS + the arch-top bridge that connects them (Vlad msg
  // 1094: «проволочные рельсы можно сделать хромированными, а не бирюзового
  // цвета как сейчас»). High metalness + low roughness reads as polished
  // chrome under the scene's hemisphere + directional lights; the small cool-
  // grey emissive lift keeps the wire visible in shadow zones (no env map is
  // bound, so without the emissive the chrome would go black between specular
  // hits). The decorative iris rims are NOT rails and stay on `rail` above.
  const wire = new THREE.MeshStandardMaterial({
    color: 0xeef2f6,
    metalness: 1.0,
    roughness: 0.12,
    emissive: 0xa8bcc8,
    emissiveIntensity: 0.18,
  });
  const floorMat = new THREE.MeshStandardMaterial({
    color: 0x18323f,
    metalness: 0.4,
    roughness: 0.5,
    transparent: true,
    opacity: 0.55,
    side: THREE.DoubleSide,
  });
  const funnelMat = new THREE.MeshStandardMaterial({
    color: 0x2aa6c4,
    metalness: 0.8,
    roughness: 0.3,
    emissive: 0x176d82,
    emissiveIntensity: 0.5,
    transparent: true,
    opacity: 0.6,
    side: THREE.DoubleSide,
  });
  // (SP9 #54 cleanup): the standalone `up`/`flatHoriz`/`side` scratch vectors
  // are no longer needed here — the LEFT cross-rail U-bend that used `side` is
  // gone (the U is now built into each rail's polyline via wirePath), and the
  // RIGHT arch top that used `up` is also gone (the arch is built into each
  // rail; only the cross-rail arch-top BRIDGE remains, joining the two arch
  // tops which `wirePath` already places at the correct world position).

  // Spiral-aperture funnel (SP9 #44, Vlad sketch msg 1032 — "сам трек должен
  // заканчиваться как показано на рисунке"): the track ends on a flat horizontal
  // PLATEAU ("ровная поверхность"). At the centre of the plateau is a SPIRAL IRIS
  // ("воронка") made of N overlapping blades that twist inward to a central HOLE
  // ("дыра"), like a camera shutter viewed from above. Below the hole a straight
  // SPOUT drops `funnelDrop` units down to the chute start at y = end.y − funnelDrop.
  const mouthR = radius * 3.0; // iris outer radius (where the plateau opens up)
  const neckR = radius * 1.15; // spout bore radius
  const plateauR = mouthR * 1.8; // flat plateau extends past the iris
  const holeR = neckR * 1.15; // central hole the blades wrap around
  const N_BLADES = 9; // spiral aperture blades (Vlad's sketch has ~8–9)
  const SPIRAL_TWIST = Math.PI / 4; // each blade twists ~45° from outer to inner
  const BLADE_W = ((2 * Math.PI) / N_BLADES) * 1.4; // wider than the spacing so neighbours overlap
  const spoutH = dims.funnelDrop; // straight drain from the iris hole down to the chute start

  // Flat plateau ring around the iris (the "ровная поверхность"). RingGeometry sits
  // in the local XY plane; rotate −π/2 about X so its normal points up.
  const plateau = new THREE.Mesh(new THREE.RingGeometry(mouthR, plateauR, 64), floorMat);
  plateau.rotation.x = -Math.PI / 2;
  plateau.position.set(end[0], end[1], end[2]);
  group.add(plateau);

  // Spiral iris: N flat blades in the horizontal plane, each a 4-vertex quad
  // spiralling from the outer mouth radius inward to the central hole. Adjacent
  // blades overlap (BLADE_W > 2π/N) so the iris reads as a continuous swirl.
  // funnelMat is DoubleSide so the blades read from above and below as the
  // marbles drop through.
  for (let i = 0; i < N_BLADES; i++) {
    const a0 = (i * 2 * Math.PI) / N_BLADES;
    const a1 = a0 + BLADE_W;
    const verts = new Float32Array([
      end[0] + mouthR * Math.cos(a0), end[1], end[2] + mouthR * Math.sin(a0),
      end[0] + mouthR * Math.cos(a1), end[1], end[2] + mouthR * Math.sin(a1),
      end[0] + holeR * Math.cos(a1 + SPIRAL_TWIST), end[1], end[2] + holeR * Math.sin(a1 + SPIRAL_TWIST),
      end[0] + holeR * Math.cos(a0 + SPIRAL_TWIST), end[1], end[2] + holeR * Math.sin(a0 + SPIRAL_TWIST),
    ]);
    const idx = new Uint16Array([0, 1, 2, 0, 2, 3]);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.BufferAttribute(verts, 3));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.computeVertexNormals();
    group.add(new THREE.Mesh(geo, funnelMat));
  }

  // Spout: straight cylindrical drain from the iris hole down to the chute start.
  const spout = new THREE.Mesh(new THREE.CylinderGeometry(neckR, neckR, spoutH, 28, 1, true), funnelMat);
  spout.position.set(end[0], end[1] - spoutH / 2, end[2]);
  group.add(spout);

  // Bright outer rim around the plateau edge so the assembly reads crisply over the bloom.
  const outerRim = new THREE.Mesh(new THREE.TorusGeometry(plateauR, 0.08, 8, 48), rail);
  outerRim.rotation.x = Math.PI / 2; // lay flat
  outerRim.position.set(end[0], end[1], end[2]);
  group.add(outerRim);
  // Inner rim around the central hole so the eye locks onto the dropping point.
  const innerRim = new THREE.Mesh(new THREE.TorusGeometry(holeR, 0.06, 8, 32), rail);
  innerRim.rotation.x = Math.PI / 2;
  innerRim.position.set(end[0], end[1], end[2]);
  group.add(innerRim);

  // Wire rails (SP9 #45 → #54, Vlad msgs 1034 → 1071): TWO thin parallel tubes
  // trace the wire polyline. Each rail is a 20-waypoint curve — irisAnchor (at
  // the iris hole rim, end.y) → neckFlank (vertical drop alongside the spout,
  // still at the iris-flank flat-offset) → 18 wirePath waypoints (cradle width
  // ±RAIL_SEP_HALF): centreline neck → diagonal slide down-and-LEFT → 180°
  // U-bend at the LEFT end → horizontal floor → 180° arch curling UP at the
  // RIGHT end. The CatmullRom smooths the aHalf → sHalf taper between
  // neckFlank and the centreline neck into a curved funnel, so the rails
  // visibly emerge from the iris hole, narrow to cradle width along the
  // slide, then carry the marble through the U-turn and back along the floor
  // to the arch lip. `wireRails` returns the wire's OWN centreline geometry
  // — NOT `troughPath` (the marble-centre trajectory, cradleRise(r) higher)
  // — so the rails stay at their true centreline while the marble visibly
  // rides cradled above.
  const rails = wireRails(end, downDir, radius, dims);
  const buildRail = (poly: Vec3[]): THREE.Mesh => {
    const ctrl = poly.map((p) => new THREE.Vector3(p[0], p[1], p[2]));
    const curve = new THREE.CatmullRomCurve3(ctrl);
    // Bumped tube divisions from 96 → 192 so the two semi-circular bends (U on
    // LEFT, arch on RIGHT) render as clean half-circles rather than picking up
    // visible facets at ~30° arc samples × 4 sub-segments each.
    return new THREE.Mesh(new THREE.TubeGeometry(curve, 192, WIRE_R, 12, false), wire);
  };
  group.add(buildRail(rails.near));
  group.add(buildRail(rails.far));

  // Arch-top bridge (SP9 #54 simplification of SP9 #50, Vlad msg 1071): the
  // two rails are joined at their ARCH TOPS into one continuous wire frame.
  // The LEFT end of the SP9 #50 frame used a separate cross-rail U-bend
  // connector because the rails' LEFT terminus was just leftEdge with no
  // built-in U-turn; in #54 the U-bend is BUILT INTO each rail's polyline
  // (the rail itself wraps around the leftmost marble), so no LEFT
  // cross-connector is needed. The RIGHT end still gets a single cross-rail
  // bridge joining the two arch tops, so the arch reads as one piece
  // straddling both rails. `rails.near[19]` and `rails.far[19]` are the LAST
  // waypoint of each rail (= top of the arch at θ=π/2 above the +halfWidth
  // end of the floor).
  const archTopNear = new THREE.Vector3(...rails.near[rails.near.length - 1]);
  const archTopFar = new THREE.Vector3(...rails.far[rails.far.length - 1]);
  const archBridge = new THREE.CatmullRomCurve3([archTopNear, archTopFar]);
  group.add(new THREE.Mesh(new THREE.TubeGeometry(archBridge, 8, WIRE_R, 12, false), wire));
  return group;
}

// A NodeHandle is one dynamic node's renderable mesh plus the rest data the
// per-frame updater needs that the live NodeState channel does not carry: the
// box's rest orientation and half-extents, or a mine's rest radius. The mesh is
// built once from CourseDesc.nodes (the rest pose); updateNodes then drives its
// transform each frame from nodesFrameAt's interpolated a/b/scale/active.
interface NodeHandle {
  kind: string;
  mesh: THREE.Mesh;
  restAxes: [THREE.Vector3, THREE.Vector3, THREE.Vector3]; // box X/Y/Z (right/up/dir)
  restHalf: [number, number, number]; // box half-extents (width, thick, len)
  nubR: number; // mine rest radius (0 for boxes)
  baseEmissive: number; // rest emissiveIntensity, restored when a mine isn't blasting
  runway?: THREE.Mesh; // connector: the static cross-lane runway strip the piece slides over
  runwayOriented?: boolean; // connector: runway aligned to the slide axis on the first frame
}

// buildDescentPark lays a green park along the FULL procedural descent (Vlad
// msg 2027 «доделать парк до конца трека … в конце сделать лужайку куда
// скатываются шары»). The deterministic scene-init park (buildPark) only covers
// the castle/top (z≲16); below that the track winds down into open sky. This
// walks the SHIFTED course centerline and lays a grassy ribbon down each flank,
// scatters low-poly conifers/bushes, and caps the run with a wide finish lawn at
// the trough level where the marbles settle. Per-round (the centerline is
// seed-derived) so it lives in the courseReady block, not at scene-init — it's
// off-camera during betting anyway. DISPLAY-ONLY: never touches physics.
//
// FINISH_DROP mirrors the finale trough (funnelDrop 2.0 + descent 4.0 in the
// courseReady block): the marbles slide into a bowl that far below the last
// centre-line point, so the finish lawn sits there to read as the meadow they
// roll out onto.
const FINISH_DROP = 6.0;
function buildDescentPark(centerline: readonly (readonly [number, number, number])[]): THREE.Group {
  const g = new THREE.Group();
  const cl = centerline;
  const N = cl.length;
  if (N < 3) return g;
  // Deterministic PRNG so the scenery is identical every render of a round.
  let seed = 0x2027 >>> 0;
  const rand = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296;
  // (the lighter `grass` 0x4a7a3a is gone — the red flank was removed in msg 2108
  // and the finish lawn now uses its own `lawnSpot` tone, msg 2156.)
  const grassDk = new THREE.MeshStandardMaterial({ color: 0x3c6b30, roughness: 1, flatShading: true, side: THREE.DoubleSide });
  const trunkMat = new THREE.MeshStandardMaterial({ color: 0x6b4a2e, roughness: 1, flatShading: true });

  // Unit horizontal perpendicular to the track at centre-line index i.
  const perpAt = (i: number): [number, number] => {
    const a = cl[Math.max(0, i - 1)], b = cl[Math.min(N - 1, i + 1)];
    const dx = b[0] - a[0], dz = b[2] - a[2];
    const len = Math.hypot(dx, dz) || 1;
    return [-(dz / len), dx / len];
  };

  // Skip the top horn (z≲16, already covered by the deterministic top park); the
  // track has narrowed to cruise width below it so a fixed inner offset is safe.
  let start = 0;
  while (start < N - 2 && cl[start][2] < 16) start++;

  // Vlad msg 2108/2114: the red flank (side +1, lighter `grass`) is removed and
  // the dark `grassDk` meadow is widened to the FULL width of the green start
  // slab (outer edge ≈ X±95) on BOTH sides → one broad meadow. OUTER 52→94.
  const INNER = 5.5, OUTER = 94, DROP_IN = 1.8, DROP_OUT = 8.0;
  // ground Y at a given perpendicular offset, lerped between inner and outer.
  const groundY = (centerY: number, off: number, wob: number) => {
    const t = (off - INNER) / (OUTER - INNER);
    return centerY - (DROP_IN + t * (DROP_OUT - DROP_IN)) + wob;
  };

  for (const side of [1, -1]) {
    const pos: number[] = [];
    for (let i = start; i < N; i++) {
      const p = cl[i];
      const [px, pz] = perpAt(i);
      const sx = px * side, sz = pz * side;
      const wob = (rand() - 0.5) * 2.0;
      pos.push(p[0] + sx * INNER, p[1] - DROP_IN, p[2] + sz * INNER);
      pos.push(p[0] + sx * OUTER, groundY(p[1], OUTER, wob), p[2] + sz * OUTER);
    }
    const idx: number[] = [];
    const rows = N - start;
    for (let i = 0; i < rows - 1; i++) {
      const a = i * 2, b = i * 2 + 1, c = (i + 1) * 2, d = (i + 1) * 2 + 1;
      idx.push(a, c, b, b, c, d);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const m = new THREE.Mesh(geo, grassDk); // both sides dark green — "красный убрать"
    m.receiveShadow = true;
    g.add(m);
  }

  // Solid wide green UNDERLAY following the whole descent, a few units BELOW the
  // meadow surface and spanning the full width (no track corridor). Vlad msg 2114
  // «разрывов быть не должно»: where the curved, sinking meadow edges diverge from
  // the rectangular start grass (or each other), the camera ray now hits this
  // green backdrop instead of the sky. Hidden under the track + meadow otherwise.
  {
    const UW = OUTER + 12;
    const upos: number[] = [];
    for (let i = Math.max(0, start - 3); i < N; i++) {
      const p = cl[i];
      const [px, pz] = perpAt(i);
      const uy = p[1] - DROP_OUT - 9;
      upos.push(p[0] + px * UW, uy, p[2] + pz * UW);
      upos.push(p[0] - px * UW, uy, p[2] - pz * UW);
    }
    const uidx: number[] = [];
    const urows = upos.length / 6;
    for (let i = 0; i < urows - 1; i++) {
      const a = i * 2, b = i * 2 + 1, c = (i + 1) * 2, d = (i + 1) * 2 + 1;
      uidx.push(a, c, b, b, c, d);
    }
    const ugeo = new THREE.BufferGeometry();
    ugeo.setAttribute("position", new THREE.Float32BufferAttribute(upos, 3));
    ugeo.setIndex(uidx);
    ugeo.computeVertexNormals();
    const um = new THREE.Mesh(ugeo, grassDk);
    um.receiveShadow = true;
    g.add(um);
  }

  const conifer = (x: number, y: number, z: number, s: number) => {
    const tr = new THREE.Mesh(new THREE.CylinderGeometry(0.18 * s, 0.26 * s, 1.4 * s, 6), trunkMat);
    tr.position.set(x, y + 0.7 * s, z); tr.castShadow = true; g.add(tr);
    const fol = new THREE.MeshStandardMaterial({ color: 0x2f6b3a, roughness: 1, flatShading: true });
    fol.color.offsetHSL(0, 0, (rand() - 0.5) * 0.08);
    for (let k = 0; k < 3; k++) {
      const cone = new THREE.Mesh(new THREE.ConeGeometry((1.5 - k * 0.35) * s, 1.6 * s, 7), fol);
      cone.position.set(x, y + (1.5 + k) * s, z); cone.castShadow = true; g.add(cone);
    }
  };
  const bush = (x: number, y: number, z: number, s: number) => {
    const m = new THREE.MeshStandardMaterial({ color: 0x356e35, roughness: 1, flatShading: true });
    m.color.offsetHSL(0, 0, (rand() - 0.5) * 0.1);
    for (let k = 0; k < 2; k++) {
      const b = new THREE.Mesh(new THREE.IcosahedronGeometry((0.7 + rand() * 0.3) * s, 0), m);
      b.position.set(x + (rand() - 0.5) * s, y + 0.4 * s, z + (rand() - 0.5) * s); b.castShadow = true; g.add(b);
    }
  };

  // Scatter conifers + bushes along the ribbon. Vlad msg 2119 «деревьев добавь с
  // левой стороны трека тоже»: the old `side = i%2===0?1:-1` inside an `i+=2` loop
  // made `i` always even → every tree landed on ONE side. Now place on BOTH sides
  // each step (independent offsets), spread across the widened meadow (OUTER 94).
  for (let i = start + 2; i < N - 1; i += 2) {
    const p = cl[i];
    const [px, pz] = perpAt(i);
    for (const side of [1, -1]) {
      if (rand() < 0.22) continue; // light thinning so it isn't a solid wall
      const off = 14 + rand() * 50;
      const x = p[0] + px * side * off, z = p[2] + pz * side * off;
      const y = groundY(p[1], off, 0);
      if (rand() < 0.62) conifer(x, y, z, 1.0 + rand() * 0.6);
      else bush(x, y, z, 0.9 + rand() * 0.7);
    }
  }

  // Lengthwise brook (Vlad msg 2171 «пусть будет вдоль и чуть наискосок трека.
  // И что бы края его не торчали из земли» — REVERSES the msg-2119 transverse
  // crossing): a water channel that runs ALONG the track down one flank of the
  // meadow, drifting outward a touch so it reads slightly DIAGONAL («наискосок»).
  // Built as a FLAT ribbon (not a round tube) whose every vertex rides the real
  // meadow surface recessed a hair below grass — so it has NO round edge poking
  // out of the ground («края не торчали из земли»). Display-only.
  {
    // polygonOffset so the flat water never z-fights the meadow it lies on.
    const waterMat = new THREE.MeshStandardMaterial({ color: 0x2f7fb0, roughness: 0.3, metalness: 0.2, transparent: true, opacity: 0.92, flatShading: true, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
    // Meadow surface Y at centreline-fraction `fi` and lateral offset `lat`,
    // using the SAME linear drop profile (`groundY`) the flank strip is built
    // from — so the ribbon tracks the actual rendered meadow, not a nearest-
    // node guess (the old guess buried half the channel into disconnected
    // patches). +LIFT keeps it a hair proud of the bumpy meadow (the outer
    // edge carries a ±1 `wob`) so it never gets occluded into fragments, while
    // a FLAT ribbon means no round tube edge pokes out of the ground.
    const LIFT = 0.5;
    const meadowYAt = (fi: number, lat: number) => {
      const ia = Math.max(start, Math.min(N - 2, Math.floor(fi)));
      const lf = fi - ia;
      const cy = cl[ia][1] + (cl[ia + 1][1] - cl[ia][1]) * lf;
      const t = Math.min(1, Math.max(0, (Math.abs(lat) - INNER) / (OUTER - INNER)));
      return cy - (DROP_IN + t * (DROP_OUT - DROP_IN)) + LIFT;
    };
    const flank = 1;             // Vlad msg 2184: brook on the LEFT flank (his red sketch)
    const HALF_W = 1.7;          // brook half-width
    const i0 = Math.min(N - 2, Math.max(start + 1, Math.floor(N * 0.08)));
    const i1 = Math.min(N - 1, Math.max(i0 + 6, Math.floor(N * 0.90)));
    const steps = 150;
    const verts: number[] = [];
    const idx: number[] = [];
    for (let s = 0; s <= steps; s++) {
      const f = s / steps;
      const fi = i0 + f * (i1 - i0);
      const ia = Math.max(start, Math.min(N - 2, Math.floor(fi)));
      const lf = fi - ia;
      const cxp = cl[ia][0] + (cl[ia + 1][0] - cl[ia][0]) * lf;
      const czp = cl[ia][2] + (cl[ia + 1][2] - cl[ia][2]) * lf;
      let tx = cl[ia + 1][0] - cl[ia][0], tz = cl[ia + 1][2] - cl[ia][2];
      const tl = Math.hypot(tx, tz) || 1; tx /= tl; tz /= tl;
      const px = -tz, pz = tx;   // horizontal perpendicular to the track tangent
      // lateral offset onto the meadow: a long, pronouncedly WINDING river
      // (two sines for an irregular natural meander, per Vlad msg 2184's red
      // sketch) — base ~34 keeps it on the meadow, never reaching the track/
      // fence line; the channel snakes in and out the whole descent.
      const off = flank * (34 + 15 * Math.sin(f * Math.PI * 4.2) + 6 * Math.sin(f * Math.PI * 7.5 + 1.0));
      for (const sgn of [-1, 1]) {           // left & right bank of the channel
        const lat = off + sgn * HALF_W;
        const vx = cxp + px * lat;
        const vz = czp + pz * lat;
        verts.push(vx, meadowYAt(fi, lat), vz);
      }
    }
    for (let s = 0; s < steps; s++) {
      const a = s * 2, b = s * 2 + 1, c = (s + 1) * 2, d = (s + 1) * 2 + 1;
      idx.push(a, b, c, b, d, c);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute("position", new THREE.Float32BufferAttribute(verts, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    const brook = new THREE.Mesh(geo, waterMat);
    brook.receiveShadow = true; brook.renderOrder = 1;
    g.add(brook);
  }

  // Finish lawn — a wide green clearing at the trough level where the marbles
  // gather, ringed with conifers so the run ends in a meadow, not a void.
  const fin = cl[N - 1];
  const lawnY = fin[1] - FINISH_DROP;
  // Vlad msg 2108: widen the finish lawn to the green's full width too (42→92).
  // Vlad msg 2156 «поменяй цвета травы для этого спота»: the finish lawn gets its
  // OWN fresher, manicured-green tone (distinct from the darker wild meadow) so
  // the spot around the staircase + lineup reads as a tended lawn.
  const lawnSpot = new THREE.MeshStandardMaterial({ color: 0x4f8f3c, roughness: 0.95, flatShading: true, side: THREE.DoubleSide });
  const lawn = new THREE.Mesh(new THREE.CircleGeometry(92, 48), lawnSpot);
  lawn.rotation.x = -Math.PI / 2;
  lawn.position.set(fin[0], lawnY + 0.05, fin[2]);
  lawn.receiveShadow = true;
  g.add(lawn);

  // Short-grass lawn (Vlad msg 2150 + 2156): dress the finish lawn — where the
  // marbles line up — as a tended lawn of LOW grass. msg 2156 «выглядит как будто
  // осколков стекла навтыкали» — the first pass used thin shiny 3-sided cones that
  // read as GLASS SHARDS. This uses FLAT, matte, slightly forward-curved tapered
  // blades clustered into TUFTS: smooth-shaded + non-metallic + moderate green so
  // the bloom pass can't make them glint, wide flat faces (not spikes) so they
  // read as grass from any angle, and a fresher green than the wild meadow.
  // Kept SHORTER than the marbles (radius 0.8). One InstancedMesh; display-only.
  {
    // a flat, tapered, gently forward-curved blade (base at y=0, growing +Y)
    const w0 = 0.075, w1 = 0.05, bh = 0.5, cv = 0.16;
    const bladeGeo = new THREE.BufferGeometry();
    bladeGeo.setAttribute("position", new THREE.Float32BufferAttribute([
      -w0, 0, 0, w0, 0, 0, w1, bh * 0.5, cv * 0.4,
      -w0, 0, 0, w1, bh * 0.5, cv * 0.4, -w1, bh * 0.5, cv * 0.4,
      -w1, bh * 0.5, cv * 0.4, w1, bh * 0.5, cv * 0.4, 0, bh, cv,
    ], 3));
    bladeGeo.computeVertexNormals();
    const bladeMat = new THREE.MeshStandardMaterial({ color: 0x4f8f3c, roughness: 1, metalness: 0, side: THREE.DoubleSide });
    const nTufts = 2600, perTuft = 5, BLADES = nTufts * perTuft;
    const blades = new THREE.InstancedMesh(bladeGeo, bladeMat, BLADES);
    blades.castShadow = false;
    blades.receiveShadow = true;
    const bm = new THREE.Matrix4(), bq = new THREE.Quaternion(), be = new THREE.Euler(), bs = new THREE.Vector3(), bp = new THREE.Vector3(), bc = new THREE.Color();
    let idx = 0;
    for (let t = 0; t < nTufts; t++) {
      const rr = Math.pow(rand(), 0.7) * 90; // centre-biased fill of the r92 lawn
      const aa = rand() * Math.PI * 2;
      const tx = fin[0] + Math.cos(aa) * rr, tz = fin[2] + Math.sin(aa) * rr;
      const tuftL = 0.32 + rand() * 0.1; // a per-tuft base lightness (fresh manicured greens)
      for (let b = 0; b < perTuft; b++) {
        bp.set(tx + (rand() - 0.5) * 0.4, lawnY + 0.05, tz + (rand() - 0.5) * 0.4);
        be.set((rand() - 0.5) * 0.3, rand() * Math.PI * 2, (rand() - 0.5) * 0.3); // splay + random yaw
        bq.setFromEuler(be);
        const hsc = 0.7 + rand() * 0.5; // ~0.35–0.6 tall (< marble)
        bs.set(0.85 + rand() * 0.4, hsc, 0.85 + rand() * 0.4);
        bm.compose(bp, bq, bs);
        blades.setMatrixAt(idx, bm);
        bc.setHSL(0.26 + rand() * 0.05, 0.46 + rand() * 0.12, tuftL + (rand() - 0.5) * 0.05);
        blades.setColorAt(idx, bc);
        idx++;
      }
    }
    blades.instanceMatrix.needsUpdate = true;
    if (blades.instanceColor) blades.instanceColor.needsUpdate = true;
    g.add(blades);
  }
  for (let k = 0; k < 14; k++) {
    const a = (k / 14) * Math.PI * 2 + rand() * 0.5;
    const r = 74 + rand() * 16;
    conifer(fin[0] + Math.cos(a) * r, lawnY, fin[2] + Math.sin(a) * r, 1.2 + rand() * 0.8);
  }
  return g;
}

// makeStairEnv builds a small neutral studio IBL so the staircase's METALLIC
// frame actually reflects (a pure-metal MeshStandardMaterial renders near-black
// without an env). It is assigned PER-MATERIAL (material.envMap) — NOT as
// scene.environment, which would re-light the whole castle/track/park. The PMREM
// generator is disposed immediately; the returned texture is freed in the
// effect cleanup (per-round renderer teardown).
function makeStairEnv(renderer: THREE.WebGLRenderer): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  // RoomEnvironment is a Scene of lit boxes; PMREM only reads it. It was never
  // disposed, so its geometries/materials leaked once per round (the env is
  // rebuilt every [roundId] teardown). Free it after PMREM has sampled it.
  const room = new RoomEnvironment();
  const env = pmrem.fromScene(room, 0.04).texture;
  pmrem.dispose();
  disposeObject3D(room);
  return env;
}

// buildFinishStaircase renders the approved switchback скат (Vlad msgs 2058–2082)
// as the VISIBLE body of the finale descent, in the (side, downDir, up) frame at
// the track end. Mono-stringer central zigzag (metallic), cantilevered open-riser
// treads alternating BLACK/WHITE, a mid-LANDING with a railing on its −side, base
// plate + top lip. Geometry comes from the shared staircaseLayout so the rendered
// steps coincide with the staircasePath the marbles roll down. Built in LOCAL
// coords then yaw-rotated into the track-end frame (matches stairWorld()).
function buildFinishStaircase(end: Vec3, downDir: Vec3, radius: number, dims: StaircaseDims, env: THREE.Texture): THREE.Group {
  const g = new THREE.Group();
  const lay = staircaseLayout(dims);
  const thk = radius * 0.28; // tread thickness
  const sth = radius * 0.34; // stringer beam thickness
  const sW = dims.treadW * 0.34; // stringer width (depth along downDir)
  // Matte treads + a brushed (not mirror) steel frame so the staircase no
  // longer throws specular glare / sharp env reflections (Vlad msg 2166).
  const black = new THREE.MeshStandardMaterial({ color: 0x16161a, roughness: 0.8, metalness: 0.0 });
  const white = new THREE.MeshStandardMaterial({ color: 0xededf0, roughness: 0.8, metalness: 0.0 });
  const steel = new THREE.MeshStandardMaterial({ color: 0xc4c5cb, roughness: 0.68, metalness: 0.55, envMap: env, envMapIntensity: 0.15 });
  const add = (w: number, h: number, d: number, x: number, y: number, z: number, mat: THREE.Material) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
    m.position.set(x, y, z);
    m.castShadow = true;
    m.receiveShadow = true;
    g.add(m);
  };
  for (const st of lay.steps) {
    add(st.run, thk, st.treadW, st.s, st.yRelTop - thk / 2, st.d, st.parity ? white : black); // tread plate
    add(st.run, sth, sW, st.s, st.yRelTop - thk - sth / 2, st.d, steel); // stringer horizontal fold
    add(sth, st.rise + sth, sW, st.s + st.sideSign * st.run / 2, st.yRelTop - thk - sth / 2 - st.rise / 2, st.d, steel); // stringer vertical fold to next step
  }
  // landing: black deck + metallic underframe
  add(lay.landing.halfSide * 2, thk, lay.landing.halfDepth * 2, lay.landing.s, lay.landing.yRel - thk / 2, lay.landing.d, black);
  add(lay.landing.halfSide * 2 * 0.96, sth, lay.landing.halfDepth * 2 * 0.96, lay.landing.s, lay.landing.yRel - thk - sth / 2, lay.landing.d, steel);
  // railing on the −side of the landing (metallic): top handrail + balusters
  const r = lay.rail;
  const dMid = (r.d0 + r.d1) / 2;
  const dLen = r.d1 - r.d0;
  add(sth * 1.3, sth * 1.3, dLen, r.s, r.yRel + r.height, dMid, steel);
  const nB = 5;
  for (let k = 0; k < nB; k++) {
    const dd = r.d0 + dLen * (k / (nB - 1));
    add(sth, r.height, sth, r.s, r.yRel + r.height / 2, dd, steel);
  }
  // top-floor lip (meets the track end) + base plate (lands on the lawn)
  add(lay.topLip.run * 1.4, sth, lay.topLip.treadW, lay.topLip.s, lay.topLip.yRelTop - sth / 2, lay.topLip.d, steel);
  add(dims.gLo * 1.4, thk, dims.treadW * 0.9, lay.base.s, lay.base.yRel - thk / 2, lay.base.d, steel);
  // orient + place into the (side, downDir) frame at the finish point
  g.rotation.y = Math.atan2(downDir[0], downDir[2]);
  g.position.set(end[0], end[1], end[2]);
  return g;
}

// buildFinishPodium renders the gold/silver/bronze stepped podium (Vlad msgs
// 2278-2295) the finished marbles line up on at the foot of the switchback
// staircase. A tall slate plinth carries a BLACK/WHITE CHECKER lid (racing-flag
// motif); the top-3 stand on small metal steps (1st gold highest, 2nd silver,
// 3rd bronze), and the place numbers 8→1 are engraved on the plinth front —
// 1/2/3 in their step's own metal (alpha-masked from the SAME material so the
// colour matches exactly, msg 2292), 4-8 in pale gold. Geometry comes from the
// shared podiumLayout (staircase-LOCAL coords) so the plinth/steps coincide with
// podiumSlots; built local then yaw-rotated into the track-end frame like the
// staircase. envMap (the staircase RoomEnvironment PMREM) makes the metals read.
function buildFinishPodium(
  end: Vec3,
  downDir: Vec3,
  radius: number,
  count: number,
  gap: number,
  sDims: StaircaseDims,
  pod: PodiumDims,
  env: THREE.Texture,
): THREE.Group {
  const g = new THREE.Group();
  const lay = podiumLayout(count, radius, gap, sDims, pod);
  // Satin (not mirror) metal: roughness raised + envMapIntensity dropped so the
  // bright RoomEnvironment panels no longer reflect as a sharp specular hotspot
  // that the bloom pass (threshold 0.82) flares into white star-glints at the
  // low finale camera angle (Vlad msg 2319 «что это за блески?»). Same brushed-
  // metal fix Vlad approved for the staircase frame in msg 2166 — the medals
  // keep their gold/silver/bronze colour + a soft sheen, just no glare.
  const GOLD = new THREE.MeshStandardMaterial({ color: 0xf7c948, metalness: 0.55, roughness: 0.5, emissive: 0x6e5000, emissiveIntensity: 0.35, envMap: env, envMapIntensity: 0.22 });
  const SILVER = new THREE.MeshStandardMaterial({ color: 0xdde4ee, metalness: 0.6, roughness: 0.46, emissive: 0x363c45, emissiveIntensity: 0.3, envMap: env, envMapIntensity: 0.22 });
  const BRONZE = new THREE.MeshStandardMaterial({ color: 0xcb8340, metalness: 0.55, roughness: 0.52, emissive: 0x5a3010, emissiveIntensity: 0.32, envMap: env, envMapIntensity: 0.22 });
  const stepMat = [GOLD, SILVER, BRONZE];
  const slate = new THREE.MeshStandardMaterial({ color: 0x46506a, metalness: 0.25, roughness: 0.55, envMap: env, envMapIntensity: 0.2 });

  // box from a PodiumBox descriptor (local s=x, yRel=y, d=z)
  const addBox = (b: { sCenter: number; sHalf: number; d: number; dHalf: number; yRelBot: number; yRelTop: number }, mat: THREE.Material) => {
    const m = new THREE.Mesh(new THREE.BoxGeometry(b.sHalf * 2, b.yRelTop - b.yRelBot, b.dHalf * 2), mat);
    m.position.set(b.sCenter, (b.yRelBot + b.yRelTop) / 2, b.d);
    m.castShadow = true;
    m.receiveShadow = true;
    g.add(m);
  };

  // plinth body (slate)
  addBox(lay.plinth, slate);

  // checker lid — square-ish black/white cells across the top face
  const lidW = lay.lid.sHalf * 2;
  const lidD = lay.lid.dHalf * 2;
  const cols = Math.max(8, Math.round(lidW / (radius * 0.95)));
  const rows = Math.max(2, Math.round(lidD / (radius * 0.95)));
  const cell = 36;
  const cv = document.createElement("canvas");
  cv.width = cols * cell;
  cv.height = rows * cell;
  const cx = cv.getContext("2d")!;
  for (let y = 0; y < rows; y++)
    for (let x = 0; x < cols; x++) {
      cx.fillStyle = (x + y) % 2 ? "#0c0e14" : "#f2f4f8";
      cx.fillRect(x * cell, y * cell, cell, cell);
    }
  const checkerTex = new THREE.CanvasTexture(cv);
  checkerTex.colorSpace = THREE.SRGBColorSpace;
  checkerTex.anisotropy = 8;
  addBox(lay.lid, new THREE.MeshStandardMaterial({ map: checkerTex, metalness: 0.05, roughness: 0.42 }));

  // top-3 step blocks on the lid (gold/silver/bronze)
  for (const st of lay.steps) {
    const mat = stepMat[st.place - 1] ?? GOLD;
    const m = new THREE.Mesh(new THREE.BoxGeometry(st.sHalf * 2, st.h, lay.lid.dHalf * 2 * 0.92), mat);
    m.position.set(st.s, st.yRelBot + st.h / 2, lay.lid.d);
    m.castShadow = true;
    m.receiveShadow = true;
    g.add(m);
  }

  // engraved place numbers on the plinth front (+downDir) face
  const digitCanvas = (n: number, light: boolean): HTMLCanvasElement => {
    const c = document.createElement("canvas");
    c.width = c.height = 256;
    const x = c.getContext("2d")!;
    if (light) {
      // white digit on black → used as an alphaMap for the metal emblem
      x.fillStyle = "#000";
      x.fillRect(0, 0, 256, 256);
      x.fillStyle = "#fff";
    } else {
      x.clearRect(0, 0, 256, 256);
      x.fillStyle = "#f3d98a"; // pale gold for places 4-8
    }
    x.font = "bold 200px Georgia, serif";
    x.textAlign = "center";
    x.textBaseline = "middle";
    x.fillText(String(n), 128, 140);
    return c;
  };
  const numSize = radius * 1.15;
  for (const num of lay.numbers) {
    let mat: THREE.Material;
    if (num.place <= 3) {
      // emblem from the SAME step metal so the colour matches exactly (msg 2292)
      const src = stepMat[num.place - 1] as THREE.MeshStandardMaterial;
      const tex = new THREE.CanvasTexture(digitCanvas(num.place, true));
      tex.colorSpace = THREE.NoColorSpace;
      const m = src.clone();
      m.alphaMap = tex;
      m.transparent = true;
      m.alphaTest = 0.45;
      mat = m;
    } else {
      const tex = new THREE.CanvasTexture(digitCanvas(num.place, false));
      tex.colorSpace = THREE.SRGBColorSpace;
      mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true });
    }
    const plate = new THREE.Mesh(new THREE.PlaneGeometry(numSize, numSize), mat);
    plate.position.set(num.s, lay.numbersYRel, lay.frontDRel + 0.02);
    g.add(plate);
  }

  g.rotation.y = Math.atan2(downDir[0], downDir[2]);
  g.position.set(end[0], end[1], end[2]);
  return g;
}

// buildNodes turns CourseDesc.nodes (rest geometry) into a group of meshes plus
// the handles updateNodes drives. Each kind gets a distinct emissive material so
// a glance reads the hazard: mine = orange-red sphere (pulses on blast), barrier
// = amber wall (pops in/out), platform = teal panel (slides), seesaw = violet
// board (tilts/bends). Box nodes carry a neon edge outline like the static track.
function buildNodes(course: CourseDesc): { group: THREE.Group; handles: NodeHandle[] } {
  const group = new THREE.Group();
  const handles: NodeHandle[] = [];
  if (!course.nodes) return { group, handles };
  const edgeMat = new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.85 });
  const boxMat = (color: number, emissive: number, intensity: number) =>
    new THREE.MeshStandardMaterial({ color, emissive, emissiveIntensity: intensity, metalness: 0.4, roughness: 0.4 });

  for (const node of course.nodes) {
    const c = node.collider;
    if (node.kind === "mine") {
      if (!c.center || c.r === undefined) continue;
      const base = 0.9;
      const mesh = new THREE.Mesh(
        new THREE.SphereGeometry(c.r, 20, 14),
        new THREE.MeshStandardMaterial({ color: 0xff5a32, emissive: 0xc41e10, emissiveIntensity: base, metalness: 0.3, roughness: 0.5 }),
      );
      mesh.position.copy(v(c.center));
      group.add(mesh);
      handles.push({ kind: "mine", mesh, restAxes: [v([1, 0, 0]), v([0, 1, 0]), v([0, 0, 1])], restHalf: [0, 0, 0], nubR: c.r, baseEmissive: base });
      continue;
    }
    if (node.kind === "connector") {
      // Cross-track chess-piece obstacle (Vlad msg 1994/1999). Rest collider is a
      // sphere {center, r}; the piece SLIDES across the lane each frame (NodeState.a).
      // Render a low-poly chess-piece silhouette (lathe) inscribed in the sphere
      // (height 2r, base on the runway), plus a static cross-lane runway strip in
      // the OPPOSITE colour the piece rides over (Vlad: «дорожка противоположного
      // цвета от фигуры», length = track width). The runway is oriented to the
      // slide axis lazily on the first updateNodes frame.
      if (!c.center || c.r === undefined) continue;
      const r = c.r;
      const prof = (
        [
          [0.0, -1.0], [0.72, -1.0], [0.66, -0.82], [0.34, -0.58], [0.3, -0.1],
          [0.44, 0.22], [0.3, 0.42], [0.5, 0.68], [0.26, 0.9], [0.0, 1.0],
        ] as [number, number][]
      ).map(([px, py]) => new THREE.Vector2(px * r, py * r));
      const pieceGeo = new THREE.LatheGeometry(prof, 20);
      const piece = new THREE.Mesh(
        pieceGeo,
        new THREE.MeshStandardMaterial({ color: 0xf4f0e6, emissive: 0x6b6457, emissiveIntensity: 0.4, metalness: 0.2, roughness: 0.5 }),
      );
      piece.position.copy(v(c.center));
      group.add(piece);
      // runway: opposite (dark) colour, lies flat on the floor (one r below the
      // piece centre), spans the full lane width across the track.
      const LANE_W = 9.0; // == sim pWidth (cruise floor width)
      const runway = new THREE.Mesh(
        new THREE.BoxGeometry(LANE_W, 0.25, r * 2.6),
        new THREE.MeshStandardMaterial({ color: 0x1b1e25, emissive: 0x0a0c10, emissiveIntensity: 0.2, metalness: 0.1, roughness: 0.85 }),
      );
      runway.position.set(c.center[0], c.center[1] - r, c.center[2]);
      group.add(runway);
      handles.push({
        kind: "connector",
        mesh: piece,
        restAxes: [v([1, 0, 0]), v([0, 1, 0]), v([0, 0, 1])],
        restHalf: [0, r, 0],
        nubR: r,
        baseEmissive: 0.4,
        runway,
        runwayOriented: false,
      });
      continue;
    }
    if (!c.half || !c.center || !c.axes) continue; // barrier/platform/seesaw are boxes
    const mat =
      node.kind === "barrier"
        ? boxMat(0xffb300, 0xff8f00, 0.6)
        : node.kind === "platform"
          ? boxMat(0x14b8a6, 0x0d9488, 0.55)
          : boxMat(0x8b5cf6, 0x6d28d9, 0.55); // seesaw
    const geo = new THREE.BoxGeometry(c.half[0] * 2, c.half[1] * 2, c.half[2] * 2);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.copy(v(c.center));
    mesh.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(v(c.axes[0]), v(c.axes[1]), v(c.axes[2])));
    mesh.add(new THREE.LineSegments(new THREE.EdgesGeometry(geo), edgeMat)); // child → inherits transform
    group.add(mesh);
    handles.push({
      kind: node.kind,
      mesh,
      restAxes: [v(c.axes[0]), v(c.axes[1]), v(c.axes[2])],
      restHalf: [c.half[0], c.half[1], c.half[2]],
      nubR: 0,
      baseEmissive: 0,
    });
  }
  return { group, handles };
}

// updateNodes drives each node's transform for one frame from the interpolated
// NodeState channel (kind/a/b/scale/active). It mutates the meshes built by
// buildNodes — no allocation in the hot path beyond a couple of scratch vectors.
const sA = new THREE.Vector3();
const sB = new THREE.Vector3();
const sFwd = new THREE.Vector3();
const sUp = new THREE.Vector3();
const sRight = new THREE.Vector3();
const sBasis = new THREE.Matrix4();
// dy is COURSE_Y_OFFSET: NodeState.a/b arrive in RAW server coords (Y≈+200),
// the same frame as marble Points; the renderer shifts the whole course down by
// COURSE_Y_OFFSET (translateCourse for static geometry, +dy per-frame for marble
// Points). The per-frame node channel is NOT pre-shifted, so we apply the same
// Y-shift here — without it every dynamic node (mine/platform/seesaw/connector)
// floats ~229 units above the track, off-screen. (This is why the v14 chess
// pieces were invisible: built at the shifted rest centre, then yanked back up
// to raw Y every frame — msg 2014/2015.)
function updateNodes(handles: NodeHandle[], states: NodeState[], dy: number) {
  for (let i = 0; i < handles.length; i++) {
    const h = handles[i];
    const s = states[i];
    if (!s) {
      h.mesh.visible = false;
      continue;
    }
    switch (h.kind) {
      case "mine": {
        // a = centre (fixed), scale = current radius (the nub grows as it arms),
        // active = blasting → flare the emissive so the detonation reads.
        h.mesh.visible = true;
        h.mesh.position.set(s.a[0], s.a[1] + dy, s.a[2]);
        h.mesh.scale.setScalar(h.nubR > 0 ? s.scale / h.nubR : 1);
        (h.mesh.material as THREE.MeshStandardMaterial).emissiveIntensity = s.active ? 2.6 : h.baseEmissive;
        break;
      }
      case "barrier": {
        // Pops up (visible) when active, retracts (hidden) when not. a=base,
        // b=top stay put; the box centre is their midpoint.
        h.mesh.visible = s.active;
        h.mesh.position.set((s.a[0] + s.b[0]) * 0.5, (s.a[1] + s.b[1]) * 0.5 + dy, (s.a[2] + s.b[2]) * 0.5);
        break;
      }
      case "platform": {
        // a = the sliding top-surface centre; the box centre sits half its
        // thickness below it along the (fixed) up axis.
        const up = h.restAxes[1];
        const ht = h.restHalf[1];
        h.mesh.visible = true;
        h.mesh.position.set(s.a[0] - up.x * ht, s.a[1] - up.y * ht + dy, s.a[2] - up.z * ht);
        break;
      }
      case "connector": {
        // a = the chess piece's sliding centre; the piece mesh tracks it across
        // the lane. The runway is STATIC — orient it once to the slide axis (b):
        // local X (its LANE_W length) → lateral slide axis, local Z → down-course.
        h.mesh.visible = true;
        h.mesh.position.set(s.a[0], s.a[1] + dy, s.a[2]);
        if (h.runway && !h.runwayOriented) {
          sRight.set(s.b[0], 0, s.b[2]);
          if (sRight.lengthSq() < 1e-9) sRight.set(1, 0, 0);
          sRight.normalize();
          sFwd.set(-sRight.z, 0, sRight.x).normalize(); // horizontal perp = down-course
          sUp.set(0, 1, 0);
          sBasis.makeBasis(sRight, sUp, sFwd);
          h.runway.quaternion.setFromRotationMatrix(sBasis);
          h.runwayOriented = true;
        }
        break;
      }
      default: {
        // seesaw: a = hinge, b = (bending) free end. The board spans hinge→end,
        // pivoting/bending about the fixed right axis. Centre = midpoint; Z axis
        // follows hinge→end; Y = Z×X; X re-orthonormalized as Y×Z. Scale Z so the
        // free end tracks b even as the board bends past its rest length.
        sA.set(s.a[0], s.a[1] + dy, s.a[2]);
        sB.set(s.b[0], s.b[1] + dy, s.b[2]);
        h.mesh.visible = true;
        h.mesh.position.copy(sA).add(sB).multiplyScalar(0.5);
        sFwd.copy(sB).sub(sA);
        const len = sFwd.length() || 1;
        sFwd.multiplyScalar(1 / len);
        sUp.copy(sFwd).cross(h.restAxes[0]).normalize();
        sRight.copy(sUp).cross(sFwd).normalize();
        sBasis.makeBasis(sRight, sUp, sFwd);
        h.mesh.quaternion.setFromRotationMatrix(sBasis);
        const restLen = h.restHalf[2] * 2 || 1;
        h.mesh.scale.set(1, 1, len / restLen);
        break;
      }
    }
  }
}

// ── Magical pre-race countdown (Vlad msg 2245/2256/2257/2262/2265/2267) ───
// A floating numeral hovers in the air in front of the castle gate and counts
// the WHOLE pre-race window down — from 45 at the very start of the round to 0
// EXACTLY when the marbles start racing (Vlad msg 2267: «отсчёт должен
// начинаться с 45»). Real pre-race = BETTING_OPEN (30 s) + BETTING_CLOSED (15 s,
// the ball-dispense/lineup window) = 45 s, so 0 lands as the balls finish
// rolling out and the race begins. The final 5 s (5→1) switch from Royal Gold
// to Arcane Violet (msg 2267). At 0 the magic DISSIPATES — the numeral flares,
// the rune ring expands and fades, the sparkle motes burst outward — leaving
// nothing behind as the race starts (msg 2257). Lifted by the scene's existing
// UnrealBloom pass. Display-only — never gates the sim/timer-driven start.
//
// Timing anchor: the snapshot's authoritative race_starts_in_ms (server-side
// phase-entry + configured durations) is converted to an absolute perf-time
// target the render loop counts down from — immune to the per-round 3D scene
// rebuild that made a client-side phase timer start ~4 s late (msg 2265). The
// server value is self-consistent across the BO→BC handoff (same target), so no
// jump. See raceStartTargetRef + the render-loop block.
const CD_MAX_SHOWN = 45; // clamp ceiling = Betting + BettingClosed (display only)
const CD_VIOLET_AT = 5; // numbers ≤ this render in Arcane Violet
const CD_DISSIPATE_DUR = 0.8;
// Finale dissipation burst length (Vlad msg 2342: «последние 2-3 секунды»). The
// podium marbles + leader crown dissolve over the final FINALE_BURST_DUR seconds
// before the round's scene is replaced.
const FINALE_BURST_DUR = 2.5;

interface CountdownRig {
  group: THREE.Group;
  // Counting phase: secRemaining seconds until the race starts.
  tickCount: (secRemaining: number, camera: THREE.PerspectiveCamera) => void;
  // Dissipation burst at zero: p in [0,1] across CD_DISSIPATE_DUR.
  dissipate: (p: number, camera: THREE.PerspectiveCamera) => void;
  setVisible: (v: boolean) => void;
}

// Colour scheme for the countdown numerals/ring/motes. Normal count is Royal
// Gold; the final 5 seconds switch to Arcane Violet (Vlad msg 2267 — «последние
// 5 секунд можно сделать другим цветом, например фиолетовым»).
interface CdPalette {
  halo: string; // "rgba(r,g,b," prefix — alpha appended per stop
  glow: string;
  c0: string; // numeral fill gradient: top
  c1: string; // …middle
  c2: string; // …bottom
  stroke: string;
  ring: string;
  mote: number;
}
const CD_GOLD: CdPalette = {
  halo: "rgba(255,214,120,",
  glow: "#ffcf6a",
  c0: "#fff6d8",
  c1: "#e9c45a",
  c2: "#a9802a",
  stroke: "#fff6d8",
  ring: "#e9c45a",
  mote: 0xffe9a8,
};
const CD_VIOLET: CdPalette = {
  halo: "rgba(192,132,252,",
  glow: "#a855f7",
  c0: "#f6ecff",
  c1: "#c084fc",
  c2: "#7c2fb0",
  stroke: "#f6ecff",
  ring: "#c084fc",
  mote: 0xe9d5ff,
};

// Numeral on a transparent canvas: soft radial halo + a single soft outer glow
// + a metallic vertical-sheen fill + bright core stroke. Glow is baked here
// (works with or without bloom); the scene bloom then lifts the bright core.
// Mirrors .tmp/countdown.html style A, tuned so it never blows out. Accepts 1-
// or 2-digit strings (font auto-fits) and a palette (gold / final-5 violet).
function countdownDigitTex(ch: string, pal: CdPalette): THREE.CanvasTexture {
  const s = 512;
  const cv = document.createElement("canvas");
  cv.width = cv.height = s;
  const g = cv.getContext("2d");
  if (!g) return new THREE.CanvasTexture(cv); // jsdom / headless: skip drawing
  g.clearRect(0, 0, s, s);
  const halo = g.createRadialGradient(s / 2, s / 2, 20, s / 2, s / 2, s / 2);
  halo.addColorStop(0, pal.halo + "0.34)");
  halo.addColorStop(0.5, pal.halo + "0.10)");
  halo.addColorStop(1, pal.halo + "0)");
  g.fillStyle = halo;
  g.fillRect(0, 0, s, s);
  g.textAlign = "center";
  g.textBaseline = "middle";
  // Auto-fit: single digits get the full 320px; two digits shrink so they fit
  // the canvas width without touching the edges, keeping a consistent weight.
  const fontPx = ch.length >= 2 ? 232 : 320;
  g.font = `bold ${fontPx}px Georgia, "Times New Roman", serif`;
  const cx = s / 2;
  const cy = s / 2 + 8;
  g.shadowColor = pal.glow;
  g.shadowBlur = 26;
  g.fillStyle = pal.glow;
  g.fillText(ch, cx, cy);
  g.shadowBlur = 0;
  const grad = g.createLinearGradient(0, cy - 180, 0, cy + 180);
  grad.addColorStop(0, pal.c0);
  grad.addColorStop(0.5, pal.c1);
  grad.addColorStop(1, pal.c2);
  g.fillStyle = grad;
  g.fillText(ch, cx, cy);
  g.lineWidth = 3;
  g.strokeStyle = pal.stroke;
  g.strokeText(ch, cx, cy);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

// Glowing rune ring drawn additively behind the numeral — two concentric
// circles plus 24 tick glyphs, the "arcane dial" framing the count.
function countdownRingTex(pal: CdPalette): THREE.CanvasTexture {
  const s = 512;
  const cv = document.createElement("canvas");
  cv.width = cv.height = s;
  const g = cv.getContext("2d");
  if (!g) return new THREE.CanvasTexture(cv);
  g.clearRect(0, 0, s, s);
  g.translate(s / 2, s / 2);
  g.shadowColor = pal.glow;
  g.shadowBlur = 22;
  g.strokeStyle = pal.ring;
  g.lineWidth = 6;
  g.beginPath();
  g.arc(0, 0, s * 0.42, 0, Math.PI * 2);
  g.stroke();
  g.lineWidth = 2;
  g.beginPath();
  g.arc(0, 0, s * 0.36, 0, Math.PI * 2);
  g.stroke();
  g.shadowBlur = 14;
  g.strokeStyle = pal.ring;
  for (let i = 0; i < 24; i++) {
    const a = (i / 24) * Math.PI * 2;
    const r1 = s * 0.44;
    const r2 = s * 0.47;
    g.lineWidth = 3;
    g.beginPath();
    g.moveTo(Math.cos(a) * r1, Math.sin(a) * r1);
    g.lineTo(Math.cos(a) * r2, Math.sin(a) * r2);
    g.stroke();
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

// ── Floating leader crown (Vlad msg 2336/2340/2341) ────────────────────────
// A glowing chess-crown emblem — king ♚ or queen ♛, the SAME glyphs as the
// castle gate leaves — floating and bobbing above whoever currently leads the
// race, rendered in the start-countdown Royal-Gold palette (halo + glow +
// metallic-sheen fill + arcane ring + sparkle motes). The king's font finial
// renders as an "X" tofu box, so it's replaced by a clean Greek "+" cross
// (same trick as startCastle.ts emblemTex). Display-only — it tracks the
// leader's RENDER position and never touches the sim / timeline / fairness.
function leaderCrownTex(king: boolean): THREE.CanvasTexture {
  const s = 512;
  const cv = document.createElement("canvas");
  cv.width = cv.height = s;
  const g = cv.getContext("2d");
  if (!g) return new THREE.CanvasTexture(cv); // jsdom / headless: skip drawing
  const pal = CD_GOLD;
  g.clearRect(0, 0, s, s);
  // Soft radial halo (countdown recipe) — kept LIGHT (Vlad msg 2346: the glow
  // was washing out the crown's contours), so it's a faint aura, not a bloom.
  const halo = g.createRadialGradient(s / 2, s / 2, 20, s / 2, s / 2, s / 2);
  halo.addColorStop(0, pal.halo + "0.16)");
  halo.addColorStop(0.5, pal.halo + "0.05)");
  halo.addColorStop(1, pal.halo + "0)");
  g.fillStyle = halo;
  g.fillRect(0, 0, s, s);
  g.textAlign = "center";
  g.textBaseline = "middle";
  const ch = king ? "♚" : "♛";
  const fontPx = Math.round(s * 0.8);
  const cx = s / 2;
  const cy = s / 2 + s * 0.03;
  g.font = `${fontPx}px "Arial Unicode MS","Segoe UI Symbol","DejaVu Sans",sans-serif`;
  // Tight glow pass (blur 30→12, msg 2346) so the edges stay defined.
  g.shadowColor = pal.glow;
  g.shadowBlur = 12;
  g.fillStyle = pal.glow;
  g.fillText(ch, cx, cy);
  g.shadowBlur = 0;
  const grad = g.createLinearGradient(0, cy - fontPx * 0.42, 0, cy + fontPx * 0.42);
  grad.addColorStop(0, pal.c0);
  grad.addColorStop(0.5, pal.c1);
  grad.addColorStop(1, pal.c2);
  g.fillStyle = grad;
  g.fillText(ch, cx, cy);
  // Bright contour stroke — this is what DEFINES the crown's edge, so keep it
  // crisp and a touch heavier now that the diffuse glow is dialled down.
  g.lineWidth = 6;
  g.strokeStyle = pal.stroke;
  g.strokeText(ch, cx, cy);
  if (king) {
    // erase the "X" finial, restore the halo in that band (no transparent
    // hole), then draw a clean Greek "+" cross in its place.
    const ty = cy - fontPx * 0.395;
    const ex = cx - fontPx * 0.15;
    const ey = cy - fontPx * 0.56;
    const ew = fontPx * 0.3;
    const eh = fontPx * 0.25;
    g.clearRect(ex, ey, ew, eh);
    g.save();
    g.beginPath();
    g.rect(ex, ey, ew, eh);
    g.clip();
    g.fillStyle = halo;
    g.fillRect(0, 0, s, s);
    g.restore();
    const a = fontPx * 0.075;
    const tt = fontPx * 0.024;
    g.shadowColor = pal.glow;
    g.shadowBlur = 10;
    g.beginPath();
    g.moveTo(cx - tt, ty - a);
    g.lineTo(cx + tt, ty - a);
    g.lineTo(cx + tt, ty - tt);
    g.lineTo(cx + a, ty - tt);
    g.lineTo(cx + a, ty + tt);
    g.lineTo(cx + tt, ty + tt);
    g.lineTo(cx + tt, ty + a);
    g.lineTo(cx - tt, ty + a);
    g.lineTo(cx - tt, ty + tt);
    g.lineTo(cx - a, ty + tt);
    g.lineTo(cx - a, ty - tt);
    g.lineTo(cx - tt, ty - tt);
    g.closePath();
    const cgrad = g.createLinearGradient(0, ty - a, 0, ty + a);
    cgrad.addColorStop(0, pal.c0);
    cgrad.addColorStop(0.5, pal.c1);
    cgrad.addColorStop(1, pal.c2);
    g.fillStyle = cgrad;
    g.fill();
    g.shadowBlur = 0;
    g.lineWidth = 5;
    g.strokeStyle = pal.stroke;
    g.stroke();
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

interface LeaderCrownRig {
  group: THREE.Group;
  setKing: (king: boolean) => void;
  // Place the crown above `leaderPos` (a marble centre, world coords), sized
  // relative to `marbleRadius`, billboarded to `camera`, bobbing on `t` (sec).
  update: (leaderPos: THREE.Vector3, marbleRadius: number, camera: THREE.PerspectiveCamera, t: number) => void;
  // Finale dissipation burst (Vlad msg 2342): p ∈ [0,1] across the burst; the
  // crown flares + fades, ring expands, motes fly outward.
  dissipate: (p: number, leaderPos: THREE.Vector3, marbleRadius: number, camera: THREE.PerspectiveCamera, t: number) => void;
  setVisible: (v: boolean) => void;
  // Free BOTH crown textures (only the mapped one is reachable by the scene
  // traversal in cleanup; the unused king/queen texture would otherwise leak).
  dispose: () => void;
}

// buildLeaderCrown assembles the billboarded crown rig (crown + arcane ring +
// motes), all HUD-style (depthTest off, high renderOrder) so the leader marker
// is never hidden behind track geometry. Crown size = HALF the preview
// proportion Vlad approved (msg 2340: «уменьши в два раза»): the preview crown
// plane was 2.83× the ball radius, so here it's 1.42×.
function buildLeaderCrown(): LeaderCrownRig {
  const group = new THREE.Group();
  group.visible = false;

  const texKing = leaderCrownTex(true);
  const texQueen = leaderCrownTex(false);
  const crownMat = new THREE.MeshBasicMaterial({
    map: texQueen,
    transparent: true,
    depthWrite: false,
    depthTest: false,
    fog: false,
    blending: THREE.NormalBlending,
  });
  const crownMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), crownMat);
  crownMesh.renderOrder = 30;

  const ringMat = new THREE.MeshBasicMaterial({
    map: countdownRingTex(CD_GOLD),
    transparent: true,
    depthWrite: false,
    depthTest: false,
    fog: false,
    opacity: 0.55,
    blending: THREE.AdditiveBlending,
  });
  const ringMesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), ringMat);
  ringMesh.position.z = -0.02;
  ringMesh.renderOrder = 29;

  group.add(ringMesh);
  group.add(crownMesh);

  // A few sparkle motes (subtler than the countdown's 18) on a golden-angle
  // spiral; deterministic (no Math.random).
  const MOTE_N = 9;
  const motes: { mesh: THREE.Mesh; mat: THREE.MeshBasicMaterial; a: number; orbit: number }[] = [];
  for (let i = 0; i < MOTE_N; i++) {
    const a = i * 2.399963; // golden angle
    const orbit = 0.46 + 0.3 * ((i % MOTE_N) / MOTE_N); // ×crownW
    const mat = new THREE.MeshBasicMaterial({
      color: CD_GOLD.mote,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      depthTest: false,
      fog: false,
      blending: THREE.AdditiveBlending,
    });
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(1, 6, 6), mat);
    mesh.renderOrder = 30;
    group.add(mesh);
    motes.push({ mesh, mat, a, orbit });
  }

  let king = false;
  let texSet = false;
  const setKing = (k: boolean) => {
    if (texSet && king === k) return;
    king = k;
    texSet = true;
    crownMat.map = k ? texKing : texQueen;
    crownMat.needsUpdate = true;
  };

  const setVisible = (v: boolean) => {
    group.visible = v;
  };

  // Smoothed world position so a lead CHANGE glides the crown to the new
  // leader instead of teleporting (and damps any 1-frame leader flicker in a
  // dense pack). Reset implicitly per round — the rig is rebuilt each round.
  const smooth = new THREE.Vector3();
  let inited = false;
  const target = new THREE.Vector3();
  // place() positions + billboards the group above the leader (with bob) and
  // returns the crown width; both update() and dissipate() share it so the
  // burst flares from exactly where the steady crown sat (no jump).
  const place = (leaderPos: THREE.Vector3, marbleRadius: number, camera: THREE.PerspectiveCamera, t: number): number => {
    const crownW = marbleRadius * 1.42;
    target.set(leaderPos.x, leaderPos.y + marbleRadius + crownW * 0.46, leaderPos.z);
    if (!inited) {
      smooth.copy(target);
      inited = true;
    } else {
      smooth.lerp(target, 0.16);
    }
    const bob = Math.sin(t * 1.6) * crownW * 0.07;
    group.position.set(smooth.x, smooth.y + bob, smooth.z);
    group.quaternion.copy(camera.quaternion); // billboard
    return crownW;
  };

  const update = (leaderPos: THREE.Vector3, marbleRadius: number, camera: THREE.PerspectiveCamera, t: number) => {
    const crownW = place(leaderPos, marbleRadius, camera, t);
    group.visible = true;
    crownMat.opacity = 1;
    crownMesh.scale.set(crownW, crownW, 1);
    ringMat.opacity = 0.55;
    ringMesh.scale.set(crownW * 1.18, crownW * 1.18, 1);
    ringMesh.rotation.z = t * 0.25; // slow arcane-dial spin
    const moteR = crownW * 0.05;
    for (let i = 0; i < motes.length; i++) {
      const m = motes[i];
      const ang = m.a + t * 0.6;
      const r = crownW * m.orbit;
      m.mesh.position.set(Math.cos(ang) * r, Math.sin(ang) * r * 0.82, 0.05);
      m.mesh.scale.setScalar(moteR);
      m.mat.opacity = 0.45 + 0.4 * Math.sin(t * 3 + i);
    }
  };

  // dissipate(p) plays the finale burst (Vlad msg 2342) — same shape as the
  // countdown's: the crown flares + fades, the ring expands + fades, the motes
  // fly outward and dim. p ∈ [0,1] across the burst. Stays anchored above the
  // (also-fading) winner.
  const dissipate = (p: number, leaderPos: THREE.Vector3, marbleRadius: number, camera: THREE.PerspectiveCamera, t: number) => {
    const crownW = place(leaderPos, marbleRadius, camera, t);
    const fade = 1 - p;
    group.visible = p < 1;
    crownMat.opacity = fade * fade; // accelerating fade
    crownMesh.scale.set(crownW * (1 + 0.7 * p), crownW * (1 + 0.7 * p), 1);
    ringMat.opacity = 0.55 * fade * fade;
    const ringW = crownW * 1.18 * (1 + 1.8 * p);
    ringMesh.scale.set(ringW, ringW, 1);
    ringMesh.rotation.z = t * 0.25 + p * 1.4; // spins up as it dissolves
    const moteR = crownW * 0.05;
    const out = 1 + 3.2 * p; // motes fly outward
    for (let i = 0; i < motes.length; i++) {
      const m = motes[i];
      const ang = m.a + t * 0.6;
      const r = crownW * m.orbit * out;
      m.mesh.position.set(Math.cos(ang) * r, Math.sin(ang) * r * 0.82, 0.05);
      m.mesh.scale.setScalar(moteR);
      m.mat.opacity = 0.85 * fade;
    }
  };

  const dispose = () => {
    texKing.dispose();
    texQueen.dispose();
  };

  return { group, setKing, update, dissipate, setVisible, dispose };
}

// dissipateMarble fades + flares one podium marble during the finale burst (Vlad
// msg 2342): its material goes transparent and fades out (accelerating), it
// swells slightly and its own skin glows brighter — the same "burst into light"
// read as the countdown numeral. The number-badge child fades along with it.
// p ∈ [0,1]. No reset needed — the scene (and these meshes) rebuild each round.
function dissipateMarble(mesh: THREE.Mesh, p: number): void {
  const fade = (1 - p) * (1 - p);
  const mat = mesh.material as THREE.MeshStandardMaterial;
  if (!mat.transparent) {
    mat.transparent = true;
    mat.needsUpdate = true;
  }
  mat.opacity = fade;
  mat.emissiveIntensity = 0.16 + 1.4 * p;
  mesh.scale.setScalar(1 + 0.3 * p);
  for (const child of mesh.children) {
    const cm = (child as THREE.Sprite).material as THREE.SpriteMaterial | undefined;
    if (cm && typeof cm.opacity === "number") {
      cm.transparent = true;
      cm.opacity = fade;
    }
  }
}

// buildCountdown assembles the billboarded rig at COUNTDOWN_POS (in the air,
// in front of the gate) and returns an update(t, camera) that owns all of the
// timing, the per-digit "materialize" pop, the gentle float, and the dissipate
// burst. Built at scene init with deterministic geometry — no dependency on
// the per-round course fetch (cf. marble-race-exterior skill rule 5).
function buildCountdown(): CountdownRig {
  const group = new THREE.Group();
  group.position.set(0, 2.5, -8); // x centred, lifted into the air, in front of the gate (z=-21)
  group.visible = false;

  const NUM_SIZE = 8;
  const RING_SIZE = 9.6;

  // Numeral textures baked lazily and cached per (number, palette) — ≤45 gold +
  // a handful of violet over a round. Key: "12" (gold) / "3v" (violet).
  const digitTexCache = new Map<string, THREE.CanvasTexture>();
  const digitTex = (s: string, violet: boolean): THREE.CanvasTexture => {
    const key = violet ? s + "v" : s;
    let t = digitTexCache.get(key);
    if (!t) { t = countdownDigitTex(s, violet ? CD_VIOLET : CD_GOLD); digitTexCache.set(key, t); }
    return t;
  };
  const numMat = new THREE.MeshBasicMaterial({
    map: digitTex("45", false),
    transparent: true,
    depthWrite: false,
    fog: false, // magical "portal" element — keep it vivid, never hazed (cf. throne room)
    blending: THREE.NormalBlending,
  });
  const numMesh = new THREE.Mesh(new THREE.PlaneGeometry(NUM_SIZE, NUM_SIZE), numMat);
  numMesh.renderOrder = 12;

  // Two pre-baked rune rings — gold for the normal count, violet for the final 5.
  const ringTexGold = countdownRingTex(CD_GOLD);
  const ringTexViolet = countdownRingTex(CD_VIOLET);
  const ringMat = new THREE.MeshBasicMaterial({
    map: ringTexGold,
    transparent: true,
    depthWrite: false,
    fog: false,
    blending: THREE.AdditiveBlending,
  });
  const ringMesh = new THREE.Mesh(new THREE.PlaneGeometry(RING_SIZE, RING_SIZE), ringMat);
  ringMesh.position.z = -0.05;
  ringMesh.renderOrder = 11;

  group.add(ringMesh);
  group.add(numMesh);

  // Sparkle motes orbiting the numeral; their rest positions are remembered so
  // the dissipate burst can fling them outward along their own radial.
  interface Mote {
    mesh: THREE.Mesh;
    rest: THREE.Vector3;
    mat: THREE.MeshBasicMaterial;
  }
  const motes: Mote[] = [];
  // Deterministic scatter (no Math.random — keeps the rig replay-stable): 18
  // motes on a golden-angle spiral around the numeral.
  const MOTE_N = 18;
  for (let i = 0; i < MOTE_N; i++) {
    const a = i * 2.399963; // golden angle (rad)
    const r = NUM_SIZE * (0.42 + 0.26 * ((i % 5) / 5));
    const rest = new THREE.Vector3(Math.cos(a) * r, Math.sin(a) * r * 0.9, 0.2 + (i % 3) * 0.15);
    const mat = new THREE.MeshBasicMaterial({
      color: CD_GOLD.mote,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      fog: false,
      blending: THREE.AdditiveBlending,
    });
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(0.09 + (i % 4) * 0.03, 7, 7), mat);
    mesh.position.copy(rest);
    mesh.renderOrder = 12;
    group.add(mesh);
    motes.push({ mesh, rest, mat });
  }

  const setVisible = (v: boolean) => {
    group.visible = v;
  };

  // Apply a palette to the whole rig (ring + motes); the numeral texture is set
  // separately per number. Cheap no-op when already on that palette.
  let curViolet: boolean | null = null;
  const applyPalette = (violet: boolean) => {
    if (curViolet === violet) return;
    curViolet = violet;
    ringMat.map = violet ? ringTexViolet : ringTexGold;
    ringMat.needsUpdate = true;
    const c = violet ? CD_VIOLET.mote : CD_GOLD.mote;
    for (const m of motes) m.mat.color.setHex(c);
  };

  // Set the displayed number (+ palette), swapping the cached texture on change.
  const setNumber = (s: string, violet: boolean) => {
    const tex = digitTex(s, violet);
    if (numMat.map !== tex) { numMat.map = tex; numMat.needsUpdate = true; }
  };

  // ── Counting phase: show ceil(secRemaining) (clamped 1…CD_MAX_SHOWN) with a
  // quick "tick" pulse each time the number changes, a slow ring spin, and a
  // gentle vertical bob so the numeral reads as alive/floating for the full
  // count. The final CD_VIOLET_AT seconds render in Arcane Violet (msg 2267).
  const tickCount = (secRemaining: number, camera: THREE.PerspectiveCamera) => {
    group.visible = true;
    group.quaternion.copy(camera.quaternion);
    const shown = Math.max(1, Math.min(CD_MAX_SHOWN, Math.ceil(secRemaining)));
    const violet = shown <= CD_VIOLET_AT;
    applyPalette(violet);
    setNumber(String(shown), violet);
    // sinceChange ∈ [0,1): seconds since this integer first appeared.
    const sinceChange = Math.ceil(secRemaining) - secRemaining;
    const e = Math.max(0, 1 - sinceChange / 0.28);
    const pulse = e * e;
    numMesh.scale.setScalar(1 + 0.16 * pulse);
    numMat.opacity = 1;
    ringMesh.scale.setScalar(1);
    ringMat.opacity = 0.6;
    ringMesh.rotation.z = secRemaining * -0.5; // slow steady spin
    const bob = Math.sin(secRemaining * 1.6) * 0.12;
    numMesh.position.y = bob;
    ringMesh.position.set(0, bob, -0.05);
    for (const m of motes) {
      m.mesh.position.copy(m.rest).add(new THREE.Vector3(0, bob, 0));
      m.mat.opacity = 0.85;
    }
  };

  // ── Dissipation burst at zero (msg 2257): the numeral flares and dissolves,
  // the rune ring expands and fades, the motes burst outward. p ∈ [0,1]. Uses
  // the violet palette — it's the moment right after the final "1".
  const dissipate = (p: number, camera: THREE.PerspectiveCamera) => {
    group.visible = true;
    group.quaternion.copy(camera.quaternion);
    applyPalette(true);
    setNumber("1", true);
    const fade = 1 - p;
    numMesh.position.y = 0;
    numMesh.scale.setScalar(1 + 0.7 * p);
    numMat.opacity = fade * fade; // accelerating fade
    ringMesh.position.set(0, 0, -0.05);
    ringMesh.scale.setScalar(1 + 1.8 * p);
    ringMat.opacity = 0.75 * fade * fade;
    ringMesh.rotation.z = p * 1.4; // spins up as it dissolves
    const out = 1 + 3.2 * p; // motes fly outward
    for (const m of motes) {
      m.mesh.position.copy(m.rest).multiplyScalar(out);
      m.mat.opacity = 0.85 * fade;
    }
  };

  return { group, tickCount, dissipate, setVisible };
}

export function Race3D({ roundId, descriptor, timeline, winner, finishOrder, getVirtualTime, state, raceStartsInMs, roundEndsInMs, onError }: Race3DProps) {
  const mountRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState(false);

  // SP9 leak-fix (Vlad msg 2369 «любые утечки не допустимы на терминале»): the
  // WebGL renderer + post-processing composer live for the COMPONENT's whole
  // lifetime, NOT per round. They're built once in the lifetime effect below
  // (deps []) and stored here; the per-round [roundId] scene effect reuses them
  // through this ref, rebuilding only the scene + camera + course content each
  // round and pointing renderPass.scene/.camera at the new scene. Recreating the
  // renderer every round piled up WebGL2 contexts toward Chrome's ~16/process
  // cap (heap snapshots caught contexts climbing 10→18 over 5 rounds) and
  // retained one scene graph per round → eventual hard browser freeze. One
  // renderer/context for the whole mount = zero per-round GPU-resource growth.
  const glRef = useRef<{
    renderer: THREE.WebGLRenderer;
    composer: EffectComposer;
    renderPass: RenderPass;
    bloom: UnrealBloomPass;
    resize: () => void;
  } | null>(null);

  // Latest props for the long-lived animation loop, avoiding stale closures.
  const timeRef = useRef(timeline);
  const winnerRef = useRef(winner);
  const finishOrderRef = useRef(finishOrder);
  const getTimeRef = useRef(getVirtualTime);
  // SP9 #80.6 Phase A: state ref so the long-lived render loop can branch
  // on pre-race vs racing without remounting. Updated on every render of
  // the React component; read inside the rAF tick.
  const stateRef = useRef(state ?? "RACING");
  const onErrorRef = useRef(onError);
  timeRef.current = timeline;
  winnerRef.current = winner;
  finishOrderRef.current = finishOrder;
  getTimeRef.current = getVirtualTime;
  stateRef.current = state ?? "RACING";
  onErrorRef.current = onError;

  // Vlad msg 2265/2267: anchor the pre-race countdown to an absolute perf-time
  // target derived from the snapshot's authoritative race_starts_in_ms, so the
  // count reaches 0 exactly when the marbles start (45→0). Anchoring here — in a
  // light effect, NOT the heavy [roundId] scene effect — keeps it prompt and
  // immune to the per-round scene-rebuild lag (a client-side phase timer started
  // ~4 s late). Re-anchor only on meaningful drift (>700 ms) so per-snapshot
  // network jitter doesn't make the displayed integer flicker. raceStartTargetRef
  // persists across rounds (component isn't keyed) and is read each frame.
  const raceStartTargetRef = useRef(0);
  useEffect(() => {
    if (typeof raceStartsInMs === "number" && raceStartsInMs > 0) {
      const target = performance.now() + raceStartsInMs;
      if (raceStartTargetRef.current === 0 || Math.abs(target - raceStartTargetRef.current) > 700) {
        raceStartTargetRef.current = target;
      }
    }
  }, [raceStartsInMs]);

  // Vlad msg 2342: anchor the finale dissipation to an absolute perf-time target
  // from round_ends_in_ms (symmetric with the countdown above). The SSE pushes a
  // fresh snapshot on each state change, so SETTLED and ARCHIVED each re-supply
  // this — both point at the SAME wall-clock moment, so the >700 ms drift guard
  // keeps one stable anchor across the SETTLED→ARCHIVED boundary (no jump in the
  // burst). Reset to 0 outside SETTLED/ARCHIVED so a stale target can't fire the
  // burst in the next round (the component/refs persist across rounds).
  const roundEndTargetRef = useRef(0);
  useEffect(() => {
    if (typeof roundEndsInMs === "number" && roundEndsInMs > 0) {
      const target = performance.now() + roundEndsInMs;
      if (roundEndTargetRef.current === 0 || Math.abs(target - roundEndTargetRef.current) > 700) {
        roundEndTargetRef.current = target;
      }
    } else {
      roundEndTargetRef.current = 0;
    }
  }, [roundEndsInMs]);

  const { marble_count } = descriptor;

  // ── Lifetime WebGL context (deps []) — built once, disposed on unmount ──
  // SP9 leak-fix (Vlad msg 2369). The renderer, EffectComposer (RenderPass →
  // bloom → OutputPass), the <canvas>, and the ResizeObserver are owned here for
  // the component's entire life. The per-round scene effect below reuses them
  // via glRef, swapping only renderPass.scene/.camera each round. Declared
  // BEFORE the per-round effect so React runs this setup FIRST on mount (glRef
  // populated before the round effect reads it) and this cleanup LAST on unmount
  // (after the per-round cleanup has already freed the live scene).
  useEffect(() => {
    const host = mountRef.current;
    if (!host) return;

    const renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: "high-performance" });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    // Log the GPU backend once so a misbehaving client (e.g. a Windows box
    // where 3D never appears) can be diagnosed from the console.
    try {
      const gl = renderer.getContext();
      const dbg = gl.getExtension("WEBGL_debug_renderer_info");
      const gpu = dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : "unknown";
      console.info(`[Race3D] WebGL up — GPU: ${gpu}`);
    } catch {
      /* diagnostics only; never fail the render over this */
    }
    // Cinematic tonemap: ACES filmic rolls off the bright emissive marbles and
    // the bloom highlights instead of clipping them to flat white — what sells
    // the glow as light rather than as blown-out paint. The OutputPass at the
    // end does the final tonemap + sRGB, so the renderer itself stays linear.
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.0;
    host.appendChild(renderer.domElement);

    // Post-processing chain: render the scene, add a selective bloom over the
    // bright emissive bits (marbles, finish ring), then tonemap+sRGB on output.
    // RenderPass.scene/.camera start as throwaway placeholders; the per-round
    // effect repoints them at each round's real scene + camera.
    const composer = new EffectComposer(renderer);
    const renderPass = new RenderPass(new THREE.Scene(), new THREE.PerspectiveCamera());
    composer.addPass(renderPass);
    // Softened bloom (Vlad msg 2166): lower strength + higher threshold so the
    // pass only lifts genuinely bright self-lit bits (finish ring) instead of
    // blooming every specular glint and the now-matte marbles into glare.
    const bloom = new UnrealBloomPass(
      new THREE.Vector2(1, 1),
      0.18,
      0.4,
      0.82,
    );
    composer.addPass(bloom);
    composer.addPass(new OutputPass());

    const resize = () => {
      const w = host.clientWidth || 720;
      const h = host.clientHeight || 420;
      renderer.setSize(w, h, false);
      composer.setSize(w, h);
      bloom.setSize(w, h);
      // Reads the CURRENT round's camera (the per-round effect sets
      // renderPass.camera then calls resize()), so a resize always retargets
      // whichever camera is live.
      const cam = renderPass.camera as THREE.PerspectiveCamera;
      cam.aspect = w / h;
      cam.updateProjectionMatrix();
    };
    resize();
    const resizeObs = new ResizeObserver(resize);
    resizeObs.observe(host);

    glRef.current = { renderer, composer, renderPass, bloom, resize };

    return () => {
      resizeObs.disconnect();
      // EffectComposer.dispose() only frees its two internal render targets +
      // copyPass — it does NOT dispose the passes. UnrealBloomPass holds ~11
      // WebGLRenderTargets + 8 materials, so dispose every pass first, then the
      // composer. This now runs ONCE per Race3D lifetime, not once per round.
      for (const pass of composer.passes) {
        (pass as unknown as { dispose?: () => void }).dispose?.();
      }
      composer.dispose();
      renderer.dispose();
      // dispose() frees three's own resources but does NOT release the WebGL
      // context; forceContextLoss() does. With one context for the whole mount,
      // this reclaims it on unmount instead of leaking a context per round.
      renderer.forceContextLoss();
      renderer.domElement.remove();
      glRef.current = null;
    };
  }, []);

  useEffect(() => {
    // Reuse the lifetime renderer/composer/context (built in the effect above);
    // this effect only rebuilds the per-round scene + camera + course content.
    const gl = glRef.current;
    if (!gl) return;
    const { renderer, composer, renderPass } = gl;

    let disposed = false;
    let raf = 0;

    // SP9 #80.6 Phase B (Vlad msg 1236) — canvas unification, full fidelity.
    // The renderer + scene + camera + composer + drum cluster mount
    // SYNCHRONOUSLY so the user sees the real spinning drum with tumbling
    // marbles the moment Race3D appears (during SCHEDULED / BO / BC), instead
    // of the empty black `<div className="race-3d" />` Phase A left during the
    // pre-race fetch window. Course-dependent objects (course mesh, dynamic
    // nodes, finale podium, race marbles, finale paths, podium-physics state,
    // chase-camera infrastructure) are added INSIDE the .then() block as soon
    // as `fetchRoundCourseWhenReady` resolves. A `courseReady` flag gates
    // every course-dependent branch in the render loop, so a frame that fires
    // before the fetch resolves runs the drum show only.
    let courseReady = false;

    const scene = new THREE.Scene();
    // Vlad msg 2027 «небо лучше дневное/утреннее, для лучшего настроения»:
    // swapped the night sky (0x0a0e14) for a bright morning-day blue. The fog
    // shares the colour so the long descent recedes into open sky instead of a
    // black void — which also reads the park as continuing to the horizon.
    const SKY = 0x9fcdee;
    scene.background = new THREE.Color(SKY);
    // Depth fog the colour of the background: the long course outruns the
    // static lights, so without this the far tiers just sit flat. Fading them
    // into the (now sky-coloured) background gives the descent real depth and
    // keeps focus on the pack the camera trails. Far pushed out a touch (120→150)
    // so more of the daytime park down the track stays visible before it hazes.
    scene.fog = new THREE.Fog(SKY, 38, 150);

    // Daytime lighting: hemisphere carries the ambient level (sky-blue from
    // above, warm grassy bounce from below so undersides aren't muddy), a warm
    // morning sun as the key, and a soft sky-blue fill. Brighter + warmer than
    // the old night rig so the marbles and the green park read cheerfully.
    scene.add(new THREE.HemisphereLight(0xdfeeff, 0x6a7350, 1.35));
    const sun = new THREE.DirectionalLight(0xfff3df, 0.95);
    sun.position.set(24, 42, 14);
    scene.add(sun);
    const fill = new THREE.DirectionalLight(0xbcd8ff, 0.4);
    fill.position.set(-12, 20, -10);
    scene.add(fill);

    // SP9 #131 (Vlad msgs 1373 + 1376 + 1381, 2026-05-25): SP9 #125 + #129
    // added a standalone CircleGeometry under the dispense rail; #131 step
    // 1 removed it entirely («не добавлять новые елементы»). Step 2 first
    // recoloured the FIRST procedural glass tube as grass after Vlad's msg
    // 1376 clarified the «полукружность ПОД подиумом» referred to that
    // tube's translucent dome silhouette — but msg 1381 «я понял что
    // полукружность: это первая стеклянная труба процедурального трека —
    // откати эту правку верни стеклянную трубу как она была» reverted it.
    // Net effect for #131: the standalone green disc is gone (step 1 in
    // force); the first containment tube stays cyan glass (step 2 rolled
    // back). buildCourseGroup keeps every tube on the shared `glass`
    // material — see the comment beside its definition. Pure render-side:
    // no collider, physics, or fairness state changes — no version bump.

    // SP9 #80.6 Phase B: drum cluster mounts immediately. The cluster's
    // own group origin sits at world (0, 0, 0) — the LotteryIntro framing
    // (camera at z=20 looking at y=-1.5) is mirrored exactly so the drum
    // reads identically in the unified canvas. Once `courseReady` AND state
    // past pre-race, the render loop hides `drumCluster.group` and switches
    // the camera to the chase rig (Phase C will replace this hard hide with
    // a proper state-machine transition).
    // Vlad msg 1811: drum cluster is GONE. The cluster is still built
    // (cheap; cleanly hides the legacy release-from-cage code path that's
    // entwined with the dispense and bar-lift state machine) but its root
    // group is hidden from the moment of scene creation and never made
    // visible again. Drum-marble meshes are also kept hidden so the player
    // doesn't see the spinning lottery balls — the new flow is castle gates
    // open + marbles roll out through them (msg 1807 stage 2).
    const drumCluster = buildDrumCluster();
    drumCluster.group.visible = false;
    scene.add(drumCluster.group);

    // Vlad msg 1807/1812: start-of-track castle. Scaled up dramatically so
    // the gate fills the visible frame at the start area and the curtain
    // walls + side towers extend off-camera left/right. Gates closed during
    // BETTING_OPEN, swing open at BETTING_CLOSED entry. Full design +
    // materials in docs/design/start_castle.md.
    const startCastle: StartCastle = buildStartCastle();
    // Scale 2.4× so the 7.4-unit gate opening becomes ~17.8 units wide —
    // wider than the 9-unit track and roughly the full visible width at the
    // start when the camera is in DRUM_FOCUS framing. Towers + curtain
    // walls extend well beyond the visible frame to either side.
    const CASTLE_SCALE = 2.4;
    startCastle.group.scale.setScalar(CASTLE_SCALE);
    // Position: gate opening centred on the track axis (x=0), front face of
    // the gatehouse just behind the marble spawn point. Y dropped by 0.5 so
    // the talus base sits below the visible ground plane.
    //
    // Vlad msg 1869 (28-May-2026): «полоса между дверьми по прежнему
    // перекрывает часть шара и подсветкой это не лечиться» — a dark
    // horizontal band at the marble's emergence height. The culprit was
    // the LOWEST iron strap on each gate leaf (startCastle.ts buildLeaf →
    // strapYs[0] = springer · 0.22). World Y of that strap at
    // castle.position.y = −0.5 is +1.14, ≈0.23 above the marble top at
    // gateExit; perspective made the dark iron bar overlap the marble's
    // upper hemisphere.
    //
    // Vlad msg 1870 proposed dropping the whole castle below the sand
    // level. Tried that (castle.position.y = −2.0) but it introduced a
    // NEW horizontal dark band (msg 1877): the visible gap between the
    // sand far edge (Y=−0.19) and the now-lower castle interior floor
    // (Y=−1.95) — a 1.76-unit-tall sliver of dark interior through the
    // open gate, right at the path's start. The fix was worse than the
    // bug, so reverted to the original Y=−0.5 and removed the offending
    // strap at the source (see startCastle.ts buildLeaf → strapYs).
    startCastle.group.position.set(0, -0.5, -16);
    // Rotate 180° so the gate front faces TOWARD the camera (gatehouse
    // local +Z front face becomes world −Z after rotation, looking at the
    // camera which sits at +Z).
    startCastle.group.rotation.y = Math.PI;
    startCastle.setGate(0); // closed at scene init
    scene.add(startCastle.group);

    // Vlad msg 2245/2256/2257: magical pre-race countdown floating in the air in
    // front of the gate. Built at scene init (deterministic), driven by the
    // BETTING_CLOSED clock in the render loop; display-only.
    const countdown = buildCountdown();
    scene.add(countdown.group);

    // Floating leader crown (Vlad msg 2336/2340/2341): king ♚ vs queen ♛ is
    // chosen per round "randomly" — but DETERMINISTICALLY from the round id, so
    // the pick is reproducible/verifiable (and never uses Math.random). It's a
    // display-only marker, so the seed-derived choice has no fairness weight; it
    // just keeps replays consistent. Even hash → queen, odd → king.
    let crownHash = 0;
    for (let i = 0; i < roundId.length; i++) crownHash = (crownHash * 31 + roundId.charCodeAt(i)) >>> 0;
    const crownKing = (crownHash & 1) === 1;
    const leaderCrown = buildLeaderCrown();
    leaderCrown.setKing(crownKing);
    scene.add(leaderCrown.group);

    // Vlad msg 1865: marbles emerging through the open gate had their top
    // half disappear into the pitch-black castle interior. With the open
    // gate the camera sees INTO the castle, but there was no light source
    // inside, so anything behind the marble in screen space rendered as
    // background colour (#0a0e14, near-black). A warm point light placed
    // just inside the gate at gatehouse floor level lifts the interior to
    // a torchlit warm glow, so the marble silhouette reads against a lit
    // background instead of blending into the void.
    // Vlad msg 1865: interior point light only (no backdrop, no box —
    // both were rejected, msg 1894 "ты зачем ворота закрыл стеной" and
    // msg 1908 "не добавлять а убрать"). The dark area inside the gate
    // is whatever sits behind the castle in the scene; figuring out
    // what to REMOVE rather than ADD is the next investigation step.
    {
      const interiorLight = new THREE.PointLight(0xffd2a0, 2.4, 26, 1.4);
      interiorLight.position.set(0, 2.2, -16 - 1.0 * CASTLE_SCALE);
      scene.add(interiorLight);
      (window as unknown as { __r3d_scene?: THREE.Scene }).__r3d_scene = scene;
    }

    // Vlad msg 1820 → 1845 → 1846 → 1852/1857: sand path from castle gate
    // floor to the BACK edge of the first staircase step — with NO porozhek
    // (no visible gap between sand and gate door bottom).
    //
    // The visible "staircase" at race start is a render-only treatment of
    // the first floor box (a tilted box collider, half[0]≥9). With the step
    // render aligned to the box top surface (+up*halfThick), step 0's top
    // face is at raw (Y, Z) = (219.49, 0.41) → shifted (-9.51, 0.41), with
    // Z extent [0, 0.82] and width 19 m.
    //
    // The closed gate doors sit with their bottom edge at world Y = -0.5
    // (castle.position.y = -0.5; door leaf shape y = 0 at the bottom) at
    // world Z ≈ -19.82 (door pivot inside the gatehouse). If sand starts
    // at FAR_Y = -0.55 at FAR_Z = -20.5, by the time it reaches Z=-19.82 it
    // is already at Y ≈ -0.85 — 0.35 m below the door bottom. That visible
    // 0.35 m gap is the «порожек» (msg 1852/1857). FAR_Y is set so the sand
    // surface at the door's Z aligns exactly with the door bottom Y=-0.5.
    // Vlad msg 1899/1912/1915: dark strip across the gate threshold. With
    // gates OPEN (BC/RACING), the camera looks through the arch into the
    // dark castle interior in the thin band where rays just barely miss
    // the sand top and enter the arch hole. The sand mat used to stop at
    // Z=-20.5 with far-Y=-0.19, but the arch bottom is at Y=-0.5 at gate
    // front Z=-21.04 — that 0.54-Z × 0.31-Y wedge in front of the gate
    // exposed the unlit interior. Fix: extend sand mat back to gate front
    // (Z=-21.04) AND add a flat "threshold" section at Y=-0.5 from the
    // gate front to the door Z (-19.82), so the sand surface meets the
    // arch bottom exactly. Beyond Z=-19.82, sand slopes down to step 0.
    const SAND_GATE_FRONT_Z = -21.04; // matches castle gate front face
    const SAND_DOOR_Z = -19.82;       // door pivot — start of slope
    const SAND_THRESHOLD_Y = -0.5;    // matches door bottom / arch bottom
    const SAND_NEAR_Z = 0.0;
    const SAND_NEAR_Y = -9.51;
    {
      const HALF_W = 9.5; // match step 0's tread half-width (full 19 m)
      const matSand = new THREE.MeshStandardMaterial({
        map: makeSandTexture(),
        color: 0xffffff,
        roughness: 0.95,
        metalness: 0.0,
      });
      (matSand.map as THREE.Texture).repeat.set(4, 8);
      const sandGeo = new THREE.BufferGeometry();
      // 6 vertices = 2 quads = 4 triangles. Quad A is the flat threshold
      // under the open gate; quad B is the ramp down to the staircase.
      const vertices = new Float32Array([
        -HALF_W, SAND_THRESHOLD_Y, SAND_GATE_FRONT_Z, // 0 far-left at gate
         HALF_W, SAND_THRESHOLD_Y, SAND_GATE_FRONT_Z, // 1 far-right at gate
         HALF_W, SAND_THRESHOLD_Y, SAND_DOOR_Z,       // 2 mid-right at door
        -HALF_W, SAND_THRESHOLD_Y, SAND_DOOR_Z,       // 3 mid-left at door
         HALF_W, SAND_NEAR_Y,      SAND_NEAR_Z,       // 4 near-right at step
        -HALF_W, SAND_NEAR_Y,      SAND_NEAR_Z,       // 5 near-left at step
      ]);
      const indices = new Uint16Array([
        0, 2, 1, 0, 3, 2, // flat threshold quad
        3, 4, 2, 3, 5, 4, // sloped ramp quad
      ]);
      // V coord scaled by Z span so texture repeats stay proportional.
      const flatV = (SAND_GATE_FRONT_Z - SAND_DOOR_Z) / (SAND_GATE_FRONT_Z - SAND_NEAR_Z);
      const uvs = new Float32Array([
        0, 1,                // 0
        1, 1,                // 1
        1, 1 - flatV,        // 2
        0, 1 - flatV,        // 3
        1, 0,                // 4
        0, 0,                // 5
      ]);
      sandGeo.setAttribute("position", new THREE.BufferAttribute(vertices, 3));
      sandGeo.setAttribute("uv", new THREE.BufferAttribute(uvs, 2));
      sandGeo.setIndex(new THREE.BufferAttribute(indices, 1));
      sandGeo.computeVertexNormals();
      const sandPath = new THREE.Mesh(sandGeo, matSand);
      sandPath.receiveShadow = true;
      scene.add(sandPath);
    }

    // Vlad msg 1997/2003: PARK ZONE — fill the dark void around the start with
    // a schematic low-poly park (trees, bushes, pond, stream→horizon, bridge)
    // flanking the gate approach. Built at SCENE-INIT (not courseReady) so it
    // shows during BETTING_OPEN. World coords (same frame as the castle at
    // (0,-0.5,-16) + the sand path). The descending track channel (|x| ≲ 9.6)
    // is left open; ground tiles the flanks out to the fog (≈horizon).
    {
      let pseed = 20260529 >>> 0;
      const prand = () => (pseed = (pseed * 1664525 + 1013904223) >>> 0) / 4294967296;
      // Track-surface height beside the channel at world z (shifted frame):
      // gate threshold (-0.55 @ z=-21) → step0 top (-10.13 @ z=0) → step15 (-25.4 @ z=12.7) → keep descending.
      // The flanks HUG this so green follows the ramp+staircase instead of floating above a dark pit.
      const groundYAt = (z: number): number => {
        if (z <= -21.04) return -0.55;
        if (z <= 0) return -0.55 + ((z + 21.04) / 21.04) * (-10.13 + 0.55);
        if (z <= 12.7) return -10.13 + (z / 12.7) * (-25.4 + 10.13);
        return -25.4 - 1.168 * (z - 12.7);
      };
      const trunkMat = new THREE.MeshStandardMaterial({ color: 0x6b4a2e, roughness: 1, flatShading: true });
      const waterMat = new THREE.MeshStandardMaterial({ color: 0x2f7fb0, roughness: 0.3, metalness: 0.2, transparent: true, opacity: 0.92, flatShading: true });
      const rockMat = new THREE.MeshStandardMaterial({ color: 0x8b8b86, roughness: 1, flatShading: true });
      const woodMat = new THREE.MeshStandardMaterial({ color: 0x7a5333, roughness: 1, flatShading: true });
      const park = new THREE.Group();

      const makeGround = (x0: number, x1: number, z0: number, z1: number) => {
        const g = new THREE.PlaneGeometry(x1 - x0, z1 - z0, 28, 40);
        g.rotateX(-Math.PI / 2);
        const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
        const pa = g.attributes.position;
        for (let i = 0; i < pa.count; i++) {
          const lx = pa.getX(i), wz = cz + pa.getZ(i);
          // absolute world Y = track-surface height at this z + gentle undulation
          pa.setY(i, groundYAt(wz) + Math.sin(lx * 0.16) * Math.cos(wz * 0.14) * 0.5 + (prand() - 0.5) * 0.3);
        }
        g.computeVertexNormals();
        const m = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0x4a7a3a, roughness: 0.96, flatShading: true }));
        m.position.set(cx, 0, cz); // Y baked into vertices
        m.receiveShadow = true;
        park.add(m);
      };
      // Vlad msg 2114 «разрывов быть не должно»: widened to ±102 and extended to
      // z=30 so the start grass OVERLAPS the start of the now-wide descent meadow
      // (which begins ~z16) — no sky seam between the rectangular start slab and
      // the curved ribbon. Both hug the descent via groundYAt so they stay flush.
      makeGround(-102, -9.6, -38, 30);  // left flank, hugs the descent → fog
      makeGround(9.6, 102, -38, 30);    // right flank, hugs the descent → fog
      // deep valley floor under the steps: green ~7 below the track surface so the
      // narrowing lower steps don't reveal black between their tapered edge and the
      // straight flank lawn (kills the bottom-corner dark slivers).
      {
        const cz = -1, g = new THREE.PlaneGeometry(62, 44, 24, 30);
        g.rotateX(-Math.PI / 2);
        const pa = g.attributes.position;
        for (let i = 0; i < pa.count; i++) { const lx = pa.getX(i), wz = cz + pa.getZ(i); pa.setY(i, groundYAt(wz) - 7 + Math.sin(lx * 0.2) * 0.4); }
        g.computeVertexNormals();
        const floor = new THREE.Mesh(g, new THREE.MeshStandardMaterial({ color: 0x3c6b30, roughness: 1, flatShading: true }));
        floor.position.set(0, 0, cz); floor.receiveShadow = true; park.add(floor);
      }

      // Castle-base apron (Vlad msg 2022 «замаскировать основание … чёрное
      // пространство внизу стены», + msg 2034 «по прежнему видно дыры …
      // просвечивается небо»): the park lawn at the wall's camera-facing front
      // (z≈-10.5) descends to ≈-4.3, leaving a gap under the wall through which
      // the (now day-blue) sky showed. Fill it with a grassy apron on each
      // flank. CRITICAL: the VISIBLE brick facade/tower base bottoms out at
      // world Y=-0.5 (probed via __r3d_scene — the lowest few front-flank wall
      // meshes), NOT the -1.2 of an outlier detail mesh; the first apron top of
      // -1.2 left a ~0.7u sky sliver (msg 2034). Top now -0.2 (just above the
      // -0.5 facade foot → small grass overlap, zero sky gap); front nudged to
      // z=-10.3 (just ahead of the wall) so the grass occludes the gap with no
      // z-fight. Bounded to the flanks (|x|≥9.5, outside the sand-path corridor)
      // and the castle z-depth (back z=-23.2 = castle rear).
      {
        const apronMat = new THREE.MeshStandardMaterial({ color: 0x4a7a3a, roughness: 0.96, flatShading: true });
        const apTop = -0.2, apBot = -9, apFront = -10.3, apBack = -23.2;
        const apH = apTop - apBot, apDz = apFront - apBack, apCy = (apTop + apBot) / 2, apCz = (apFront + apBack) / 2;
        for (const [x0, x1] of [[9.5, 35.5], [-35.5, -9.5]] as [number, number][]) {
          const apron = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, apH, apDz), apronMat);
          apron.position.set((x0 + x1) / 2, apCy, apCz);
          apron.receiveShadow = true;
          park.add(apron);
        }
      }

      for (let i = 0; i < 14; i++) {
        const patch = new THREE.Mesh(new THREE.CircleGeometry(2 + prand() * 3, 8), new THREE.MeshStandardMaterial({ color: i % 2 ? 0x3c6b30 : 0x56863f, roughness: 1, flatShading: true }));
        patch.rotation.x = -Math.PI / 2;
        const sgn = prand() < 0.5 ? -1 : 1;
        const pz = -18 + prand() * 32;
        patch.position.set(sgn * (12 + prand() * 30), groundYAt(pz) + 0.06, pz);
        patch.receiveShadow = true; park.add(patch);
      }

      const pine = (x: number, z: number, s: number) => {
        const gy = groundYAt(z);
        const tr = new THREE.Mesh(new THREE.CylinderGeometry(0.18 * s, 0.26 * s, 1.4 * s, 6), trunkMat);
        tr.position.set(x, gy + 0.7 * s, z); tr.castShadow = true; park.add(tr);
        const fol = new THREE.MeshStandardMaterial({ color: 0x2f6b3a, roughness: 1, flatShading: true });
        fol.color.offsetHSL(0, 0, (prand() - 0.5) * 0.08);
        for (let k = 0; k < 3; k++) {
          const cone = new THREE.Mesh(new THREE.ConeGeometry((1.5 - k * 0.35) * s, 1.6 * s, 7), fol);
          cone.position.set(x, gy + (1.5 + k) * s, z); cone.castShadow = true; park.add(cone);
        }
      };
      const roundTree = (x: number, z: number, s: number) => {
        const gy = groundYAt(z);
        const tr = new THREE.Mesh(new THREE.CylinderGeometry(0.2 * s, 0.28 * s, 1.6 * s, 6), trunkMat);
        tr.position.set(x, gy + 0.8 * s, z); tr.castShadow = true; park.add(tr);
        const fol = new THREE.MeshStandardMaterial({ color: 0x3f7d3f, roughness: 1, flatShading: true });
        fol.color.offsetHSL(0, 0, (prand() - 0.5) * 0.1);
        for (let k = 0; k < 3; k++) {
          const b = new THREE.Mesh(new THREE.IcosahedronGeometry((1.1 - k * 0.15) * s, 0), fol);
          b.position.set(x + (prand() - 0.5) * s, gy + (2.2 + k * 0.7) * s, z + (prand() - 0.5) * s); b.castShadow = true; park.add(b);
        }
      };
      const bush = (x: number, z: number, s: number) => {
        const gy = groundYAt(z);
        const m = new THREE.MeshStandardMaterial({ color: 0x356e35, roughness: 1, flatShading: true });
        m.color.offsetHSL(0, 0, (prand() - 0.5) * 0.1);
        for (let k = 0; k < 3; k++) {
          const b = new THREE.Mesh(new THREE.IcosahedronGeometry((0.6 + prand() * 0.3) * s, 0), m);
          b.position.set(x + (prand() - 0.5) * s, gy + 0.4 * s + prand() * 0.2, z + (prand() - 0.5) * s); b.castShadow = true; park.add(b);
        }
      };
      const rock = (x: number, z: number, s: number) => {
        const r = new THREE.Mesh(new THREE.IcosahedronGeometry(0.5 * s, 0), rockMat);
        r.position.set(x, groundYAt(z) + 0.25 * s, z); r.scale.y = 0.7; r.rotation.set(prand(), prand(), prand()); r.castShadow = true; park.add(r);
      };

      // Trees flanking the gate must sit FORWARD of the castle facade. The castle
      // world box (probed live via __r3d_scene) is x∈[-35.5,35.0], z∈[-23.2,-10.5];
      // any tree with z < -10.5 inside that x-span is swallowed by the curtain
      // wall / towers (Vlad msg 2018 «стена перекрывает деревья рядом с ней» —
      // the left pine's crown was clipped by the wall and the right tree's
      // foliage hidden behind it). The four near-castle spots are pulled forward
      // to z≈-7/-6 so they read as a tree-lined approach IN FRONT of the gate,
      // never behind the wall. The rest already sit at z≥-6, clear of the facade.
      const treeSpots: [number, number, number, number][] = [
        [-15, -7, 1.2, 0], [-22, -6, 1.0, 1], [-13, 4, 1.1, 0], [-38, -9, 1.3, 1], [-18, 10, 1.1, 0],
        [16, -7, 1.2, 1], [13, -4, 1.0, 0], [24, 2, 1.15, 1], [15, 8, 1.05, 0], [30, -6, 1.3, 0], [20, 12, 1.2, 1],
      ];
      for (const [x, z, s, t] of treeSpots) (t ? roundTree : pine)(x, z, s);
      for (let i = 0; i < 20; i++) { const sgn = prand() < 0.5 ? -1 : 1; const z = -18 + prand() * 32; bush(sgn * (11 + prand() * 24), z, 0.8 + prand() * 0.6); }
      for (let i = 0; i < 14; i++) { const sgn = prand() < 0.5 ? -1 : 1; const z = -18 + prand() * 32; rock(sgn * (10 + prand() * 26), z, 0.7 + prand() * 0.8); }

      // pond on the left flank, seated on the sloping ground
      const PONDZ = -6, pondY = groundYAt(PONDZ);
      const pond = new THREE.Mesh(new THREE.CircleGeometry(5, 24), waterMat);
      pond.rotation.x = -Math.PI / 2; pond.position.set(-26, pondY + 0.06, PONDZ); pond.scale.set(1.3, 1, 0.95); park.add(pond);
      for (let i = 0; i < 16; i++) { const a = (i / 16) * 6.283; rock(-26 + Math.cos(a) * 6.6, PONDZ + Math.sin(a) * 4.8, 0.5); }

      // stream: winds OUT of the pond and runs off to the far left → the horizon/fog (msg 2003)
      const streamPts: THREE.Vector3[] = [];
      for (let i = 0; i <= 30; i++) {
        const t = i / 30;
        streamPts.push(new THREE.Vector3(-26 - t * 64, pondY + 0.06 - t * 1.2, PONDZ + Math.sin(t * 7) * 4.0));
      }
      const streamCurve = new THREE.CatmullRomCurve3(streamPts);
      park.add(new THREE.Mesh(new THREE.TubeGeometry(streamCurve, 110, 0.95, 8, false), waterMat));

      // arched plank bridge over the stream near the pond
      const bMid = streamCurve.getPoint(0.12); const bTan = streamCurve.getTangent(0.12);
      const bridge = new THREE.Group();
      const archCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(-2.6, 0, 0), new THREE.Vector3(-1.3, 0.9, 0), new THREE.Vector3(0, 1.25, 0), new THREE.Vector3(1.3, 0.9, 0), new THREE.Vector3(2.6, 0, 0),
      ]);
      for (let i = 0; i <= 12; i++) { const p = archCurve.getPoint(i / 12); const plank = new THREE.Mesh(new THREE.BoxGeometry(0.45, 0.14, 2.2), woodMat); plank.position.copy(p); plank.castShadow = true; bridge.add(plank); }
      for (const sx of [-1, 1]) for (let i = 0; i <= 8; i++) { const p = archCurve.getPoint(i / 8); const post = new THREE.Mesh(new THREE.BoxGeometry(0.1, 0.5, 0.1), woodMat); post.position.set(p.x, p.y + 0.4, sx * 1.05); bridge.add(post); }
      bridge.position.copy(bMid); bridge.position.y = bMid.y + 0.22; bridge.rotation.y = Math.atan2(bTan.x, bTan.z) + Math.PI / 2; park.add(bridge);

      scene.add(park);
    }

    // Vlad msg 1807/1813: marble emergence path. Each marble's dispense
    // polyline starts hidden BEHIND the castle gate, exits forward through
    // the open gate, then ramps down + spreads laterally to its assigned
    // slot at (slotX, SLOT_Y, RAIL_Z). pathLength × DISPENSE_SPEED gives
    // the per-marble traversal duration (the same way the legacy drum
    // dispense was timed), so the existing sampleDispense + raceStart
    // bookkeeping doesn't need to change.
    const CASTLE_GATE_FLOOR_Y = -0.5 + 0.05; // castle pos y + ground offset
    const CASTLE_GATE_Z = -16 - 2.1 * CASTLE_SCALE; // gate front face world z
    const CASTLE_INTERIOR_Z = CASTLE_GATE_Z - 4.0; // spawn this far behind
    // Race spawn positions captured once the course is loaded — see
    // courseReady block. Vlad msg 1821: marbles must roll out onto the
    // FIRST STEP (the race's actual start position) and race from there,
    // so the dispense end = the simulator's spawn[i], not the legacy slot.
    let raceSpawns: Vec3[] | null = null;
    // Vlad msg 1900: Race marble i starts at course.spawns[perm[i]] when
    // RandomizeSpawns is on. The drum dispense uses the ball's slotIndex
    // to pick which spawn slot to land at. To match dispense end with
    // race start, ball #i's slotIndex must = perm[i] so the ball lands
    // at raceSpawns[perm[i]] = where race marble i begins. Captured in
    // the courseReady block once the API responds with spawn_perm.
    let spawnPerm: number[] | null = null;
    // Sand-path Y-vs-Z piecewise function (set above when the sand mesh is
    // built). Flat threshold at Y=SAND_THRESHOLD_Y from gate front to door Z,
    // then linear ramp down to the staircase. The dispense polyline samples
    // this so marbles glide ALONG the carpet from gate to first step.
    const sandSurface = {
      gateFrontZ: SAND_GATE_FRONT_Z,
      doorZ: SAND_DOOR_Z,
      thresholdY: SAND_THRESHOLD_Y,
      nearZ: SAND_NEAR_Z,
      nearY: SAND_NEAR_Y,
    };
    function makeCastleDispenseTrack(slotIndex: number, marbleCount: number): DispenseTrack {
      const sx = slotX(slotIndex, marbleCount);
      // When the course uses RandomizeSpawns, raceSpawns[i] holds
      // canonical spawn lattice positions (X = -6..+6 in order), but
      // the simulator routes race marble i to raceSpawns[perm[i]]. The
      // drum ball passed in here is ball #slotIndex (drumScene.ts now
      // anchors slotIndex to ball index — msg 1878 fix), so to land it
      // at race marble #slotIndex's actual start, look up
      // raceSpawns[perm[slotIndex]]. Without spawnPerm, identity is
      // implied. Vlad msg 1900.
      const raceSlot = spawnPerm ? (spawnPerm[slotIndex] ?? slotIndex) : slotIndex;
      // The slot terminal is a race-marble CENTRE (rests at surface +
      // marbleRadius). raceSpawns is the simulator's start lattice; the
      // legacy fallback uses the drum SLOT_Y centre.
      const slotCenter: Vec3 = raceSpawns && raceSpawns[raceSlot]
        ? raceSpawns[raceSlot]
        : [sx, SLOT_Y, RAIL_Z];
      const sandYAt = (z: number): number => {
        const { doorZ, thresholdY, nearZ, nearY } = sandSurface;
        if (z <= doorZ) return thresholdY; // flat threshold at gate
        if (z >= nearZ) return nearY;
        const t = (z - doorZ) / (nearZ - doorZ);
        return thresholdY + (nearY - thresholdY) * t;
      };
      // 4-point SURFACE-CONTACT polyline: spawn-inside → gate-exit →
      // mid-on-sand → slot. Each point is where the ball TOUCHES the ground;
      // the render loop lifts the ball centre by its CURRENT radius every
      // frame. Vlad msg 2033 — the dispensed ball starts at the small drum
      // size and grows to the full race size as it rolls out of the gate
      // («увеличивать их до гоночного размера ... как будто шар приближается»);
      // a surface path keeps it resting on the carpet/step at every size and
      // lands its centre exactly on the race spawn at u=1 (seamless handoff to
      // the race marble — no teleport, no float). slotCenter → surface by
      // subtracting marbleRadius (the race radius captured in courseReady).
      const spawn: Vec3 = [0, CASTLE_GATE_FLOOR_Y, CASTLE_INTERIOR_Z];
      const gateExitZ = CASTLE_GATE_Z + 0.4;
      const gateExit: Vec3 = [0, sandYAt(gateExitZ), gateExitZ];
      const midZ = (gateExitZ + slotCenter[2]) * 0.5;
      const mid: Vec3 = [sx * 0.6, sandYAt(midZ), midZ];
      const slotSurface: Vec3 = [slotCenter[0], slotCenter[1] - marbleRadius, slotCenter[2]];
      const poly: Vec3[] = [spawn, gateExit, mid, slotSurface];
      const length = pathLength(poly);
      return {
        poly,
        length,
        durationMs: (length / DISPENSE_SPEED) * 1000,
      };
    }

    // Drum balls — separate sphere meshes sized by the DRUM's own
    // MARBLE_RADIUS (0.55, fits 8 on one row inside the bore), distinct
    // from the race marbles which use course.radius (~0.8). Both arrays can
    // be alive in the scene simultaneously while courseReady=false; once
    // courseReady=true AND past pre-race, the drum meshes hide and the race
    // marbles take over.
    const drumBalls = seedBalls(marble_count);
    const drumMeshes: THREE.Mesh[] = [];
    for (let i = 0; i < marble_count; i++) {
      const skin = flagTexture(i + 1);
      const mesh = new THREE.Mesh(
        new THREE.SphereGeometry(DRUM_MARBLE_RADIUS, 22, 16),
        // Matte drum/dispense ball — same de-glare treatment as the race
        // marbles (Vlad msg 2166): no metalness, high roughness, low emissive.
        new THREE.MeshStandardMaterial({
          map: skin,
          metalness: 0.0,
          roughness: 0.85,
          emissive: new THREE.Color(0xffffff),
          emissiveMap: skin,
          emissiveIntensity: 0.16,
        }),
      );
      scene.add(mesh);
      drumMeshes.push(mesh);
    }
    // Previous CENTRE per drum ball, for no-slip roll during the gate
    // dispense (Vlad msg 2165 — balls must visibly ROLL out, not slide).
    // Null until the ball is mid-dispense; reset to null when parked so a
    // re-release starts the roll integration fresh.
    const drumPrevPos: (THREE.Vector3 | null)[] = drumMeshes.map(() => null);

    // Per-drum-ball dispense-track state (released balls). Same shape as
    // LotteryIntro: null until release, then a precomputed polyline + arc
    // length so the render loop can sample at constant DISPENSE_SPEED.
    const dispense: (DispenseTrack | null)[] = Array.from(
      { length: marble_count },
      () => null,
    );

    // Release-sequence bookkeeping (same as LotteryIntro).
    let releaseStartMs = 0;
    const inRelease = () => releaseStartMs > 0;
    let raceStartMs = 0;
    // Countdown dissipation latch (Vlad msg 2267): perf-time the burst began
    // (when secToRace crossed 0 = race start). 0 while counting; re-armed each
    // round when the target re-anchors into the future.
    let cdBurstMs = 0;

    // Camera starts in DRUM-FOCUS framing — same numbers LotteryIntro uses
    // (camera at (0,0,20), look at (0,-1.5,0), fov=50) so the BC scene reads
    // identically in the unified canvas. SP9 #80.6 Phase C: each frame the
    // cameraStateMachine picks one of {DRUM_FOCUS, RELEASE_PAN, START_ENSEMBLE,
    // LEAD_TRACK, FINALE_PODIUM} from observable inputs and produces a target
    // frame; this useEffect's render loop lerps current→target with the
    // FSM-supplied effective-lerp envelope (snappy at state entry, smooth
    // tracking thereafter). The two complex states (LEAD_TRACK chase rig,
    // FINALE_PODIUM trough/orbit) compute their targets inline below because
    // they read render-closure state (progressTrack, finaleGeom, etc.).
    const camera = new THREE.PerspectiveCamera(50, 1, 0.1, 1000);
    camera.position.set(0, 0, 20);
    const lookTarget = new THREE.Vector3(0, -1.5, 0);
    camera.lookAt(lookTarget);
    (window as unknown as { __r3d_camera?: THREE.PerspectiveCamera }).__r3d_camera = camera;
    const cameraSM: CameraSM = newCameraSM("DRUM_FOCUS");
    const camTarget = newCameraFrame();
    // First-frame snap: a mid-race join (state=RACING with t already past
    // ENSEMBLE_DURATION_S, or SETTLED/ARCHIVED replay) starts with camera at
    // the drum framing but needs to immediately show the chase/finale rig the
    // rest of the round saw. On the very first frame after target computation,
    // copy target → camera/lookTarget directly instead of lerping; flip this
    // false from then on.
    let cameraFirstFrame = true;

    // Point the lifetime composer's RenderPass at THIS round's scene + camera
    // (the renderer/composer/bloom/canvas were built once in the lifetime effect
    // above and persist across rounds). Then resize() so the freshly-built
    // camera picks up the host's current aspect — resize() reads renderPass.camera,
    // which we just set. Overwriting renderPass.scene/.camera each round drops the
    // previous round's references so the old scene is GC'd after disposeObject3D.
    renderPass.scene = scene;
    renderPass.camera = camera;
    gl.resize();

    // ── Course-dependent state, populated inside the .then() block ────────
    // All of these read as "off" (null / empty / 0) until the course fetch
    // resolves and `courseReady` flips true. The render loop checks
    // courseReady before touching any of them.
    let marbles: THREE.Mesh[] = [];
    let marbleRadius = MARBLE_RADIUS;
    let nodeHandles: NodeHandle[] = [];
    // SP9 #138 (Vlad msg 1455): horn-gateway chess flags ripple per frame.
    // No-op until the course fetch resolves and buildCourseGroup returns the
    // real callback; pre-race frames just see an idle gateway.
    let hornFlutter: (tSec: number) => void = () => {};
    let finalePaths: Vec3[][] = [];
    let finalePathLengths: number[] = [];
    // `framing` is the FINALE_PODIUM camera's frame-independent extents,
    // precomputed ONCE when finaleGeom is built (it's a pure function of the
    // per-round finish geometry). The render loop then only adds the
    // aspect/fov-dependent distance each frame — no per-frame array spread /
    // centroid loop (that allocation was GC pressure during the finale descent,
    // Vlad msg 2323 #4 «лаги … когда шары выстраиваются на подиуме»).
    let finaleGeom:
      | {
          end: Vec3;
          downDir: Vec3;
          entry: Vec3;
          lip: Vec3;
          slots: Vec3[];
          framing: { aimX: number; aimY: number; aimZ: number; flatX: number; flatZ: number; halfW: number; halfH: number };
        }
      | null = null;
    // PMREM env for the finish staircase's metallic frame (per-material, freed in cleanup).
    let stairEnvTex: THREE.Texture | null = null;
    let progressTrack: ReturnType<typeof buildProgressTrack> | null = null;
    let pathS: number[] = [];
    let prevPos: (THREE.Vector3 | null)[] = [];
    // Race-camera scratch + once-only constants (hoisted so the render loop
    // can reference them whether or not courseReady has flipped yet).
    const visible: THREE.Vector3[] = [];
    const liveSep: THREE.Vector3[] = [];
    const ROLL_UP = new THREE.Vector3(0, 1, 0);
    const disp = new THREE.Vector3();
    const rollAxis = new THREE.Vector3();
    const FINALE_SPEED = 0.32;
    const FINALE_EASE = 0.18;
    const FUNNEL_FRUSTUM_MAX_DIST = 40;
    const FUNNEL_LEADER_FALLBACK_DIST = 14;
    const funnelFrustum = new THREE.Frustum();
    const funnelFrustumMat = new THREE.Matrix4();
    const funnelPt = new THREE.Vector3();
    const PODIUM_GAP = 0;
    let phaseBLatched = false;
    // Last lead arc-length the chase rig used, fed back as progHint so the rig
    // can reject a one-frame projection spike at bends (Vlad msg 2334 residual
    // jitter). Per-round closure ⇒ resets to -1 each new round automatically.
    let leadProgSmooth = -1;
    // (SP9 #80.6 Phase C, 2026-05-24 — replaces START_WIDE_HOLD_END_S /
    // TOPDOWN_* / chaseHandoffMs. The ad-hoc t-thresholds + single 500 ms
    // handoff are now in cameraStateMachine.ts as explicit states with
    // per-state targets and a unified SNAP envelope.)

    // ── Course-fetch + scene attachment ──────────────────────────────────
    // The drum cluster is already mounted (above) and the render loop is
    // about to start (below). When the course geometry publishes, add the
    // course mesh / dynamic nodes / race marbles / finale podium scenery
    // to the SAME scene the drum lives in, populate the course-dependent
    // state vars hoisted above, and flip `courseReady = true`. Until then
    // the render loop runs only the drum show; after, it branches each
    // tick on `courseReady && !drumOwnsFrame` (defined below) to pick the
    // race-playback path.
    fetchRoundCourseWhenReady(roundId, () => disposed)
      .then((rawCourse) => {
        if (disposed) return;
        // SP9 #110.1: translate the entire course payload into the
        // drum-scene visible band so the BC framing shows the upcoming
        // track. Downstream consumers (buildCourseGroup, buildNodes,
        // buildFinalePodium, buildProgressTrack, finaleGeom, troughPath)
        // all operate on the translated coords and stay in one consistent
        // world frame; the playback timeline samples (pts[i]) get the same
        // Y shift just before being written to marbles[i].position below.
        const course = translateCourse(rawCourse, COURSE_Y_OFFSET);
        // Vlad msg 1821: expose the course's spawn positions to the castle
        // dispense so each marble's roll-out ends at the simulator's race
        // start — no teleport from "lineup slot" to "first step" at RACING.
        raceSpawns = course.spawns;
        // course.spawn_perm is the seed-derived Fisher-Yates permutation
        // for RandomizeSpawns-enabled courses (v13+). When present, the
        // dispense uses it to land ball i at raceSpawns[perm[i]] = where
        // the simulator places race marble i. When absent (older
        // courses with RandomizeSpawns=false), identity is implied and
        // dispense/race both use slot i. Vlad msg 1900.
        spawnPerm =
          (course as { spawn_perm?: number[] | null }).spawn_perm ?? null;
        const courseBuild = buildCourseGroup(course);
        scene.add(courseBuild.group);
        // Vlad msg 2027: green park down the FULL descent + a finish lawn,
        // following this round's seed-derived centerline (see buildDescentPark).
        scene.add(buildDescentPark(course.centerline));
        hornFlutter = courseBuild.hornFlutter;
        const { group: nodeGroup, handles } = buildNodes(course);
        scene.add(nodeGroup);
        nodeHandles = handles;

        // Flag-skinned marble spheres sized by the course's own radius.
        marbleRadius = course.radius || MARBLE_RADIUS;
        for (let i = 0; i < marble_count; i++) {
          const skin = flagTexture(i + 1);
          // Matte, non-metallic skin (Vlad msg 2166 — «убери glare and
          // reflections»): metalness 0 + high roughness kills the sharp
          // specular hotspot the directional sun used to burn onto the glossy
          // ball, and the lower emissive keeps the flag colours readable
          // without the bloom-amplified glow.
          const mat = new THREE.MeshStandardMaterial({
            map: skin,
            metalness: 0.0,
            roughness: 0.85,
            emissive: new THREE.Color(0xffffff),
            emissiveMap: skin,
            emissiveIntensity: 0.16,
          });
          const mesh = new THREE.Mesh(new THREE.SphereGeometry(marbleRadius, 24, 16), mat);
          mesh.add(makeNumberBadge(i + 1, marbleRadius));
          // Race marbles are invisible until the race owns them (state past
          // pre-race + timeline has a point). Drum balls fill the pre-race
          // show until then.
          mesh.visible = false;
          scene.add(mesh);
          marbles.push(mesh);
        }

        // Finale: the VISIBLE switchback STAIRCASE скат (Vlad msgs 2058–2082).
        // Finished marbles roll smoothly down it (налево→направо) and line up on
        // the lawn in finishing order. Display-only presentation of Outcome.Finish
        // (staircasePath/staircaseSlots route by slotIndexForId) — zero fairness
        // impact; it is the visible BODY of the SP9 #42→#54 descent whose iris/wire
        // trough was removed from the scene (msg 1807). Marbles ease along the path
        // straight to their lawn slot — NO podium-collision physics (the rails/walls
        // it modelled no longer exist); the render loop drives each marble with
        // sampleAlongPath to its terminal slot.
        const lastIdx = course.centerline.length - 1;
        const endPt = (course.centerline[lastIdx] ?? null) as Vec3 | null;
        if (endPt) {
          const prevPt = (course.centerline[lastIdx - 1] ?? endPt) as Vec3;
          let cdx = endPt[0] - prevPt[0];
          let cdz = endPt[2] - prevPt[2];
          const clen = Math.hypot(cdx, cdz) || 1;
          cdx /= clen;
          cdz /= clen;
          const downDir: Vec3 = [cdx, 0, cdz];
          // Finish PODIUM (Vlad msgs 2278-2295): the staircase now lands on a
          // raised, checker-topped podium where the marbles line up by place and
          // the top-3 stand on gold/silver/bronze steps. The staircase drop is
          // SHRUNK by the podium's (plinth+lid) height so its foot lands on the
          // LID TOP (the flat places then rest at lid+radius from staircaseSlots,
          // and only the top-3 are lifted by their step). The true lawn stays at
          // end.y − FINISH_DROP; the plinth bridges it up to the lid.
          // Vlad msg 2086: 4 steps/flight + steep descent so the foot ends compact.
          const POD: PodiumDims = {
            plinthH: marbleRadius * 2.0,
            lidH: marbleRadius * 0.22,
            stepB: marbleRadius * 0.35, // halved per msg 2286 (small steps)
            stepS: marbleRadius * 0.72,
            stepG: marbleRadius * 1.12,
          };
          const stairDims: StaircaseDims = {
            drop: FINISH_DROP - POD.plinthH - POD.lidH, // foot lands on the lid top
            nUp: 4,
            nLo: 4,
            gUp: marbleRadius * 1.25,
            gLo: marbleRadius * 1.4,
            treadW: marbleRadius * 4.0,
            depthUp: marbleRadius * 2.4,
            depthLo: marbleRadius * 2.4 + marbleRadius * 4.0 * 0.95,
            railH: marbleRadius * 2.2,
          };
          for (let p = 0; p < marble_count; p++) {
            const fp = podiumPath(endPt, downDir, marble_count, marbleRadius, PODIUM_GAP, p, stairDims, POD);
            finalePaths.push(fp);
            finalePathLengths.push(pathLength(fp));
          }
          // Visible staircase body + the podium it lands on. Metallic frames via a
          // PER-MATERIAL envMap (NOT scene.environment — that would re-light the
          // whole castle/track/park).
          stairEnvTex = stairEnvTex ?? makeStairEnv(renderer);
          scene.add(buildFinishStaircase(endPt, downDir, marbleRadius, stairDims, stairEnvTex));
          scene.add(buildFinishPodium(endPt, downDir, marbleRadius, marble_count, PODIUM_GAP, stairDims, POD, stairEnvTex));
          // Camera framing: span the upper-left landing → the podium lineup
          // (winner). FINALE_PODIUM auto-fits to these slots, so the raised podium
          // reframes the shot for free.
          const lay = staircaseLayout(stairDims);
          const slots = podiumSlots(endPt, downDir, marble_count, marbleRadius, PODIUM_GAP, stairDims, POD);
          const entry = stairWorld(endPt, downDir, lay.landing.s, lay.landing.d, lay.landing.yRel);
          const lip = slots[0];
          // Precompute the FINALE_PODIUM framing extents over the whole finish
          // (podium slots + staircase top `entry` + track-end), once per round.
          {
            let fx = downDir[0], fz = downDir[2];
            const fl = Math.hypot(fx, fz) || 1;
            fx /= fl; fz /= fl;
            const sideX = fz, sideZ = -fx; // horizontal ⊥ track
            const framePts: Vec3[] = [...slots, entry, endPt];
            let cx = 0, cy = 0, cz = 0;
            for (const p of framePts) { cx += p[0]; cy += p[1]; cz += p[2]; }
            const m = framePts.length;
            cx /= m; cy /= m; cz /= m;
            let sHalf = 0, minY = Infinity, maxY = -Infinity;
            for (const p of framePts) {
              const d = Math.abs((p[0] - cx) * sideX + (p[2] - cz) * sideZ);
              if (d > sHalf) sHalf = d;
              if (p[1] < minY) minY = p[1];
              if (p[1] > maxY) maxY = p[1];
            }
            finaleGeom = {
              end: endPt, downDir, entry, lip, slots,
              framing: {
                aimX: cx, aimY: cy, aimZ: cz, flatX: fx, flatZ: fz,
                halfW: sHalf + marbleRadius + 4,
                halfH: (maxY - minY) / 2 + 5,
              },
            };
          }
        }

        // Dynamic camera: a top-down/angled-chase blend driven by cameraRig.ts.
        progressTrack = buildProgressTrack(course.centerline);
        // Per-marble previous position (rolling) + path-progress (finale) +
        // podium-physics state — sized to the race-marble array.
        prevPos = marbles.map(() => null);
        pathS = marbles.map(() => 0);

        // Course-dependent setup is complete; the render loop now branches
        // on courseReady=true for the race path and finale podium physics.
        courseReady = true;
      })
      .catch((err) => {
        // SP9 #80.6 Phase A: a disposed-during-retry race is expected when a
        // pre-race round is replaced before geometry publishes — that path
        // throws our own "Race3D unmounted before course resolved" sentinel
        // and is not a renderer failure, so it must not trip the 2D fallback
        // for the rest of the session. Everything else (true network error,
        // non-404 status, WebGL ctor blow-up) IS a real failure: log it for
        // diagnosis and notify the parent so the 2D lane view takes over.
        if (disposed) return;
        console.error("[Race3D] failed, falling back to 2D:", err);
        setError(true);
        onErrorRef.current?.();
      });

    // ── Unified render loop ──────────────────────────────────────────────
    // Mounts SYNCHRONOUSLY (alongside the drum cluster) so the first frame
    // shows the spinning drum the moment Race3D appears. Each tick:
    //   1. Always advances the drum spin + drum physics + release sequence
    //      while `drumOwnsFrame` is true (pre-race state, OR RACING but
    //      courseReady=false because the fetch hasn't resolved yet).
    //   2. Once `courseReady` AND state past pre-race: hides the drum
    //      cluster + drum meshes, runs the race playback (timeline points,
    //      podium physics, chase camera) — the exact code the original
    //      Race3D ran inside its single `.then()` body.
    // Camera starts in drum-focus framing (camera@(0,0,20), look@(0,-1.5,0));
    // a per-mode lerp factor is multiplied by a smoothstep during the
    // first ~500 ms after the chase rig takes over so the handoff swings
    // rather than snaps (Phase C will replace this with a proper state
    // machine).
    let lastFrameMs = performance.now();
    const render = () => {
      if (disposed) return;
      const nowMs = performance.now();
      // Clamp dt: a long frame (tab backgrounded, GC pause) can let a fast
      // marble tunnel through a neighbour; cap at 33 ms (~30 fps) so the
      // collision sweep always resolves within one step's overlap budget.
      const dt = Math.min(0.033, (nowMs - lastFrameMs) / 1000);
      lastFrameMs = nowMs;
      const curState = stateRef.current;
      const inPreRace = PRE_RACE_STATES.has(curState);

      // Vlad msg 1807: castle gates closed during BETTING_OPEN, open once
      // BETTING_CLOSED entered. The animation easing in StartCastle.tick
      // takes ≈ 1.5 s to fully swing open.
      if (curState === "BETTING_OPEN") {
        startCastle.setGateTarget(0);
      } else {
        startCastle.setGateTarget(1);
      }
      startCastle.tick(dt);
      // The drum scene owns the frame either while we're in pre-race, OR
      // while we're nominally past it but the course hasn't published yet
      // (the BC→RACING handoff lands in the 404 retry window for every
      // fresh round; without this the user would see a frozen drum or a
      // blank scene). Once courseReady flips, the next frame in
      // RACING/SETTLED/ARCHIVED hides the drum cluster and hands the
      // camera off to the chase rig.
      const drumOwnsFrame = inPreRace || !courseReady;

      // Stamp raceStartMs on the FIRST frame we observe RACING regardless
      // of which branch runs this tick. The race branch needs it for the
      // free-fall offset; the camera FSM (Phase C) needs it to compute
      // raceElapsedS for the START_ENSEMBLE→LEAD_TRACK transition. A
      // mid-race join where drumOwnsFrame=false from frame 0 would
      // otherwise leave raceStartMs at 0 forever, since the original
      // assignment lived only inside the drum branch.
      if (raceStartMs === 0 && curState === "RACING") raceStartMs = nowMs;

      // Drum always spins (matches LotteryIntro and looks correct whether
      // the drum is currently the hero or about to be hidden). SP9 #113:
      // drumSpinAt(t) oscillates between +DRUM_SPIN and -DRUM_SPIN so the
      // shell visibly reverses every ~2.3s, and the same value drives the
      // physics wall friction via dynamicDrumParams below so the pile
      // sloshes intensely when direction flips.
      const currentSpin = drumSpinAt(nowMs / 1000);
      drumCluster.drum.rotation.z += dt * currentSpin;

      // SP9 #138 (Vlad msg 1455 «флаги должны … развиваться»): ripple the
      // horn-gateway chess flags. Always tick — they're visible during
      // BC framing (camera DRUM_FOCUS) AND during the chase rig pass-by
      // at race start. No-op until the course publishes; cheap (~200
      // vertex writes per frame, both flags combined).
      hornFlutter(nowMs / 1000);

      // ── Hoisted camera-FSM inputs ────────────────────────────────────
      // The race branch populates these as it computes its own frame
      // state; the post-branch camera FSM block reads them to pick the
      // current state and produce the LEAD_TRACK / FINALE_PODIUM targets.
      // Pre-race frames leave them at default values, where the FSM only
      // ever reads `finaleActive` (false here) and skips the others.
      let finaleActive = false;
      let leaderId = 0;
      let leaderEmerged = false;

      // ── Drum show: physics + dispense + bar lift ─────────────────────
      if (drumOwnsFrame) {
        const sub = dt / 2;
        // Schedule release on first BC frame. raceStartMs was already
        // stamped at the top of render() (Phase C: both branches and the
        // camera FSM need it), so we only need to handle release here.
        // One-time assignment; if state briefly flips back we keep the
        // existing schedule rather than re-rolling it.
        if (!inRelease() && curState === "BETTING_CLOSED") {
          assignReleaseSchedule(drumBalls);
          releaseStartMs = nowMs;
        }

        // Two physics sub-steps for wall stability at high spin. SP9 #113:
        // override spin with the per-frame oscillating value so wall friction
        // drags the pile in the same direction the shell is visually moving.
        const dynamicDrumParams = { ...DRUM_PARAMS, spin: currentSpin };
        stepLottery(drumBalls, sub, dynamicDrumParams);
        stepLottery(drumBalls, sub, dynamicDrumParams);

        // SP9 #107 (Vlad msg 1294, 2026-05-24 «Шары как будто парят в воздухе
        // при перемешивании, но они должны быть сосредоточены главным образом
        // внизу изза силы притяжения и перемешиваться за счет движения
        // барабана»): the artificial periodic stir is GONE. It applied a 9.5
        // m/s² random impulse with a +0.3 UPWARD bias every 220 ms, which
        // averaged ~+1.77 m/s of net upward velocity per ball — i.e. the
        // "stir" was anti-gravity and explained the floating look Vlad called
        // out. Now the mix is purely physical: gravity piles the balls at
        // the bottom of the bore, the drum's spin drags the pile tangentially
        // via the Coulomb-friction wall contact (SP9 #80.6 Phase D.2), and
        // ball-ball collisions (SP9 #80) cascade the pile back down — the
        // tumble-dryer cycle a real lottery drum exhibits.

        if (inRelease()) {
          const tRel = (nowMs - releaseStartMs) / 1000;
          const doorT = Math.max(0, Math.min(1, (tRel - DOOR_OPEN_AT) / DOOR_OPEN_DUR));
          drumCluster.door.rotation.z = -doorT * (Math.PI * 0.55);
          for (let i = 0; i < drumBalls.length; i++) {
            const b = drumBalls[i];
            if (!b.released && b.releaseAt !== undefined && tRel >= b.releaseAt) {
              b.released = true;
              b.pathStartMs = nowMs;
              // Vlad msg 1807/1813: marbles emerge from the open castle
              // gates, NOT from the (now-hidden) drum. Replace the dispense
              // polyline with one that starts hidden inside the castle, exits
              // through the gate, and rolls forward+down to its assigned
              // slot. `makeCastleDispenseTrack` is defined just below the
              // castle integration block — see startCastle.ts for the gate's
              // world geometry.
              dispense[i] = makeCastleDispenseTrack(b.slotIndex ?? i, marble_count);
            }
          }
          // Bar lift only during BC; once raceStartMs is set, the RACING
          // branch below takes over with the fly-up motion.
          if (raceStartMs === 0) {
            const liftT = Math.max(0, Math.min(1, (tRel - BAR_LIFT_AT) / BAR_LIFT_DUR));
            drumCluster.bar.position.y = BAR_Y_DOWN + liftT * (BAR_Y_CLEAR - BAR_Y_DOWN);
          }
          // SP9 #137: pennant flap removed — the brown triangular pennants
          // are gone (replaced by static square chess-pattern flags on the
          // start-plaza back corners; see buildStartPlaza). The new flags
          // are intentionally STATIC: a sin-wave flap on a plane with the
          // chess texture would smear the pattern and read worse than the
          // crisp square at the distances the camera holds during BC.
        } else {
          drumCluster.door.rotation.z = 0;
          drumCluster.bar.position.y = BAR_Y_DOWN;
        }

        // Drum-ball mesh positions.
        if (raceStartMs > 0) {
          // RACING with the drum still owning the frame (waiting on
          // courseReady): bar flies up out of frame; released balls
          // free-fall from their slot under FALL_GRAVITY (matches
          // LotteryIntro 411-427).
          const tRace = (nowMs - raceStartMs) / 1000;
          drumCluster.bar.position.y = BAR_Y_CLEAR + tRace * BAR_FLY_UP_SPEED;
          for (let i = 0; i < drumMeshes.length; i++) {
            const b = drumBalls[i];
            // Degenerate path: race started before the course loaded, so
            // marbleRadius is still the drum size and the balls never grew —
            // free-fall at native scale from the legacy SLOT_Y centre.
            drumMeshes[i].scale.setScalar(1);
            if (b.released && b.slotIndex !== undefined) {
              const yDrop = SLOT_Y + 0.5 * FALL_GRAVITY * tRace * tRace;
              drumMeshes[i].position.set(slotX(b.slotIndex, marble_count), yDrop, RAIL_Z);
            } else {
              drumMeshes[i].position.set(b.pos[0], b.pos[1] + DRUM_Y, b.pos[2]);
            }
          }
        } else {
          for (let i = 0; i < drumMeshes.length; i++) {
            const b = drumBalls[i];
            const track = dispense[i];
            if (b.released && b.pathStartMs !== undefined && track !== null) {
              const u = (nowMs - b.pathStartMs) / track.durationMs;
              // Vlad msg 2033: grow the dispensed ball from the small drum
              // size to the full race size as it rolls out, so it reads as
              // "approaching". `track.poly` is a SURFACE-contact path, so the
              // ball centre rides at surface + currentRadius — resting on the
              // carpet/step at every size — and at u=1 the centre lands on the
              // race spawn (slotSurface + marbleRadius), seamless with the race
              // marble that takes over at the handoff.
              const uc = u < 0 ? 0 : u > 1 ? 1 : u;
              const r = DRUM_MARBLE_RADIUS + (marbleRadius - DRUM_MARBLE_RADIUS) * uc;
              const p = sampleDispense(track, u);
              const cx = p[0];
              const cyy = p[1] + r;
              const cz = p[2];
              // Roll the emerging ball (Vlad msg 2165): rotate about the axis ⊥
              // to travel (UP × displacement) by distance/radius — the same
              // no-slip relation as the race playback — so it visibly ROLLS out
              // of the gate instead of sliding. Uses the ball's CURRENT (growing)
              // radius so the spin rate stays physical as it scales up.
              const prevC = drumPrevPos[i];
              if (prevC) {
                disp.set(cx - prevC.x, cyy - prevC.y, cz - prevC.z);
                const dist = disp.length();
                if (dist > 1e-5) {
                  rollAxis.copy(ROLL_UP).cross(disp).normalize();
                  if (rollAxis.lengthSq() > 0) drumMeshes[i].rotateOnWorldAxis(rollAxis, dist / r);
                }
                prevC.set(cx, cyy, cz);
              } else {
                drumPrevPos[i] = new THREE.Vector3(cx, cyy, cz);
              }
              drumMeshes[i].position.set(cx, cyy, cz);
              drumMeshes[i].scale.setScalar(r / DRUM_MARBLE_RADIUS);
            } else {
              drumPrevPos[i] = null;
              drumMeshes[i].scale.setScalar(1);
              drumMeshes[i].position.set(b.pos[0], b.pos[1] + DRUM_Y, b.pos[2]);
            }
          }
        }

        // Vlad msg 1811/1807/1813: drum cluster (drum, door, bar, wire
        // rails, dispenser) stays hidden — the player sees the castle gates
        // instead. Drum-marble meshes become VISIBLE only once their
        // corresponding ball has been "released" (i.e. it's emerging
        // through the open gate and rolling forward to its slot). Race
        // marbles stay hidden while the drum nominally owns the frame.
        drumCluster.group.visible = false;
        for (let i = 0; i < drumMeshes.length; i++) {
          drumMeshes[i].visible = drumBalls[i].released === true;
        }
        for (const m of marbles) m.visible = false;
      } else {
        // Vlad msg 1863/1871: when drumOwnsFrame flips from true to false
        // (the BC→RACING handoff), every drum mesh that finished its
        // dispense polyline still has .visible = true from the last frame
        // of the drum branch — and nothing else clears it, since the race
        // playback only owns the `marbles[]` array. The previous guard
        // `else if (drumCluster.group.visible)` never fired because the
        // cluster is hidden every drum-branch frame, so the drum spheres
        // persisted at their dispensed positions while the race marbles
        // appeared on top — that is what Vlad sees as «два набора шаров»
        // (two rows of marbles). Unconditionally hide drum meshes outside
        // the drum branch so only the race spheres remain visible during
        // playback.
        drumCluster.group.visible = false;
        for (const m of drumMeshes) m.visible = false;
      }

      // ── Race playback ────────────────────────────────────────────────
      // Only runs once courseReady is true AND the drum no longer owns
      // the frame. The code below is the exact race-playback path the
      // original Race3D ran inside its single `.then()` body, lifted
      // verbatim — only the surrounding control flow changed.
      if (courseReady && !drumOwnsFrame) {
        const t = getTimeRef.current();
        const pts = points3DFrameAt(timeRef.current, t);
        // Which marbles have crossed the final gate (same predicate the
        // Standings panel uses), so they peel into the finale podium in
        // finish order.
        const fin = finalePaths.length ? finishedAt(timeRef.current, t) : [];
        if (nodeHandles.length) updateNodes(nodeHandles, nodesFrameAt(timeRef.current, t), COURSE_Y_OFFSET);
        // Finished marbles ease down their staircasePath straight to their lawn
        // slot (Vlad msg 2082 #1) — no podium-collision physics. See the per-
        // marble target below.
        visible.length = 0;
        liveSep.length = 0;
        for (let i = 0; i < marbles.length; i++) {
          const finished = fin[i] === true;
          // Target this frame: a finished marble walks its podium path
          // (route set by its place in finishOrder); a racing one tracks
          // the authoritative timeline point.
          let np: [number, number, number] | null;
          if (finished) {
            // Ease smoothly down the staircasePath to this marble's lawn slot
            // (route = its place in Outcome.Finish via slotIndexForId).
            const path = finalePaths[slotIndexForId(finishOrderRef.current, i + 1, marble_count)];
            pathS[i] += FINALE_SPEED;
            const target = sampleAlongPath(path, pathS[i]);
            const cur = marbles[i].position;
            np = [
              cur.x + (target[0] - cur.x) * FINALE_EASE,
              cur.y + (target[1] - cur.y) * FINALE_EASE,
              cur.z + (target[2] - cur.z) * FINALE_EASE,
            ];
          } else {
            // SP9 #110.1: pts[i] is the server's authoritative course-coord
            // marble sample (untranslated y∈[+220, -25]). Translate to the
            // same world frame as the geometry (course shifted by
            // COURSE_Y_OFFSET) so the marbles ride the visible track rather
            // than racing through empty space 229u above the rendered chute.
            // The "finished" branch above already operates on translated
            // positions (finalePodium.* and finalePaths are built from the
            // translated `course` payload), so this Y-shift is the only
            // adjustment needed on the live-race playback path.
            const p = pts[i];
            np = p ? [p[0], p[1] + COURSE_Y_OFFSET, p[2]] : null;
          }
          if (np) {
            const prev = prevPos[i];
            if (prev) {
              // Roll: rotate about the axis ⊥ to travel (UP × dir) by
              // distance/radius — no-slip relation.
              disp.set(np[0] - prev.x, np[1] - prev.y, np[2] - prev.z);
              const dist = disp.length();
              if (dist > 1e-5) {
                rollAxis.copy(ROLL_UP).cross(disp).normalize();
                if (rollAxis.lengthSq() > 0) marbles[i].rotateOnWorldAxis(rollAxis, dist / marbleRadius);
              }
              prev.set(np[0], np[1], np[2]);
            } else {
              prevPos[i] = new THREE.Vector3(np[0], np[1], np[2]);
            }
            marbles[i].position.set(np[0], np[1], np[2]);
            marbles[i].visible = true;
            visible.push(marbles[i].position);
            if (!finished) liveSep.push(marbles[i].position);
          } else {
            marbles[i].visible = false;
          }
        }
        // De-overlap the still-racing marbles (interpolated RENDER points
        // can momentarily graze). Finished marbles are excluded so the
        // pile-up at the lip isn't fought.
        separateOverlapsXZ(liveSep, 2 * marbleRadius);
        // Camera: once the first marble finishes, run the two-phase
        // finale shot; until then the chase rig follows the field.
        // Per-frame: find the nearest still-racing marble to the funnel
        // (used as `leaderId` during the early-trigger window before any
        // marble has finished).
        let nearestIdx = -1;
        let nearestDist = Infinity;
        if (finaleGeom) {
          for (let i = 0; i < marbles.length; i++) {
            if (fin[i]) continue;
            const p = marbles[i].position;
            const dx = p.x - finaleGeom.end[0];
            const dy = p.y - finaleGeom.end[1];
            const dz = p.z - finaleGeom.end[2];
            const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
            if (d < nearestDist) { nearestDist = d; nearestIdx = i; }
          }
        }
        // SP9 #72: primary trigger is a literal frustum-contains test on
        // the funnel mouth, gated by camera-to-funnel distance so a
        // far-off speck doesn't trip the switch. Fallback to leader
        // proximity (SP9 #68 trigger, widened) for extreme camera angles.
        let funnelInLens = false;
        if (finaleGeom) {
          camera.updateMatrixWorld();
          funnelFrustumMat.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
          funnelFrustum.setFromProjectionMatrix(funnelFrustumMat);
          funnelPt.set(finaleGeom.end[0], finaleGeom.end[1], finaleGeom.end[2]);
          if (
            funnelFrustum.containsPoint(funnelPt) &&
            camera.position.distanceTo(funnelPt) <= FUNNEL_FRUSTUM_MAX_DIST
          ) {
            funnelInLens = true;
          }
          if (!funnelInLens && nearestIdx >= 0 && nearestDist <= FUNNEL_LEADER_FALLBACK_DIST) {
            funnelInLens = true;
          }
        }
        if (funnelInLens) phaseBLatched = true;

        // SP9 #80.6 Phase C: race branch only computes the FSM-input
        // flags; the camera tick (after both branches) reads them along
        // with finaleGeom / progressTrack / visible to dispatch the
        // per-state target frame. No direct camera writes here.
        const anyFin = fin.some(Boolean);
        finaleActive = finaleGeom !== null && (anyFin || phaseBLatched);
        if (finaleActive && finaleGeom) {
          const order = lineupOrder(finishOrderRef.current, marble_count);
          // Leader: the actual winner once any marble has finished,
          // otherwise the marble currently closest to the funnel.
          leaderId = anyFin && order[0] > 0 ? order[0] : nearestIdx + 1;
          // SP9 #68: rotation can start as soon as the funnel dominates
          // the chase frame (funnelInLens, latched above); upgrades to a
          // hard snap once the leader is visibly out of the U-bend.
          //
          // SP9 #128 (Vlad msg 1351 — «после определенного момента гонка
          // как будто обрезается и сразу видно только уже шары в подиуме
          // но непонятно как они туда закатились»): pre-#128 we set
          // `leaderFinished = phaseBLatched`, which meant the moment the
          // funnel-in-lens trigger latched (camera within 40u of the funnel
          // and funnel inside its frustum — fires while the LEADER is still
          // ~15-25u back), we swung straight to troughFraming. That's the
          // "race got cut" effect: chase view → static side-on podium view
          // with no shot of balls actually rolling into the funnel. Fix:
          // hold the orbit-behind-leader shot (finaleOrbit) until the leader
          // has actually crossed the finish line. Then swing through the
          // troughFraming slow lerp (0.10) → snap when leader is out of the
          // U-bend. Net effect for the viewer: a clearly readable "balls
          // approach the funnel → drop in → settle on the podium" arc
          // instead of a one-frame cut. The funnel-in-lens early-trigger
          // still serves its original FSM purpose (it's what enters
          // FINALE_PODIUM state in the first place — branching the camera
          // away from LEAD_TRACK chase to leader-orbit), it just no longer
          // doubles as the cue to skip the orbit phase.
          const leaderHasFin = leaderId > 0 && (fin[leaderId - 1] ?? false);
          // Leader has descended most of the staircase (≥80% of its path to the
          // lawn slot) → snap to the static finale framing.
          const leaderSlot = leaderId > 0 ? slotIndexForId(finishOrderRef.current, leaderId, marble_count) : 0;
          const leaderPathLen = finalePathLengths[leaderSlot] ?? 0;
          leaderEmerged =
            leaderHasFin &&
            leaderPathLen > 0 &&
            pathS[leaderId - 1] >= leaderPathLen * 0.8;
          if (leaderEmerged) phaseBLatched = true;
          void leaderHasFin;
        }
      }

      // ── Camera FSM tick (SP9 #80.6 Phase C) ──────────────────────────
      // Single source of truth for camera position/look. Picks a state
      // from (inPreRace, releaseElapsedS, raceElapsedS, finaleActive),
      // dispatches the matching frame producer, and applies a smoothed
      // lerp with a SNAP envelope on state transitions. Replaces the
      // old chaseHandoffMs + START_WIDE/TOPDOWN_HOLD/TOPDOWN_BLEND
      // staircase with named states that each have a clean entry/exit.
      const pickCtx = {
        inPreRace,
        releaseElapsedS: releaseStartMs > 0 ? (nowMs - releaseStartMs) / 1000 : -1,
        raceElapsedS: raceStartMs > 0 ? (nowMs - raceStartMs) / 1000 : -1,
        finaleActive,
      };
      advanceCameraSM(cameraSM, pickCameraState(pickCtx), nowMs);
      const lerpBase = effectiveLerp(cameraSM, nowMs);
      let posLerpEff = lerpBase;
      const lookLerpEff = lerpBase;

      switch (cameraSM.current) {
        case "DRUM_FOCUS":
          drumFocusFrame(camTarget);
          break;
        case "RELEASE_PAN":
          releasePanFrame(pickCtx.releaseElapsedS, camTarget);
          break;
        case "START_ENSEMBLE":
          startEnsembleFrame(visible, camTarget);
          break;
        case "LEAD_TRACK": {
          // progressTrack is null until courseReady flips; if we're in
          // LEAD_TRACK without it (transient — pickCameraState only
          // returns LEAD_TRACK when raceElapsedS >= ENSEMBLE_DURATION,
          // which only happens after raceStartMs is set, which only
          // happens once we're in RACING, where courseReady is almost
          // always true), hold the current pose so the lerp is a no-op.
          const rig = progressTrack
            ? computeLeadAheadRig(visible, progressTrack, undefined, undefined, leadProgSmooth)
            : null;
          if (rig) {
            camTarget.position.copy(rig.position);
            camTarget.look.copy(rig.look);
            if (rig.prog !== undefined) leadProgSmooth = rig.prog; // feed back next frame
          } else {
            camTarget.position.copy(camera.position);
            camTarget.look.copy(lookTarget);
          }
          break;
        }
        case "FINALE_PODIUM": {
          // Vlad msg 2134/2146: once the leader approaches the finish the camera
          // DETACHES from the leader and sits IN FRONT of the finish площадка —
          // head-on (looking up the track), low (~25°), framed tight on the
          // track-end + the winner-first lawn lineup, so the whole end of the run
          // and the finishing order read clearly («должна быть видна область
          // только внутри красного прямоугольника»). Supersedes the lead-ahead
          // finale of 2090/2094/2124. The pose is STATIC (a pure function of the
          // per-round finish geometry — `end`, `downDir`, lineup `slots`), so this
          // FINALE_PODIUM lerp glides the camera off the leader into the frame and
          // holds it; trailing marbles roll into the locked shot. Recomputed each
          // frame (cheap) so it stays correct across a viewport/aspect change.
          if (finaleGeom) {
            // Frame the WHOLE finish — podium lineup + descent staircase (so the
            // TRACK reads too, Vlad msg 2307). Extents are precomputed once per
            // round in finaleGeom.framing (no per-frame array/centroid work —
            // that was GC pressure during the descent, msg 2323 #4); only the
            // aspect/fov-dependent distance is computed here.
            const fr = finaleGeom.framing;
            const vHalf = (camera.fov * Math.PI) / 360;
            const hHalf = Math.atan(Math.tan(vHalf) * camera.aspect);
            // Elevation + pull-back are live-tunable via debug hooks (shipped
            // default 5° / ×1.0 — Vlad msg 2310 «нулевой угол» → msg 2314
            // «немного приблизь» → msg 2320 «угол 5°») so finale framing can be
            // previewed at any angle/distance in the browser without a redeploy,
            // the same way __r3d_camera / __r3d_cd expose state. Unset → shipped.
            const wAny = typeof window !== "undefined" ? (window as unknown as Record<string, unknown>) : undefined;
            const elevDeg = typeof wAny?.__r3d_finaleElevDeg === "number" ? (wAny.__r3d_finaleElevDeg as number) : 5;
            const distK = typeof wAny?.__r3d_finaleDistK === "number" ? (wAny.__r3d_finaleDistK as number) : 1.0;
            const dist = Math.max(fr.halfW / Math.tan(hHalf), fr.halfH / Math.tan(vHalf)) * distK;
            const elev = (elevDeg * Math.PI) / 180;
            const horiz = dist * Math.cos(elev);
            // camera sits IN FRONT of the track (+downDir, where the marble heads),
            // looking back up the track at the aim point.
            camTarget.position.set(fr.aimX + fr.flatX * horiz, fr.aimY + dist * Math.sin(elev), fr.aimZ + fr.flatZ * horiz);
            camTarget.look.set(fr.aimX, fr.aimY, fr.aimZ);
          } else {
            camTarget.position.copy(camera.position);
            camTarget.look.copy(lookTarget);
          }
          break;
        }
      }

      if (cameraFirstFrame) {
        // First frame after mount: snap to target so the user doesn't
        // see the camera glide from the initial (0,0,20) DRUM_FOCUS pose
        // into whatever state we joined in (mid-race join, ARCHIVED, …).
        camera.position.copy(camTarget.position);
        lookTarget.copy(camTarget.look);
        cameraFirstFrame = false;
      } else {
        camera.position.lerp(camTarget.position, posLerpEff);
        lookTarget.lerp(camTarget.look, lookLerpEff);
      }

      camera.lookAt(lookTarget);

      // ── Floating leader crown (msg 2336/2340/2341) + finale dissipation (msg 2342)
      // Track the current leader and float the crown above it. Runs after the
      // camera settles (same reason the countdown does) so the billboard faces
      // the final view. Crowned marble: during the finale it's the actual
      // leader/winner (leaderId, descends to the podium); during the race it's
      // the frontmost marble by continuous arc-length — the SAME leader notion
      // the chase camera uses, so the crown sits on the marble the camera
      // follows. The rig's internal lerp glides the crown on a lead change.
      let crownIdx = -1;
      if (courseReady && !drumOwnsFrame && marbles.length) {
        if (finaleActive && leaderId > 0) {
          crownIdx = leaderId - 1;
        } else if (progressTrack) {
          let best = -Infinity;
          for (let i = 0; i < marbles.length; i++) {
            if (!marbles[i].visible) continue;
            const pr = continuousProgress(progressTrack, marbles[i].position);
            if (pr > best) { best = pr; crownIdx = i; }
          }
        }
      }
      // Dissipation progress: only in SETTLED/ARCHIVED, ramping 0→1 over the
      // final FINALE_BURST_DUR seconds before the round's scene is replaced. The
      // crown and ALL podium marbles dissolve together (Vlad msg 2342).
      let dissP = 0;
      const roundEndTarget = roundEndTargetRef.current;
      if (roundEndTarget > 0 && (curState === "SETTLED" || curState === "ARCHIVED")) {
        const remaining = (roundEndTarget - nowMs) / 1000;
        if (remaining <= FINALE_BURST_DUR) {
          dissP = Math.min(1, Math.max(0, 1 - remaining / FINALE_BURST_DUR));
        }
      }
      // Debug scrub (consistent with __r3d_finaleElevDeg/__r3d_cd): force the
      // dissipation progress to a fixed value so the burst can be frozen at any
      // point for a clean screenshot/preview without waiting for the live 2.5 s
      // window. Unset → live timing. Display-only.
      {
        const fAny = typeof window !== "undefined" ? (window as unknown as Record<string, unknown>) : undefined;
        if (typeof fAny?.__r3d_forceDissP === "number") {
          dissP = Math.min(1, Math.max(0, fAny.__r3d_forceDissP as number));
        }
      }
      const crownT = nowMs / 1000;
      if (crownIdx >= 0 && marbles[crownIdx]?.visible) {
        if (dissP > 0) {
          leaderCrown.dissipate(dissP, marbles[crownIdx].position, marbleRadius, camera, crownT);
        } else {
          leaderCrown.update(marbles[crownIdx].position, marbleRadius, camera, crownT);
        }
      } else {
        leaderCrown.setVisible(false);
      }
      if (dissP > 0 && courseReady) {
        for (let i = 0; i < marbles.length; i++) {
          if (marbles[i].visible) dissipateMarble(marbles[i], dissP);
        }
      }
      (window as unknown as { __r3d_crown?: unknown }).__r3d_crown = {
        idx: crownIdx,
        king: crownKing,
        visible: leaderCrown.group.visible,
        dissP: +dissP.toFixed(2),
      };

      // ── Magical pre-race countdown (Vlad msg 2245/2256/2257/2262/2265/2267)
      // Count down the WHOLE pre-race (45→1, last 5 violet) and dissipate at 0 =
      // the real race start. raceStartTargetRef is the absolute perf-time the
      // marbles start, anchored from the snapshot's authoritative
      // race_starts_in_ms (immune to the per-round scene-rebuild lag). secToRace
      // > 0 → counting; ≤ 0 → the burst, latched at cdBurstMs so it plays for
      // CD_DISSIPATE_DUR straddling the start, then hides. cdBurstMs resets once
      // a new round re-anchors the target into the future. Display-only — never
      // gates the sim start. Run after the camera settles so the billboard faces
      // it.
      let cdSecRemaining = -1;
      const cdTarget = raceStartTargetRef.current;
      if (cdTarget > 0) {
        cdSecRemaining = (cdTarget - nowMs) / 1000;
        if (cdSecRemaining > 0) {
          cdBurstMs = 0; // counting — arm the burst latch for this round
          countdown.tickCount(cdSecRemaining, camera);
        } else {
          if (cdBurstMs === 0) cdBurstMs = nowMs; // zero crossed → start the burst
          const p = (nowMs - cdBurstMs) / 1000 / CD_DISSIPATE_DUR;
          if (p < 1) countdown.dissipate(p, camera);
          else countdown.setVisible(false);
        }
      } else {
        countdown.setVisible(false);
      }
      // Debug hook (consistent with __r3d_camera / __r3d_scene): expose the
      // countdown's live state so its timing can be inspected from the console.
      (window as unknown as { __r3d_cd?: unknown }).__r3d_cd = {
        state: curState,
        secRemaining: +cdSecRemaining.toFixed(2),
        target: cdTarget,
        visible: countdown.group.visible,
      };

      composer.render();
      raf = requestAnimationFrame(render);
    };
    raf = requestAnimationFrame(render);

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      // Per-round teardown frees ONLY this round's scene graph + crown/env
      // textures. The renderer, composer, bloom chain, canvas and ResizeObserver
      // are owned by the lifetime effect and persist across rounds — they are
      // NOT touched here (that was the leak: a fresh renderer/context per round).
      // disposeObject3D dispatches each geometry/material/texture's dispose event
      // to the live renderer, which frees the GPU buffers immediately; the next
      // round's `renderPass.scene = scene` (or the lifetime cleanup) drops the
      // last reference to this scene so it's GC'd → zero per-round accumulation.
      // The RAF is already cancelled above, so renderPass briefly pointing at
      // this (now-disposed) scene is never rendered before the next round
      // repoints it.
      disposeObject3D(scene);
      leaderCrown.dispose(); // frees the unused king/queen texture too
      stairEnvTex?.dispose();
    };
  }, [roundId, marble_count]);

  if (error) {
    return <div className="race-3d-error">3D course unavailable</div>;
  }
  return <div ref={mountRef} className="race-3d" />;
}
