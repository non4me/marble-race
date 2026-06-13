// cameraStateMachine — Race3D's camera director.
//
// SP9 #80.6 Phase C (Vlad msgs 1236/1238, 2026-05-24). Before Phase C the
// Race3D camera ran on an ad-hoc blend: a static drum-framing transform until
// the race owned the frame, then a single 500 ms `chaseHandoffMs` smoothstep
// into a top-down-blended-into-chase rig whose phases were hard-coded as
// scalar t-thresholds (START_WIDE_HOLD_END_S → TOPDOWN_HOLD_END_S →
// TOPDOWN_BLEND_END_S). That worked but had two costs:
//
//  1. The BC release sequence (door opens, balls drop down the dispense
//     polyline) played out at the FIXED drum framing — no cinematic pan
//     down to follow the falling balls. The handoff was visible only as a
//     hard scene flip on the very first RACING frame.
//  2. The race-start ensemble was framed at a CONSTANT top-down height
//     (TOPDOWN_HEIGHT_WIDE = 70), so a bunched-up start grid wasted half
//     the viewport and a spread-out grid clipped at the edges. Vlad's
//     ask in msg 1238 was a "bounding-box framing of all balls" — the
//     camera should fit the actual marble cloud, not approximate it.
//
// Phase C factors the camera director into an explicit five-state machine:
//
//   DRUM_FOCUS    — SCHEDULED + BO + first 20 s of BC (stir phase).
//                   Static (0, -3, 27) → (0, -5, 0). Frames the drum,
//                   the dispense rail, the start-lineup and ~11 u of
//                   the racing-track descent in the same shot, so the
//                   player can see the course before betting closes.
//                   See SP9 #110 in DRUM_FOCUS_POS below for the
//                   pre-#110 framing and the geometric reasoning.
//   RELEASE_PAN   — last ~10 s of BC, from door-open onward. Camera pulls
//                   back along +Z and dollies down along -Y so the dispense
//                   polyline + first balls in flight own the lower frame.
//   START_ENSEMBLE — first 5 s of RACING. Bounding-box-fit framing: camera
//                   position scales with the actual marble cloud AABB so
//                   tight grids and spread grids both fill the viewport
//                   with consistent padding.
//   LEAD_TRACK    — RACING after t≥5 s. Hands off to cameraRig's chase
//                   rig (computeRig + finale variants in Race3D.tsx).
//   FINALE_PODIUM — finaleActive (any marble has finished OR phaseBLatched).
//                   Hands off to troughFraming / finaleOrbit in Race3D.tsx.
//
// Each state has a steady-state lerp factor (how aggressively the camera
// tracks its target frame once settled into a state). On a state CHANGE
// the lerp is bumped to SNAP_LERP for SNAP_MS so the camera SWEEPS from
// the old framing to the new framing instead of slowly drifting; after
// SNAP_MS the lerp eases back to its steady-state value via smoothstep.
// This module owns only the picker + lerp envelope + the simple frame
// producers (DRUM_FOCUS, RELEASE_PAN, START_ENSEMBLE). LEAD_TRACK and
// FINALE_PODIUM target frames remain inline in Race3D.tsx because they
// read state that lives entirely inside the render closure (progressTrack,
// finalePaths, finalePodium, leaderEmerged, phaseBLatched).

import * as THREE from "three";
import { DOOR_OPEN_AT } from "./drumScene";

export type CameraState =
  | "DRUM_FOCUS"
  | "RELEASE_PAN"
  | "START_ENSEMBLE"
  | "LEAD_TRACK"
  | "FINALE_PODIUM";

// Per-state steady-state lerp — how aggressively the camera tracks its
// target frame after the SNAP_MS transition window closes. Lower = smoother
// but more lag behind a moving target.
export const STEADY_LERP: Record<CameraState, number> = {
  DRUM_FOCUS: 0.06,
  RELEASE_PAN: 0.08,
  START_ENSEMBLE: 0.08,
  // LEAD_TRACK bumped 0.05→0.11 (Vlad msg 2094 — leader visible «в независимости
  // от скорости»): the lead-ahead target rides AHEAD of the leader, so a slow
  // lerp let the eased camera lag ~(1/lerp−1)× the per-frame leader speed and a
  // fast leader could close on / overshoot the lens. A snappier track keeps the
  // camera the intended distance ahead even at peak descent speed.
  LEAD_TRACK: 0.11,
  // FINALE_PODIUM stays smooth: once the leader finishes, the target is LATCHED
  // to a frozen pose (Race3D), so this only governs the one-time glide that
  // settles the camera into that final position before it stops.
  FINALE_PODIUM: 0.05,
};

// Snap envelope: on state change, the effective lerp starts at SNAP_LERP
// (snappy sweep) and eases to STEADY_LERP over SNAP_MS milliseconds via
// smoothstep. After SNAP_MS effective lerp == STEADY_LERP.
export const SNAP_LERP = 0.15;
export const SNAP_MS = 500;

