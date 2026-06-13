// Dynamic race camera math, kept pure (no scene/renderer) so it is unit-testable.
//
// The camera blends two rigs by an eased weight so it answers the two framing
// needs of the run:
//   - TOP-DOWN (weight→0) when the pack is bunched: a high, slightly-behind
//     overhead that sees every marble at once and can't be occluded by track —
//     biased toward the leader so the race lead is always centred.
//   - ANGLED-CHASE (weight→1) when the field spreads OR the leader is on a steep
//     drop/funnel: a lower shot behind-and-above the leader looking down-course,
//     which sells the speed and the plunges.
// Progress is measured as arc length along the course centreline (not raw Z), so
// it stays correct through the serpentine bends and drops of the v3 course.
import * as THREE from "three";

const UP = new THREE.Vector3(0, 1, 0);

// ProgressTrack is the centreline resampled into world points with cumulative
// arc length, the basis for "how far along the course is this marble".
export interface ProgressTrack {
  pts: THREE.Vector3[];
  cum: number[]; // cumulative length up to pts[i]
  total: number;
}

export function buildProgressTrack(centerline: [number, number, number][]): ProgressTrack {
  const pts = centerline.map((c) => new THREE.Vector3(c[0], c[1], c[2]));
  const cum: number[] = [0];
  for (let i = 1; i < pts.length; i++) {
    cum[i] = cum[i - 1] + pts[i].distanceTo(pts[i - 1]);
  }
  return { pts, cum, total: cum.length ? cum[cum.length - 1] : 0 };
}

// progressAndTangent finds the nearest centreline point to a world position and
// returns its arc-length progress plus the down-course tangent there.
export function progressAndTangent(track: ProgressTrack, pos: THREE.Vector3): { progress: number; tangent: THREE.Vector3 } {
  const { pts, cum } = track;
  if (pts.length === 0) return { progress: 0, tangent: new THREE.Vector3(0, 0, 1) };
  let best = 0;
  let bestD = Infinity;
  for (let i = 0; i < pts.length; i++) {
    const d = pts[i].distanceToSquared(pos);
    if (d < bestD) {
      bestD = d;
      best = i;
    }
  }
  const a = best < pts.length - 1 ? best : best - 1;
  const b = a + 1;
  const tangent =
    b < pts.length && b >= 0
      ? pts[b].clone().sub(pts[a]).normalize()
      : new THREE.Vector3(0, 0, 1);
  if (tangent.lengthSq() === 0) tangent.set(0, 0, 1);
  return { progress: cum[best], tangent };
}

// continuousProgress returns the arc-length progress of `pos` as a CONTINUOUS
// function — it projects `pos` onto the nearest centreline SEGMENT (not the
// nearest vertex) and returns cum[seg] + t·segLen. progressAndTangent's
// nearest-VERTEX lookup quantises progress to cum[vertex], so a camera anchored
// to it teleports one segment-length forward at every vertex crossing —
// jerky the whole track (the regression Vlad reported in msg 2329). Projecting
// onto the segment makes progress advance smoothly, so the anchor glides.
export function continuousProgress(track: ProgressTrack, pos: THREE.Vector3): number {
  const { pts, cum } = track;
  if (pts.length < 2) return 0;
  let best = 0;
  let bestD = Infinity;
  let bestT = 0;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const abx = b.x - a.x, aby = b.y - a.y, abz = b.z - a.z;
    const len2 = abx * abx + aby * aby + abz * abz || 1e-9;
    let t = ((pos.x - a.x) * abx + (pos.y - a.y) * aby + (pos.z - a.z) * abz) / len2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const px = a.x + abx * t, py = a.y + aby * t, pz = a.z + abz * t;
    const dx = pos.x - px, dy = pos.y - py, dz = pos.z - pz;
    const d = dx * dx + dy * dy + dz * dz;
    if (d < bestD) { bestD = d; best = i; bestT = t; }
  }
  return cum[best] + bestT * (cum[best + 1] - cum[best]);
}

