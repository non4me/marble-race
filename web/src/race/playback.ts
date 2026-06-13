// Pure race-playback math: turn a revealed timeline (frames of marble positions
// at virtual-second marks) into interpolated, normalized positions for any
// virtual time. Kept free of canvas/React so it is unit-testable.

import type { Frame, NodeState } from "../api/types";

// timelineDuration is the virtual time of the final frame (0 if empty).
export function timelineDuration(tl: Frame[]): number {
  return tl.length === 0 ? 0 : tl[tl.length - 1].t;
}

// scaledVirtualTime maps real elapsed seconds onto the timeline's virtual
// length, mirroring the server's in-running playback (orchestrator.runInRunning:
// virtualT = virtualLen * elapsed / racing). The server compresses a timeline of
// `duration` virtual seconds into a fixed `raceSec` wall-clock RACING window, so
// the client must apply the identical ratio or the marbles fall out of sync and
// teleport to the finish when the round settles. Result is clamped to
// [0, duration]; a non-positive raceSec means "no window" -> hold the final frame.
export function scaledVirtualTime(elapsedSec: number, raceSec: number, duration: number): number {
  if (raceSec <= 0) return duration;
  const t = (duration * elapsedSec) / raceSec;
  if (t <= 0) return 0;
  return t >= duration ? duration : t;
}

// leaderFinishVirtualTime is the virtual second at which the FIRST marble crosses
// its plateau — i.e. the wall-clock instant the leader is locked in. Returns null
// when nothing in the timeline ever finishes (e.g. an empty or all-zero-plateau
// timeline). Used by acceleratedVirtualTime to know when to compress the tail of
// the race; computed once per round because the timeline is revealed atomically
// and never changes mid-round (callers should memoize on round_id).
//
// SP9 #61 (Vlad msg 1111): "как только пришел лидер - ускоряй все остальные шары
// и убирай припятствия что бы не затягивать финишь". The "leader finished"
// moment is exactly the instant we want playback to accelerate.
export function leaderFinishVirtualTime(tl: Frame[]): number | null {
  if (tl.length === 0) return null;
  const finalPos = tl[tl.length - 1].positions;
  let minT = Infinity;
  for (let i = 0; i < finalPos.length; i++) {
    const plateau = finalPos[i];
    if (plateau <= 0) continue;
    const eps = 1e-6 * (plateau + 1);
    // First frame where this marble's recorded position has reached its plateau.
    // Scan is O(F) per marble but runs once per round, not per frame.
    for (const f of tl) {
      if ((f.positions[i] ?? 0) >= plateau - eps) {
        if (f.t < minT) minT = f.t;
        break;
      }
    }
  }
  return Number.isFinite(minT) ? minT : null;
}

// acceleratedVirtualTime maps wall-clock elapsed to virtual time using a piecewise
// schedule that runs at 1× until the leader's virtual finish, then jumps to
// `boostFactor`× for the remainder so the field clears the course quickly instead
// of dragging through stragglers. Once virtual time reaches `duration` it holds
// there for the rest of the wall-clock window, identical to scaledVirtualTime.
//
// Math (let kSec = boostAt * raceSec / duration be the wall-clock at which 1×
// playback would reach the leader-finish virtual time):
//   elapsedSec <= kSec:  same as scaledVirtualTime (linear, 1×)
//   elapsedSec >  kSec:  boostAt + boostFactor * (elapsedSec - kSec) * duration / raceSec
// then clamped to [0, duration]. boostAt must lie strictly inside (0, duration)
// and boostFactor strictly above 1 — otherwise this falls back to scaledVirtualTime
// (defensive: a never-finishing timeline shouldn't accelerate).
//
// IMPORTANT: this is purely client-side display pacing. The revealed timeline
// (server-authoritative, fairness-bound) is not touched; we just sample it at a
// faster virtual rate. Finish order is unchanged because finishedAt is monotone.
export function acceleratedVirtualTime(
  elapsedSec: number,
  raceSec: number,
  duration: number,
  boostAt: number | null,
  boostFactor: number,
): number {
  if (
    boostAt === null ||
    boostAt <= 0 ||
    boostAt >= duration ||
    boostFactor <= 1 ||
    raceSec <= 0
  ) {
    return scaledVirtualTime(elapsedSec, raceSec, duration);
  }
  if (elapsedSec <= 0) return 0;
  const kSec = (boostAt * raceSec) / duration;
  if (elapsedSec <= kSec) {
    // 1× phase — exact equivalent of scaledVirtualTime for this range.
    return (duration * elapsedSec) / raceSec;
  }
  const v = boostAt + (boostFactor * (elapsedSec - kSec) * duration) / raceSec;
  return v >= duration ? duration : v;
}