// RACING start: hold the bounding-box ensemble shot for ENSEMBLE_DURATION_S
// before handing off to the chase rig. Vlad msg 1238 specified ~5 s.
export const ENSEMBLE_DURATION_S = 5;

// RELEASE_PAN activates this many seconds before DOOR_OPEN_AT so the camera
// starts moving in anticipation rather than reacting after the door is
// already open. The pan's own ease still uses the door-open moment as t=0.
export const RELEASE_PAN_LEAD_S = 1.0;

// DRUM_FOCUS framing.
//
// Pre-#110: (0, 0, 20) looking at (0, -1.5, 0) — copied verbatim from
// LotteryIntro.tsx so SP9 #80.6's unified scene reproduced the legacy
// lottery look pixel-for-pixel. At distance 20 and FOV ≈ 50° the visible
// vertical extent is 2·tan(25°)·20 ≈ 18.7 u centered on look-y=-1.5, i.e.
// y ∈ [-10.8, +7.8]. That comfortably framed the drum (y ∈ [-1.5, 6.5])
// and the dispense rail (y ≈ -2), but the procedural racing track lives
// well below y=-6.5 (start-lineup slot Y) and descends from there — so
// the camera bottomed out before the track even began, and the player
// saw nothing but black below the rail during BETTING_CLOSED. Vlad's
// msg 1309 with a red-boxed annotation reading «КДЕ БЛЯД ТРЕК ???»
// flagged exactly that void.
//
// SP9 #110: pull camera back to z=27 and lower both camera y and look y
// so the frame stretches downward without losing the drum. New visible
// vertical extent ≈ 25.2 u centered on look-y=-5, so y ∈ [-17.6, +7.6]:
// drum still fully in frame at the top (its 8 u silhouette fills ~32%
// of the canvas vs ~43% before — clearly readable), dispenser visible,
// start-lineup (y=-6.5) visible, and ~11 u of the track descent below
// that. The dolly is small enough that RELEASE_PAN's PAN_DZ/PAN_DY
// deltas still land at a sensible terminal pose ((0,-5,33) looking at
// (0,-8,0), visible y ∈ [-23.4, +7.4]) — the track keeps getting more
// visible as the camera pulls back into RELEASE_PAN, which is the
// right rhythm for the door-open → balls-drop transition.
export const DRUM_FOCUS_POS: readonly [number, number, number] = [0, -3, 27];
export const DRUM_FOCUS_LOOK: readonly [number, number, number] = [0, -5, 0];

// Frame: a camera position + look-at target. Reused across all producers.
export interface CameraFrame {
  position: THREE.Vector3;
  look: THREE.Vector3;
}

export function newCameraFrame(): CameraFrame {
  return { position: new THREE.Vector3(), look: new THREE.Vector3() };
}

// PickContext: the observable signals the state picker needs. All scalars
// so it's trivially testable without three.js scenes.
export interface PickContext {
  // True for SCHEDULED / BETTING_OPEN / BETTING_CLOSED — the states where
  // the drum scene owns the frame. Mirrors PRE_RACE_STATES.has(state).
  inPreRace: boolean;
  // Seconds since releaseStartMs was first set (first BC frame). Negative
  // or 0 while not in BC.
  releaseElapsedS: number;
  // Seconds since the race started. Negative while pre-race.
  raceElapsedS: number;
  // True once any marble has finished OR phaseBLatched (set inside the
  // funnel-in-lens check in Race3D's render loop).
  finaleActive: boolean;
}

// pickCameraState — pure function: given the observable signals, what state
// should the camera be in this frame. Order matters: FINALE_PODIUM short-
// circuits because the finale can interrupt at any race time, then pre-race
// states, then race-time-based states.
export function pickCameraState(ctx: PickContext): CameraState {
  if (ctx.finaleActive) return "FINALE_PODIUM";
  if (ctx.inPreRace) {
    // Door-open at DOOR_OPEN_AT seconds into BC. The pan starts a beat
    // before so the camera anticipates the release instead of chasing it.
    if (ctx.releaseElapsedS >= DOOR_OPEN_AT - RELEASE_PAN_LEAD_S) {
      return "RELEASE_PAN";
    }
    return "DRUM_FOCUS";
  }
  if (ctx.raceElapsedS >= 0 && ctx.raceElapsedS < ENSEMBLE_DURATION_S) {
    return "START_ENSEMBLE";
  }
  return "LEAD_TRACK";
}

// CameraSM tracks the current state and the wall-clock entry time so the
// effective-lerp computation can apply the SNAP envelope. The shape is
// minimal-by-design: the render loop owns it as a const struct, mutating
// `current` + `enteredMs` directly via advanceCameraSM.
export interface CameraSM {
  current: CameraState;
  enteredMs: number;
}

export function newCameraSM(initial: CameraState = "DRUM_FOCUS"): CameraSM {
  // enteredMs starts at 0 so the very first frame reads as "long-settled"
  // (snapT clamps to 1 → ease=1 → effectiveLerp = STEADY_LERP). A mid-race
  // join therefore relies on the firstFrame flag in Race3D to snap-place
  // the camera without lerping; subsequent state changes use SNAP_LERP.
  return { current: initial, enteredMs: 0 };
}