// pointAtArc returns the world point at arc length `s` along the centreline,
// linearly interpolating within the containing segment (clamped to [0,total]).
// Unlike progressAndTangent's nearest-POINT lookup this is a continuous function
// of `s`, so a smoothly-advancing arc length yields smooth camera motion.
export function pointAtArc(track: ProgressTrack, s: number): THREE.Vector3 {
  const { pts, cum, total } = track;
  if (pts.length === 0) return new THREE.Vector3();
  if (s <= 0) return pts[0].clone();
  if (s >= total) return pts[pts.length - 1].clone();
  let lo = 0;
  let hi = cum.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cum[mid] <= s) lo = mid;
    else hi = mid - 1;
  }
  const segLen = cum[lo + 1] - cum[lo] || 1;
  const f = (s - cum[lo]) / segLen;
  return pts[lo].clone().lerp(pts[lo + 1], f);
}

// sampleTrackAtArc returns the centreline point at arc length `s` plus a WINDOWED
// tangent (the chord from s−w to s+w). The window averages out the per-segment
// tangent steps that a single-segment finite difference produces, so the camera
// standoff direction turns smoothly through bends instead of snapping at each
// vertex (Vlad msg 2323 #1 — «дёрганье камеры… резкое приближение и отдаление»).
export function sampleTrackAtArc(track: ProgressTrack, s: number): { pos: THREE.Vector3; tan: THREE.Vector3 } {
  const pos = pointAtArc(track, s);
  if (track.total <= 0) return { pos, tan: new THREE.Vector3(0, 0, 1) };
  const w = Math.min(10, Math.max(0.5, track.total * 0.03));
  const ahead = pointAtArc(track, Math.min(track.total, s + w));
  const behind = pointAtArc(track, Math.max(0, s - w));
  const tan = ahead.sub(behind);
  if (tan.lengthSq() === 0) tan.set(0, 0, 1);
  tan.normalize();
  return { pos, tan };
}

// smoothstep eases from 0 at edge0 to 1 at edge1 (clamped).
export function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 === edge0) return x < edge0 ? 0 : 1;
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export interface RigOptions {
  bunchSpan: number; // arc-length spread below which the field is "bunched"
  spreadSpan: number; // spread at/above which we fully chase
}

export const DEFAULT_RIG: RigOptions = { bunchSpan: 6, spreadSpan: 26 };

export interface RigResult {
  position: THREE.Vector3;
  look: THREE.Vector3;
  weight: number; // 0 = top-down, 1 = angled-chase
  prog?: number; // lead arc-length actually used (computeLeadAheadRig) — feed back as progHint next frame
}