// ── Speed-paced playback warp (Vlad msg 2272) ───────────────────────────────
// The sim's per-frame marble speed spans a ~6× range (measured: median 6 u/s,
// max ~38 u/s) within one race. Played 1:1 that reads as: the camera can't keep
// up with the 20–38 u/s bursts (which look like "acceleration with no cause"),
// while the near-still moments drag. The MEAN apparent speed is fixed (the field
// must cover the course in the RACING window), so we can't slow the average — we
// COMPRESS the distribution: reallocate wall-clock across the timeline so the
// on-screen subject (the fastest marble each interval) never exceeds ~VMAX and
// never crawls below ~VMIN, while the mid-range keeps its variation for drama.
//
// This is PURELY display pacing: it's a monotone reparametrization of wall-clock
// → virtual time, a bijection [0, raceSec] → [0, duration]. Every marble is
// sampled at the same virtual time each frame, so relative positions, overtakes,
// finish order and the SETTLED-aligned end are all preserved — zero fairness
// impact, identical to how acceleratedVirtualTime already re-paces the tail.
const PLAYBACK_VMIN_FACTOR = 0.5; // floor apparent speed at 0.5× the median (lift lulls)
const PLAYBACK_VMAX_FACTOR = 1.9; // cap apparent speed at 1.9× the median (tame spikes)

export interface PlaybackWarp {
  // virtualAt maps wall-clock elapsed seconds to a virtual timeline second.
  virtualAt: (elapsedSec: number) => number;
}

// dist3 / arc helpers — kept inline to avoid a hot-path allocation.
function frameMaxArc(a: Frame, b: Frame): number {
  // Camera-subject arc for the interval = the largest single-marble displacement,
  // so nothing on screen is allowed to zoom. Prefer the 3D points; fall back to
  // the scalar progress channel for the point-less 2D oval.
  let max = 0;
  if (a.points && b.points) {
    for (let i = 0; i < a.points.length; i++) {
      const p = a.points[i];
      const q = b.points[i];
      if (!p || !q) continue;
      const dx = q[0] - p[0];
      const dy = q[1] - p[1];
      const dz = q[2] - p[2];
      const d = Math.sqrt(dx * dx + dy * dy + dz * dz);
      if (d > max) max = d;
    }
    return max;
  }
  for (let i = 0; i < a.positions.length; i++) {
    const d = Math.abs((b.positions[i] ?? 0) - (a.positions[i] ?? 0));
    if (d > max) max = d;
  }
  return max;
}

// buildPlaybackWarp precomputes the wall-clock→virtual schedule for one round.
// Compute once per round_id (the timeline is revealed atomically and never
// changes mid-round) and call virtualAt() every animation frame. Falls back to
// plain linear scaling for a degenerate timeline or a non-positive window.
export function buildPlaybackWarp(tl: Frame[], raceSec: number): PlaybackWarp {
  const duration = timelineDuration(tl);
  const n = tl.length;
  if (n < 2 || raceSec <= 0 || duration <= 0) {
    return { virtualAt: (e) => scaledVirtualTime(e, raceSec, duration) };
  }
  // Per-interval subject arc + raw apparent speed.
  const arc = new Float64Array(n - 1);
  const speeds: number[] = [];
  for (let i = 0; i < n - 1; i++) {
    const dt = tl[i + 1].t - tl[i].t || 1e-6;
    const a = frameMaxArc(tl[i], tl[i + 1]);
    arc[i] = a;
    speeds.push(a / dt);
  }
  // Median raw speed (of the moving intervals) sets the clamp band.
  const moving = speeds.filter((s) => s > 1e-6).sort((x, y) => x - y);
  const median = moving.length ? moving[Math.floor(moving.length / 2)] : 1;
  const vMin = Math.max(1e-4, median * PLAYBACK_VMIN_FACTOR);
  const vMax = Math.max(vMin * 1.01, median * PLAYBACK_VMAX_FACTOR);
  // Wall-clock weight per interval: w = arc / clamp(rawSpeed, vMin, vMax). Capped
  // intervals (rawSpeed>vMax) get MORE wall-clock (slowed); lulls (rawSpeed<vMin)
  // get LESS (sped up). A frozen interval (arc 0) gets 0 → skipped instantly.
  const cum = new Float64Array(n); // cum[i] = wall-clock weight up to frame i
  let sumW = 0;
  for (let i = 0; i < n - 1; i++) {
    const dt = tl[i + 1].t - tl[i].t || 1e-6;
    const raw = arc[i] / dt;
    const v = raw <= 0 ? vMin : Math.min(vMax, Math.max(vMin, raw));
    const w = arc[i] / v; // 0 when arc 0
    sumW += w;
    cum[i + 1] = sumW;
  }
  if (sumW <= 0) {
    return { virtualAt: (e) => scaledVirtualTime(e, raceSec, duration) };
  }
  // Normalised so cum maps onto [0, raceSec]. virtualAt converts elapsed →
  // target cumulative weight → the interval containing it → lerped virtual time.
  const scale = raceSec / sumW; // wall-clock seconds per unit weight
  const virtualAt = (elapsedSec: number): number => {
    if (elapsedSec <= 0) return 0;
    if (elapsedSec >= raceSec) return duration;
    const target = elapsedSec / scale; // back to weight units
    // Binary search for the interval [cum[lo], cum[lo+1]) containing target.
    let lo = 0;
    let hi = n - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (cum[mid] <= target) lo = mid;
      else hi = mid - 1;
    }
    if (lo >= n - 1) return duration;
    const w = cum[lo + 1] - cum[lo];
    const frac = w > 0 ? (target - cum[lo]) / w : 0;
    return tl[lo].t + frac * (tl[lo + 1].t - tl[lo].t);
  };
  return { virtualAt };
}