// advanceCameraSM updates the SM when the picker returns a new state.
// Resets enteredMs so the SNAP envelope restarts from t=0 for the new
// state. Idempotent when next === current.
export function advanceCameraSM(sm: CameraSM, next: CameraState, nowMs: number): void {
  if (next === sm.current) return;
  sm.current = next;
  sm.enteredMs = nowMs;
}

// effectiveLerp returns the lerp factor to use for both camera.position
// and lookTarget THIS frame. Inside the SNAP_MS window after a state
// change the value is SNAP_LERP and eases (smoothstep) back to the
// current state's STEADY_LERP afterwards.
export function effectiveLerp(sm: CameraSM, nowMs: number): number {
  const snapT = sm.enteredMs > 0
    ? Math.min(1, (nowMs - sm.enteredMs) / SNAP_MS)
    : 1;
  const ease = snapT * snapT * (3 - 2 * snapT);
  const steady = STEADY_LERP[sm.current];
  return steady + (SNAP_LERP - steady) * (1 - ease);
}

// ── Frame producers ───────────────────────────────────────────────────────

// drumFocusFrame: static framing matching LotteryIntro.tsx pre-#80.6.
export function drumFocusFrame(out: CameraFrame): CameraFrame {
  out.position.set(DRUM_FOCUS_POS[0], DRUM_FOCUS_POS[1], DRUM_FOCUS_POS[2]);
  out.look.set(DRUM_FOCUS_LOOK[0], DRUM_FOCUS_LOOK[1], DRUM_FOCUS_LOOK[2]);
  return out;
}

// releasePanFrame: pulls back along +Z and dollies down along -Y as the
// release sequence progresses. releaseElapsedS is "seconds into BC".
// Pan goes 0 → 1 over PAN_DURATION_S starting at (DOOR_OPEN_AT − LEAD).
const PAN_DURATION_S = 4.0;
const PAN_DZ = 6; // additional camera-back distance at full pan
const PAN_DY = 2; // camera dolly-down (negative Y) at full pan
const PAN_LOOK_DY = 3; // look-target drops this far at full pan
export function releasePanFrame(releaseElapsedS: number, out: CameraFrame): CameraFrame {
  const t0 = DOOR_OPEN_AT - RELEASE_PAN_LEAD_S;
  const raw = Math.max(0, Math.min(1, (releaseElapsedS - t0) / PAN_DURATION_S));
  const ease = raw * raw * (3 - 2 * raw); // smoothstep
  out.position.set(
    DRUM_FOCUS_POS[0],
    DRUM_FOCUS_POS[1] - PAN_DY * ease,
    DRUM_FOCUS_POS[2] + PAN_DZ * ease,
  );
  out.look.set(
    DRUM_FOCUS_LOOK[0],
    DRUM_FOCUS_LOOK[1] - PAN_LOOK_DY * ease,
    DRUM_FOCUS_LOOK[2],
  );
  return out;
}

// startEnsembleFrame: bounding-box-fit framing of all visible marbles.
// At FOV=50° the camera half-height at distance H is tan(25°)·H ≈ 0.466·H.
// We size H to fit the AABB diagonal with ~1.6× padding so the marble
// cloud fills ~65% of the viewport regardless of how spread the start
// grid is. The position is offset above (+Y * 0.85·H) and back (+Z * 0.35·H)
// from the centroid so the camera captures both the LATERAL spread and the
// DOWNWARD descent typical of vertical tracks. The H floor (28u) keeps a
// still-bunched grid from collapsing the camera into the marbles.
const ENSEMBLE_H_FLOOR = 28;
const ENSEMBLE_H_SCALE = 1.6;
const ENSEMBLE_H_PAD = 10;
const ENSEMBLE_POS_UP = 0.85;
const ENSEMBLE_POS_BACK = 0.35;
export function startEnsembleFrame(
  visible: readonly THREE.Vector3[],
  out: CameraFrame,
): CameraFrame {
  if (visible.length === 0) return drumFocusFrame(out);
  let minX = Infinity, maxX = -Infinity;
  let minY = Infinity, maxY = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;
  let sx = 0, sy = 0, sz = 0;
  for (const p of visible) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
    if (p.z < minZ) minZ = p.z;
    if (p.z > maxZ) maxZ = p.z;
    sx += p.x;
    sy += p.y;
    sz += p.z;
  }
  const n = visible.length;
  const cx = sx / n;
  const cy = sy / n;
  const cz = sz / n;
  const dx = maxX - minX;
  const dy = maxY - minY;
  const dz = maxZ - minZ;
  const diag = Math.sqrt(dx * dx + dy * dy + dz * dz);
  const H = Math.max(ENSEMBLE_H_FLOOR, diag * ENSEMBLE_H_SCALE + ENSEMBLE_H_PAD);
  out.position.set(cx, cy + H * ENSEMBLE_POS_UP, cz + H * ENSEMBLE_POS_BACK);
  out.look.set(cx, cy, cz);
  return out;
}