// computeRig returns the target camera position + look point for the given
// visible marble positions. The caller eases the live camera toward these so
// cuts between the two rigs are smooth rather than snapping.
export function computeRig(positions: THREE.Vector3[], track: ProgressTrack, opts: RigOptions = DEFAULT_RIG): RigResult | null {
  if (positions.length === 0) return null;

  const centroid = new THREE.Vector3();
  let leaderI = 0;
  let leaderProg = -Infinity;
  let minProg = Infinity;
  let maxProg = -Infinity;
  let leaderTangent = new THREE.Vector3(0, 0, 1);

  for (let i = 0; i < positions.length; i++) {
    centroid.add(positions[i]);
    const { progress, tangent } = progressAndTangent(track, positions[i]);
    if (progress > leaderProg) {
      leaderProg = progress;
      leaderI = i;
      leaderTangent = tangent;
    }
    if (progress < minProg) minProg = progress;
    if (progress > maxProg) maxProg = progress;
  }
  centroid.multiplyScalar(1 / positions.length);
  const leaderPos = positions[leaderI];

  // Blend weight: spread of the field OR steepness of the leader's descent.
  const spread = maxProg - minProg;
  const wSpread = smoothstep(opts.bunchSpan, opts.spreadSpan, spread);
  const wSteep = smoothstep(0.35, 0.8, -leaderTangent.y); // tangent points down-course
  const weight = Math.max(wSpread, wSteep);

  // Focus point: leader-biased centroid so the lead is centred while the pack
  // still frames.
  const focus = centroid.clone().lerp(leaderPos, 0.5);

  // TOP-DOWN: high above the focus, slightly behind, looking down and forward.
  const topPos = focus.clone().add(new THREE.Vector3(0, 22, -7));
  const topLook = focus.clone().add(new THREE.Vector3(0, -2, 5));

  // ANGLED-CHASE: behind-and-above the leader along the course, looking ahead
  // down-course (and a touch down so drops fall away dramatically).
  const tan = leaderTangent.clone();
  const chasePos = leaderPos.clone().addScaledVector(tan, -16).addScaledVector(UP, 7);
  const chaseLook = leaderPos.clone().addScaledVector(tan, 10).addScaledVector(UP, -2);

  const position = topPos.lerp(chasePos, weight);
  const look = topLook.lerp(chaseLook, weight);

  // FINISH TURNAROUND: once the leader is at the line, swing the camera around to
  // FACE the incoming field — sit just past/below the finish and look back
  // up-course at the centroid, so the marbles that already crossed and the ones
  // still arriving are all on screen as they drop into the perpendicular podium
  // (SP9 D-C). Vlad rejected the broadside-far variant — it pulled too far back at
  // some field spans and gave ugly oblique side angles — and asked for this
  // turnaround restored. Engages over the last few percent of the course so it
  // eases in rather than cutting.
  //
  // SP9 #144 (Vlad msg 1478 — «после разворота на финише камера находится там
  // ниже трека и только через пару секунд устанавливается на верную позицию
  // перед финальным подиумом»): the original used the full 3D `leaderTangent`.
  // On vertical@v4+ the centreline plunges into a near-vertical funnel before
  // the line, so on the last few percent leaderTangent ≈ (0, -1, 0). That made
  // `finishPos = leader + (0,-12,0) + (0,5,0) = leader + (0,-7,0)` — the
  // camera sank ~7u BELOW the leader, behind/under the chute floor. Once the
  // leader actually crossed and FINALE_PODIUM took over with troughFraming
  // (sits above-and-side of the trough), the FSM lerp eased the camera up
  // over the ~500ms SNAP envelope plus the steady 0.10 — the "couple of
  // seconds at the wrong angle" Vlad saw. Fix: use the HORIZONTAL projection
  // of the tangent (same discipline finaleFraming uses with `dirH`), so the
  // finish boom sits ahead of the leader on the SAME level (lifted by UP*5),
  // never beneath the track regardless of how steep the descent is.
  if (track.total > 0) {
    const wFinish = smoothstep(0.94, 0.995, leaderProg / track.total);
    if (wFinish > 0) {
      const tanH = new THREE.Vector3(leaderTangent.x, 0, leaderTangent.z);
      if (tanH.lengthSq() === 0) tanH.set(0, 0, 1);
      tanH.normalize();
      const finishPos = leaderPos.clone().addScaledVector(tanH, 12).addScaledVector(UP, 5);
      position.lerp(finishPos, wFinish);
      look.lerp(centroid, wFinish);
    }
  }

  return { position, look, weight };
}