// raceStartFromElapsed anchors the client's playback clock to the SERVER's
// progress. Given the current monotonic time (performance.now) and how long the
// server reports it has already been RACING (snapshot.race_elapsed_ms), it
// returns the performance.now() value the RACING phase would have started at on
// this client. virtualTimeFor then maps (now - raceStart) onto the timeline, so
// a client that joins mid-race resumes at the server's position instead of
// replaying from the top of the course and snapping to the finish (the bug that
// made the race feel like ~10s). Negative elapsed is treated as 0.
export function raceStartFromElapsed(nowMs: number, raceElapsedMs: number): number {
  return nowMs - (raceElapsedMs > 0 ? raceElapsedMs : 0);
}

// maxPosition is the furthest distance any marble reaches across the timeline,
// used to normalize lane progress to 0..1. Never returns 0 (avoids div-by-zero).
export function maxPosition(tl: Frame[]): number {
  let max = 0;
  for (const f of tl) {
    for (const p of f.positions) {
      if (p > max) max = p;
    }
  }
  return max || 1;
}

// frameAt linearly interpolates each marble's position at virtual time t,
// clamped to the timeline's [first, last] range.
export function frameAt(tl: Frame[], t: number): number[] {
  if (tl.length === 0) return [];
  if (t <= tl[0].t) return tl[0].positions.slice();
  const last = tl[tl.length - 1];
  if (t >= last.t) return last.positions.slice();

  let hi = 1;
  while (hi < tl.length && tl[hi].t < t) hi++;
  const a = tl[hi - 1];
  const b = tl[hi];
  const span = b.t - a.t || 1;
  const frac = (t - a.t) / span;
  return a.positions.map((p, i) => p + (b.positions[i] - p) * frac);
}

// normalizedFrameAt returns positions as fractions (0..1) of the furthest point
// reached, ready for direct lane rendering.
export function normalizedFrameAt(tl: Frame[], t: number): number[] {
  const max = maxPosition(tl);
  return frameAt(tl, t).map((p) => p / max);
}

// nodesFrameAt returns the dynamic nodes' render states at virtual time t,
// linearly interpolating the numeric channels (a, b, scale) for smooth motion
// and taking the discrete channels (kind, active) from the nearer frame. Returns
// [] when the timeline carries no node states (a course with no dynamics).
export function nodesFrameAt(tl: Frame[], t: number): NodeState[] {
  if (tl.length === 0 || !tl[0].nodes) return [];
  if (t <= tl[0].t) return tl[0].nodes;
  const last = tl[tl.length - 1];
  if (t >= last.t || !last.nodes) return last.nodes ?? tl[0].nodes;
  let hi = 1;
  while (hi < tl.length && tl[hi].t < t) hi++;
  const a = tl[hi - 1];
  const b = tl[hi];
  if (!a.nodes || !b.nodes) return a.nodes ?? [];
  const f = (t - a.t) / (b.t - a.t || 1);
  const lerp3 = (
    p: [number, number, number],
    q: [number, number, number],
  ): [number, number, number] => [
    p[0] + (q[0] - p[0]) * f,
    p[1] + (q[1] - p[1]) * f,
    p[2] + (q[2] - p[2]) * f,
  ];
  const bn = b.nodes;
  return a.nodes.map((na, i) => {
    const nb = bn[i];
    return {
      kind: na.kind,
      a: lerp3(na.a, nb.a),
      b: lerp3(na.b, nb.b),
      scale: na.scale + (nb.scale - na.scale) * f,
      active: f < 0.5 ? na.active : nb.active,
    };
  });
}