// computeLeadAheadRig rides the camera IN FRONT OF the leader (down-course) and
// looks BACK up-course at the leader + the trailing field — the whole race, from
// start to finish, with NO turnaround/rotation (Vlad msg 2090 — «пусть она едет
// перед лидером, а не за ним. От начала до конца»). The camera sits `AHEAD` units
// down-course of the leader along the centreline tangent and `HEIGHT` above, so
// the leader (and the pack behind it) roll toward the lens; at the finish the
// same pose looks back at the staircase as the marbles descend and line up — the
// finale needs no separate rotated framing. Pure/testable (no scene/renderer).
// Far enough that the leader stays comfortably framed at any speed (Vlad msg
// 2094 — «достаточно далеко так что бы лидера была видна всегда, в независимости
// от скорости»): the camera always LOOKS at the leader (so it's centred no
// matter the camera's lag), and this large down-course lead keeps the eased
// camera ahead of even a fast leader so the leader never passes the lens.
//
// Vlad msg 2124 («камера по прежнему слишком близко к лидеру. Есть моменты когда
// он уходит за пределы видимости… Отодвинь ее в два раза от текущего расстояния»):
// the leader still occasionally left frame on the sharpest tangent swings, where
// the eased camera lags the look-back target. DOUBLED the standoff (20→40, 8→16)
// — same viewing angle, but the leader now subtends half the angular size, so the
// same lag leaves it well inside the frame. Distance |offset| 21.5 → 43 (×2).
const LEAD_AHEAD = 40; // units down-course the camera leads the leader (2× of 20, msg 2124)
const LEAD_HEIGHT = 16; // units above the leader (2× of 8, msg 2124)
// The FINALE freeze (Vlad msg 2094) holds the same lead-ahead pose, but the 2124
// doubling — needed so the MOVING leader never leaves frame at speed — pushed the
// static finish lineup too far to read (the winner shrank to a distant dot). The
// finale frames a STATIONARY lineup and can never "lose" the leader, so it doesn't
// need the race standoff; it keeps the pre-2124 distance so the winner + finishing
// order read big. (Vlad 2124 follow-up: race far, finale near — decoupled.)
export const FINALE_AHEAD = 20;
export const FINALE_HEIGHT = 8;
export function computeLeadAheadRig(
  positions: THREE.Vector3[],
  track: ProgressTrack,
  ahead: number = LEAD_AHEAD,
  height: number = LEAD_HEIGHT,
  progHint: number = -1,
): RigResult | null {
  if (positions.length === 0) return null;
  // Leader = the FURTHEST arc-length progress. The arc length itself is
  // continuous across an overtake (the new leader already has ≥ the old
  // leader's progress by definition of max), so anchoring to it — rather than
  // to a specific marble's 3D position — means a lead change no longer
  // teleports the camera sideways (Vlad msg 2323 #1; races are tuned for 1–5
  // lead changes, msg 1648, so this fired several times per race).
  let leaderProg = -Infinity;
  let leaderI = 0;
  for (let i = 0; i < positions.length; i++) {
    // CONTINUOUS progress (segment projection), not progressAndTangent's
    // vertex-quantised cum[best] — the latter made the anchor teleport one
    // segment-length per vertex crossing, i.e. jerky the whole track
    // (Vlad msg 2329 «камера стала двигаться рывками … все время»).
    const progress = continuousProgress(track, positions[i]);
    if (progress > leaderProg) {
      leaderProg = progress;
      leaderI = i;
    }
  }

  // Degenerate track (no centreline / zero length): fall back to anchoring on
  // the lead marble directly so a point-less course still gets a usable shot.
  if (track.total <= 0 || track.pts.length < 2) {
    const leaderPos = positions[leaderI];
    const { tangent } = progressAndTangent(track, leaderPos);
    const position = leaderPos.clone().addScaledVector(tangent, ahead).addScaledVector(UP, height);
    const look = leaderPos.clone().addScaledVector(UP, 1.0);
    return { position, look, weight: 1, prog: progHint };
  }

  // Temporal clamp on the lead arc-length (Vlad msg 2334 — residual occasional
  // jitter): the FRONT of a race only moves FORWARD, and can't leap implausibly
  // far in one frame. Near a bend/switchback a marble can sit between two
  // centreline segments and continuousProgress' nearest-segment pick flips,
  // spiking leaderProg backward or far forward for a single frame → a one-frame
  // camera lurch. progHint (last frame's used value) lets us reject a backward
  // spike and cap a forward leap while passing genuine advance straight through.
  if (progHint >= 0) {
    if (leaderProg < progHint) leaderProg = progHint; // never regress
    else {
      const maxLeap = Math.max(2, track.total * 0.03); // ≫ a real per-frame advance
      if (leaderProg > progHint + maxLeap) leaderProg = progHint + maxLeap;
    }
  }

  // Anchor the camera to the CENTRELINE at the lead arc-length, with a windowed
  // (smooth) tangent. Use the HORIZONTAL tangent for the standoff so a steep
  // funnel/drop can't tip the camera below the track (same discipline the
  // finish boom uses) — height alone controls how far above it sits.
  const { pos: anchor, tan } = sampleTrackAtArc(track, leaderProg);
  const tanH = new THREE.Vector3(tan.x, 0, tan.z);
  if (tanH.lengthSq() === 0) tanH.copy(tan);
  tanH.normalize();
  // Camera leads down-course (anchor + tanH·ahead) and looks BACK up-course at
  // the anchor, so the leader (≈ at the anchor, only a small lateral offset off
  // the centreline) is centred and the trailing field fills the up-course frame
  // (Vlad msg 2090). Constant standoff ⇒ on-screen speed tracks TRUE speed, so
  // the camera no longer makes a steady leader look like it accelerates
  // (msg 2323 #3a). Looking at the smooth centreline (not the jittery marble)
  // keeps the leader from drifting off-frame (#2).
  const position = anchor.clone().addScaledVector(tanH, ahead).addScaledVector(UP, height);
  const look = anchor.clone().addScaledVector(UP, 1.0);
  return { position, look, weight: 1, prog: leaderProg };
}

// finaleOrbit is the PHASE-A finish shot (Vlad 2026-05-23): a hero orbit that keeps
// the LEADER marble dead-centre and never lets it leave frame while the camera
// "drives around" it — from behind (chase) to in front (turnaround). `orbitT`∈[0,1]
// drives a half-circle sweep around the leader's vertical axis: 0 = behind (up-course
// side), 1 = in front (down-course side), passing through the flank at 0.5. Driven by
// the leader's settling progress so the camera swings round to face the oncoming
// top-3 finish exactly as they arrive, making that finish unambiguous. Pure/testable.
export function finaleOrbit(
  leader: [number, number, number],
  downDir: [number, number, number],
  radius: number,
  height: number,
  orbitT: number,
): { position: THREE.Vector3; look: THREE.Vector3 } {
  const dirH = new THREE.Vector3(downDir[0], 0, downDir[2]);
  if (dirH.lengthSq() === 0) dirH.set(0, 0, 1);
  dirH.normalize();
  const t = Math.min(1, Math.max(0, orbitT));
  const ang = t * Math.PI; // 0 → behind, π → in front, through the flank
  const cos = Math.cos(ang);
  const sin = Math.sin(ang);
  // Start behind the leader (−dirH) and rotate that offset about +Y by `ang`:
  // (x',z') = (x·cos + z·sin, −x·sin + z·cos).
  const bx = -dirH.x;
  const bz = -dirH.z;
  const hx = bx * cos + bz * sin;
  const hz = -bx * sin + bz * cos;
  const leaderV = new THREE.Vector3(leader[0], leader[1], leader[2]);
  const position = leaderV
    .clone()
    .add(new THREE.Vector3(hx, 0, hz).multiplyScalar(radius))
    .addScaledVector(UP, height);
  return { position, look: leaderV.clone() };
}

// TroughFramingInput is the geometry of the SP9 #45 wire-rail finale the side-on
// finish shot must contain: the wire's two endpoints (LEFT at −halfWidth, RIGHT
// at +halfWidth with the lip) and the iris MOUTH at the top of the column. All
// three are full world points (not just Y) because they span the wire's full
// along-side extent and the camera must size around the wire's actual width.
// (Field names are historical — `entry` is the wire's LEFT end, `lip` is the RIGHT
// end with the wire-lip stopper; the framing only cares about side/y extents.)
export interface TroughFramingInput {
  entry: [number, number, number]; // wire's LEFT end (−side, at the U-turn height)
  lip: [number, number, number]; // wire's RIGHT end (+side, at the lip stopper, lowest)
  mouth: [number, number, number]; // iris mouth (the track end, top of the column)
  downDir: [number, number, number]; // final centerline tangent (horizontal projection used)
  marbleRadius: number;
  fovDeg: number; // camera VERTICAL field of view
  aspect: number; // viewport width / height
}