// points3DFrameAt linearly interpolates each marble's 3D world position
// (frame.points) at virtual time t, clamped to the timeline range. Returns []
// when the timeline has no 3D points (e.g. the 2D oval course).
export function points3DFrameAt(tl: Frame[], t: number): [number, number, number][] {
  if (tl.length === 0 || !tl[0].points) return [];
  const copy = (ps: number[][]): [number, number, number][] =>
    ps.map((p) => [p[0], p[1], p[2]]);
  if (t <= tl[0].t) return copy(tl[0].points);
  const last = tl[tl.length - 1];
  if (t >= last.t || !last.points) return copy(last.points ?? tl[0].points);
  let hi = 1;
  while (hi < tl.length && tl[hi].t < t) hi++;
  const a = tl[hi - 1];
  const b = tl[hi];
  if (!a.points || !b.points) return [];
  const f = (t - a.t) / (b.t - a.t || 1);
  const bp = b.points;
  return a.points.map((p, i) => [
    p[0] + (bp[i][0] - p[0]) * f,
    p[1] + (bp[i][1] - p[1]) * f,
    p[2] + (bp[i][2] - p[2]) * f,
  ]);
}

// finishedAt reports, per marble (0-based index), whether at virtual time t it has
// reached its frozen final-frame plateau — i.e. crossed the final gate and stopped
// advancing. The sim freezes a finisher at its plateau (maxProg), so a finished
// marble's interpolated position equals its final-frame value while a still-racing
// one stays strictly below until the very end. Shared by the standings panel (which
// ranks finishers by the authoritative finishOrder) and the 3D finale chute (which
// peels finishers into their single-file slot) so the two presentations agree by
// construction. The epsilon scales with the plateau so it is robust to interpolation
// rounding.
export function finishedAt(tl: Frame[], t: number): boolean[] {
  if (tl.length === 0) return [];
  const pos = frameAt(tl, t);
  const finalPos = tl[tl.length - 1].positions;
  return finalPos.map((plateau, i) => plateau > 0 && (pos[i] ?? 0) >= plateau - 1e-6 * (plateau + 1));
}

// standingsOrder ranks marble ids (1-based) leader-first for the standings panel,
// blending the two signals so the panel always matches what the viewer sees:
//
//   - A marble still descending is ranked by its LIVE position (frame.positions),
//     so the panel tracks the balls on screen exactly.
//   - A marble that has FINISHED (crossed the final gate) is ranked by the
//     authoritative finishOrder (Outcome.Finish, gate-crossing time), and always
//     sits ahead of any marble still racing.
//
// Why blend rather than just use finishOrder: the simulator freezes a finished
// marble's position at its plateau (maxProg), so once several have crossed they
// all sit at ~the same value and a naive position sort can't tell them apart —
// it would fall back to id order, the "doesn't match reality" bug. And using
// finishOrder for the WHOLE race is wrong the other way: during the descent the
// gate-crossing order needn't match the live ball positions, so the panel would
// show the eventual podium while the balls are still bunched at the top.
//
// A marble counts as finished at virtual time t once its interpolated position
// has reached its own final-frame plateau (within a tiny epsilon): finishers
// freeze there, while a still-racing marble stays strictly below until the end.
// This promotes each marble into its finish slot exactly as it crosses the line,
// so the panel converges smoothly to the final podium with no end-of-race jump.
export function standingsOrder(
  tl: Frame[],
  count: number,
  t: number,
  finishOrder?: number[],
): number[] {
  const ids = Array.from({ length: count }, (_, i) => i + 1);
  if (tl.length === 0) return ids;

  const pos = frameAt(tl, t);
  // finishRank[id] = its place in the authoritative finish order (0 = winner),
  // or count (last) when no finish order is known yet.
  const finishRank = (id: number): number => {
    if (!finishOrder) return count;
    const idx = finishOrder.indexOf(id);
    return idx < 0 ? count : idx;
  };
  // A marble has finished once its position reaches its frozen plateau (shared
  // with the 3D chute via finishedAt, so panel and field agree by construction).
  const fin = finishedAt(tl, t);
  const finished = (i: number): boolean => fin[i] ?? false;

  ids.sort((a, b) => {
    const fa = finished(a - 1);
    const fb = finished(b - 1);
    if (fa !== fb) return fa ? -1 : 1; // finished marbles lead the still-racing
    if (fa) {
      // Both finished: authoritative gate-crossing order (id tiebreak).
      const ra = finishRank(a);
      const rb = finishRank(b);
      return ra !== rb ? ra - rb : a - b;
    }
    // Both racing: live descent position, furthest-down first (id tiebreak).
    const da = pos[a - 1] ?? 0;
    const db = pos[b - 1] ?? 0;
    return db !== da ? db - da : a - b;
  });
  return ids;
}