// troughFraming is the PHASE-B finish shot for the SP9 wire-rail finale: an end-on
// view of the wire (camera looks down the descent direction) so the wire lies
// left-to-right across the frame, the iris column reads top-to-bottom, and the
// LIP (with the winner packed against it) lands in the BOTTOM-RIGHT of the
// viewport (SP9 #55, Vlad msg 1077 — "разместить камеру так чтобы финальная
// губа была в правом нижнем углу игровой зоны и было видно весь подиум и
// подкатывающиеся шары"). The camera stands on the +flat flank (the empty
// space past where the track ends along the descent direction) so its
// world-right axis = +side = the wire's long axis pointing toward the lip.
// (Camera right-axis = view × UP; view = −flat; (−flat) × UP = +side, which
// equals sideAxis(downDir).) Standoff is sized from the asymmetric distance
// from the BIASED aim to the farthest content extent on each axis, with a
// margin so nothing kisses the frame edge.
//
// SP9 #55 redesign — target-NDC framing:
//   The previous bias-aim approach was a translation in disguise: shifting
//   the aim ALSO shifted the camera position by the same amount, so in the
//   projection nothing actually moved. To put the lip at a specific NDC
//   target (Vlad's "правом нижнем углу") we keep the camera POSITION at the
//   centred-fit pose and offset the LOOKAT — that's a pure rotation, which
//   actually translates content in NDC. The rotation amount is solved
//   analytically from the desired NDC: shift content right by Δx in NDC ⇒
//   rotate camera left by atan(Δx·tan(hHalf)) ⇒ lookAt shifts −side by
//   Δx·dist·tan(hHalf). Standoff is bumped (MARGIN=1.55) so the OPPOSITE
//   corners (iris, entry, floor) still fit after the rotation.
//
// Pure — no scene/renderer — so it is unit-tested by projecting the corners.
export function troughFraming(input: TroughFramingInput): { position: THREE.Vector3; look: THREE.Vector3 } {
  // SP9 #55 (Vlad msg 1078 — "можно камеру чуть отодвинуть что бы было видна
  // вся зона финиша"): MARGIN was 1.18 → 1.40 → 1.55. The extra slack is
  // needed because the target-NDC rotation pushes the OPPOSITE corner toward
  // the frame edge — at MARGIN=1.55 with TARGET_LIP_NDC_(X,Y)=(0.75,-0.75)
  // the worst-case floor projection sits at NDC ≈ -0.93 (still comfortably
  // in frame). Also makes the whole finish zone read with air, not crammed.
  const MARGIN = 1.55;
  const HEADROOM = 0.5; // world units of sky above the iris mouth
  const FLOOR_PAD = 0.4; // world units of air below the wire's lowest point
  const PITCH_DEG = 2; // near-level — the rotation does the framing work, not a tilt
  // SP9 #55 (msg 1077): where in the frame the LIP should project. Vlad's
  // sketch shows the arch+lip rectangle in the bottom-right CORNER.
  //
  // SP9 #56 (msg 1083 + red-arrow image — «уже лучше, но давай чуть влево
  // переместим изображение так что бы финальное отверстие для шаров был
  // ближе к центру игровой зоны»): the iris hole (= mouth, at the column's
  // side-mid) is RIGIDLY coupled to the lip via this rotation — mouth NDC.x =
  // TARGET_LIP_NDC_X − lipNdcXCentred. With the production geometry
  // lipNdcXCentred ≈ 0.577, so at X=0.75 the iris landed at NDC ≈ +0.17
  // (visibly right of centre). Lowering X to 0.60 puts the iris at NDC ≈
  // +0.023 (essentially centred — Vlad's ask), while the lip still sits at
  // NDC 0.60 → bottom-right region (just not deep-corner). Vlad praised the
  // earlier corner placement only to call for THIS adjustment — explicitly
  // accepting the lip moves left to satisfy the iris-centring request.
  const TARGET_LIP_NDC_X = 0.6;
  const TARGET_LIP_NDC_Y = -0.75;

  const flat = new THREE.Vector3(input.downDir[0], 0, input.downDir[2]);
  if (flat.lengthSq() === 0) flat.set(0, 0, 1);
  flat.normalize();
  // side = cross(UP, flat) (matches finaleLineup.sideAxis). The WIRE lies along
  // this axis (SP9 #43); standing on the +flat flank makes screen-right = +side =
  // the lip end of the wire.
  const side = new THREE.Vector3(flat.z, 0, -flat.x);

  const entry = new THREE.Vector3(input.entry[0], input.entry[1], input.entry[2]);
  const lip = new THREE.Vector3(input.lip[0], input.lip[1], input.lip[2]);
  const mouth = new THREE.Vector3(input.mouth[0], input.mouth[1], input.mouth[2]);
  // Project content extents onto the (side, up) plane the camera sees.
  const sideMouth = mouth.dot(side);
  const sideEntry = entry.dot(side);
  const sideLip = lip.dot(side);
  const sideMin = Math.min(sideMouth, sideEntry, sideLip);
  const sideMax = Math.max(sideMouth, sideEntry, sideLip);
  const sideMid = (sideMin + sideMax) / 2;
  const sideHalfSpan = (sideMax - sideMin) / 2;

  // Vertical extents: from below the wire's lowest point (slot floor — both
  // wire endpoints sit at yBot per SP9 #47) up to the iris mouth plus headroom.
  const yFloor = Math.min(entry.y, lip.y);
  const yBottom = yFloor - input.marbleRadius - FLOOR_PAD;
  const yTop = mouth.y + HEADROOM;
  const yMid = (yBottom + yTop) / 2;
  const yHalfSpan = (yTop - yBottom) / 2;

  // CENTRED aim: the world coordinate at the centre of the content bounding
  // box. Camera POSITION will be computed from this so the camera physically
  // sits where it would for a symmetric, centred shot — only the LOOKAT
  // direction will be offset to translate content within the frame.
  const mid = new THREE.Vector3()
    .addScaledVector(entry, 0.5)
    .addScaledVector(lip, 0.5);
  const midShift = sideMid - mid.dot(side);
  mid.addScaledVector(side, midShift);
  const centredAim = new THREE.Vector3(mid.x, yMid, mid.z);

  // Standoff for centred framing. halfH/halfV use the symmetric extents
  // (sideHalfSpan/yHalfSpan) since the camera is centred; MARGIN adds room
  // for the rotation to push the opposite corner without clipping it.
  const halfH = sideHalfSpan + input.marbleRadius;
  const halfV = yHalfSpan;
  const vHalf = THREE.MathUtils.degToRad(input.fovDeg / 2);
  const hHalf = Math.atan(Math.tan(vHalf) * input.aspect);
  const dist = Math.max(halfH / Math.tan(hHalf), halfV / Math.tan(vHalf)) * MARGIN;

  // Project the LIP through the centred-aim camera to find its current NDC,
  // then compute the lookAt offset that rotates it to the TARGET NDC.
  // For a camera looking at centredAim at distance `dist`:
  //   point at (sideHalfSpan, lip.y) projects to NDC ≈
  //     ( sideHalfSpan / (dist·tan(hHalf)),  −(yMid−lip.y) / (dist·tan(vHalf)) )
  // The lookAt needs to rotate so this NDC becomes TARGET_LIP_NDC_(X,Y).
  // Rotation by Δ in NDC.x ⇔ lookAt shifts −side by Δ·dist·tan(hHalf).
  // Rotation by Δ in NDC.y ⇔ lookAt shifts +UP by −Δ·dist·tan(vHalf).
  const tanH = Math.tan(hHalf);
  const tanV = Math.tan(vHalf);
  const lipNdcXCentred = sideHalfSpan / (dist * tanH);
  const lipNdcYCentred = -(centredAim.y - lip.y) / (dist * tanV);
  const ndcShiftX = TARGET_LIP_NDC_X - lipNdcXCentred;
  const ndcShiftY = TARGET_LIP_NDC_Y - lipNdcYCentred;
  const lookSideShift = -ndcShiftX * dist * tanH; // negative side = rotate camera LEFT, content RIGHT
  const lookYShift = -ndcShiftY * dist * tanV; // positive UP = rotate camera UP, content DOWN

  const lookAt = centredAim.clone();
  lookAt.addScaledVector(side, lookSideShift);
  lookAt.y += lookYShift;

  // Stand on the +flat flank (past where the track ends, looking back across the
  // descent direction at the perpendicular trough) at `dist`, lifted slightly by
  // PITCH_DEG. Position is anchored to centredAim — the lookAt offset above
  // rotates the view to land the lip on the target NDC without moving the camera.
  const pitch = THREE.MathUtils.degToRad(PITCH_DEG);
  const stand = flat.clone(); // +flat, the empty downstream-of-end direction
  const position = centredAim
    .clone()
    .addScaledVector(stand, Math.cos(pitch) * dist)
    .addScaledVector(UP, Math.sin(pitch) * dist);
  return { position, look: lookAt };
}

// finaleLookBlend keeps the camera looking at the LEADER during the brief
// settling window between Phase A (orbit around the still-finishing leader)
// and Phase B (static trough framing with the lip in the bottom-right), then
// eases the look point to the static trough lookAt. `settledness` ∈ [0,1] is
// the leader's progress along its podium path: 0 = just crossed the finish
// line (still rolling down the slide / U-turning), 1 = fully settled in its
// slot against the arch.
//
// SP9 #57 (Vlad msg 1107 — "камера в конце разворачивается поздно и теряет
// на какое то время лидера"): the previous Race3D Phase-B handoff snapped
// lookTarget from the leader's live position to the static troughFraming
// lookAt the instant the leader's fin-flag flipped, then lerped at 0.05. The
// lerp window (~20 frames at 60fps ≈ 0.33s) was long enough for the still-
// rolling leader to slide out of frame while the camera turned toward its
// wide framing. Blending the look point by settledness keeps the leader in
// frame throughout the rotation — the camera POSITION can still ease toward
// the wide composition early, but its AIM follows the leader until the
// leader is parked, at which point the trough composition takes over.
//
// Pure (no scene/renderer); the Race3D render loop computes settledness from
// the leader's podium-path progress and passes the static look from
// troughFraming as `staticLook`.
export function finaleLookBlend(
  leader: [number, number, number],
  staticLook: THREE.Vector3,
  settledness: number,
): THREE.Vector3 {
  const t = Math.min(1, Math.max(0, settledness));
  const leaderV = new THREE.Vector3(leader[0], leader[1], leader[2]);
  return leaderV.lerp(staticLook, t);
}
