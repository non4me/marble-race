// finaleLineup is the pure math for the finish-line CHUTE: once the race is run,
// the finished marbles peel off the line and roll into a single-file trough so
// the final order reads at a glance (Vlad #1003 — "выстраивались в одну линию где
// чётко было бы видно финальную очередность забега"). It is a PRESENTATION of the
// already-decided result: the slot a marble takes is its index in the
// authoritative `Outcome.Finish`, so the 3D lineup and the Standings panel agree
// by construction (both read the same finish order) — no re-derivation, zero
// fairness impact. Kept free of three.js so it is unit-testable in isolation; the
// renderer (Race3D) feeds it the finish point + down-course direction and eases
// each finished marble toward its slot.

export type Vec3 = [number, number, number];

// lineupOrder returns the full marble-id ordering (1-based, winner first) the
// chute lines up by. It is the authoritative `finishOrder` when present; any ids
// it omits (a defensive guard against a short/partial outcome) are appended in
// ascending id order so every marble still gets a distinct slot.
export function lineupOrder(finishOrder: number[] | undefined, count: number): number[] {
  const ids = Array.from({ length: count }, (_, i) => i + 1);
  if (!finishOrder || finishOrder.length === 0) return ids;
  const seen = new Set(finishOrder);
  const tail = ids.filter((id) => !seen.has(id));
  return [...finishOrder, ...tail];
}

// slotIndexForId gives the chute slot (0 = winner, nearest the aperture) a marble
// id takes, from the finish order.
export function slotIndexForId(finishOrder: number[] | undefined, id: number, count: number): number {
  const order = lineupOrder(finishOrder, count);
  const idx = order.indexOf(id);
  return idx < 0 ? count - 1 : idx;
}

// chuteSlots lays `count` single-file slot centres down-course of the finish point
// `end`, marching along `dir` (normalized here so the caller can pass the raw
// centerline tangent). Adjacent slots sit one ball diameter plus `gap` apart, so
// the doubled r=0.8 balls queue nose-to-tail with a hair of daylight between them.
// Slot 0 (the winner) is closest to the line. `start` is how far down-course slot 0
// sits from `end`; it defaults to one spacing, but the renderer passes a larger
// value so the winner clears the finish-ring torus instead of hiding behind it.
export function chuteSlots(end: Vec3, dir: Vec3, count: number, radius: number, gap = 0.3, start?: number): Vec3[] {
  const len = Math.hypot(dir[0], dir[1], dir[2]) || 1;
  const ux = dir[0] / len;
  const uy = dir[1] / len;
  const uz = dir[2] / len;
  const spacing = 2 * radius + gap;
  const first = start ?? spacing;
  const slots: Vec3[] = [];
  for (let i = 0; i < count; i++) {
    const d = first + spacing * i;
    slots.push([end[0] + ux * d, end[1] + uy * d, end[2] + uz * d]);
  }
  return slots;
}

// ── Iris funnel → wire rail (SP9 #44+#45+#54, Vlad msgs 1032/1034/1071) ──────
// The finale Vlad drew (msg 1071): marbles drop through a SPIRAL IRIS at the
// track end, fall through a hole onto a thin WIRE RAIL that descends in a
// DIAGONAL SLIDE down-and-LEFT from the iris-flanks, wraps around a SEMI-CIRCULAR
// U-BEND at the LEFT end (so the marble "rolls down to the end LEFT and there
// turns around"), runs horizontally RIGHT along a FLOOR where the marbles queue
// nose-to-tail, and curls UP into a SEMI-CIRCULAR ARCH at the RIGHT end (the
// lip the winner packs against). All cosmetic presentation of Outcome.Finish;
// geometry/physics untouched.
//
// History: #42 boxed trough → #43 perpendicular trough → #44 spiral iris funnel
// (msg 1032) → #45 wire rail with hairpin (msg 1034) → #47/#48 flat-bottom U +
// thicker wire + marble-rides-above-rail (msgs 1040/1042) → #49 two parallel
// rails for cradle visibility (msg 1050) → #50 iris-flanking rail anchors +
// closed-loop ends (msg 1055) → #51 vertical-leg + horizontal-floor swap-in
// for the diagonal swoop (msg 1061) → #54 (msg 1071, current) replaces the
// vertical-leg + sharp-corner shape with the diagonal slide + ROUNDED bends
// Vlad sketched. The marble now physically "rolls down" the rails to the
// LEFT U-bend, U-turns there, then rolls back RIGHT to its slot.

// TroughDims are the spans of the iris → wire-rail finale.
export interface TroughDims {
  funnelDrop: number; // iris mouth → spout exit (straight vertical drop the marble takes through the hole)
  descent: number; // spout exit → wire's FLOOR level yBot (vertical span the slide+U cover)
  halfWidth: number; // floor's lateral half-extent — floor runs from −halfWidth (U-exit) to +halfWidth (arch-entry/lip)
  // SP9 #76 (Vlad msg 1160 — «зону упора сместить чуть правее»): asymmetric
  // RIGHT-side queue overrun past the visible arch base. Slot 0 (winner) sits
  // `lipPad − lipGap` PAST +halfWidth along +side (vs. `−lipGap` without it),
  // so the winner physically docks under the arch's overhang. Geometry of the
  // wire rail itself (wirePath / wireRails) is UNCHANGED — only the resting
  // slots move. Default 0 preserves the SP9 #54 baseline lineup. PodiumDims
  // carries the same value to relax its right wall in sync (clampWalls).
  lipPad?: number;
}

// WIRE_R is the tube radius of the rendered wire rail (Race3D feeds this to
// TubeGeometry). Kept here so the marble-RIDE offset — the vertical gap a marble
// sits above the rails' centreline so its surface touches the rails — stays in
// sync with the rendered tubes without the math file importing three.js.
// SP9 #47 bumped this from 0.06 (near-invisible) to 0.10 per Vlad msg 1040.
export const WIRE_R = 0.10;

// RAIL_SEP_HALF is the half-separation between the TWO parallel rails along the
// `flat` (descent) axis. SP9 #49 (Vlad msg 1050 — "сделай что бы было видно обе
// рельсы"): the single wire became two rails running side-by-side along the
// wire's long axis, with the marble cradled BETWEEN them like a train wheel on
// tracks. Each rail is offset by ±RAIL_SEP_HALF from the centreline.
// Cradle constraint: must be < (radius + WIRE_R) or the marble falls through.
// 0.40 keeps the marble sitting high (most of ball above the rails per #48) while
// leaving both rails visible from the camera (≈0.30 of each rail sticks out past
// the marble silhouette on each side).
export const RAIL_SEP_HALF = 0.40;

// IRIS_ANCHOR_RATIO is the rail's iris-anchor flat-offset as a multiple of the
// marble radius. SP9 #50 (Vlad msg 1055 — "рельсы должны начинаться по бокам от
// входного отверстия воронки"): the rails BEGIN at the iris-hole rim — each
// rail anchors at the iris LEVEL (end.y) on the flat-axis side of the central
// hole, then descends alongside the spout. The iris hole radius in Race3D's
// buildFinalePodium is neckR · 1.15 = (radius · 1.15) · 1.15 = radius · 1.3225,
// so 1.35 places the rail anchor JUST PAST the hole rim (visible flanking).
export const IRIS_ANCHOR_RATIO = 1.35;

// SLIDE_END_LIFT is how far ABOVE the floor yBot the slide-end / U-bend ENTRY
// sits, as a multiple of U_RADIUS. 2.0 means the slide ends 2·uR above the
// floor; the U-bend (a 180° semi-circle of radius uR) drops the rail down 2·uR
// to floor level and reverses its direction from going LEFT-horizontal at the
// slide end to going RIGHT-horizontal at the floor entry. A true semicircle
// requires entry and exit tangents to be opposite, which constrains this lift
// to exactly 2·uR.
const SLIDE_END_LIFT = 2.0;

// U_RADIUS is the LEFT semi-circular U-bend arc radius. ARCH_RADIUS is the
// RIGHT semi-circular arch arc radius. Both expressed in world units. Chosen
// 1.0 = larger than the marble radius (0.8) so each marble physically passes
// through the U-bend with clearance, and large enough that the bends read as
// generous half-circles in the camera frame rather than tight kinks.
export const U_RADIUS = 1.0;
export const ARCH_RADIUS = 1.0;

// N_ARC is how many sample points the semi-circular arcs (U-bend, arch) are
// quantized into for the centreline polyline. CatmullRom interpolates smoothly
// between them; 6 samples per 180° (≈30°/segment) keeps the rendered curve
// visibly clean while keeping the waypoint count tractable for tests.
const N_ARC = 6;

// cradleRise returns the vertical gap from rail-centreline plane to marble centre
// when a sphere of radius `r` rests cradled between two parallel rails (radius
// WIRE_R) offset ±RAIL_SEP_HALF horizontally. Contact-point geometry: marble
// centre is `r + WIRE_R` from each rail's axis, so the vertical leg of that
// right triangle is sqrt((r+WIRE_R)² − RAIL_SEP_HALF²). Used by troughSlots and
// troughPath in place of the SP9 #47 single-rail ride (r + WIRE_R) so the
// marble-centre Y matches the new two-rail geometry exactly.
export function cradleRise(radius: number): number {
  const reach = radius + WIRE_R;
  return Math.sqrt(reach * reach - RAIL_SEP_HALF * RAIL_SEP_HALF);
}

// wirePath returns the multi-waypoint CENTRELINE polyline tracing the wire's
// SLIDE → U-BEND → FLOOR → ARCH shape (SP9 #54, Vlad msg 1071 — "Шар по рельсам
// должен скатываться до конца ВЛЕВО и потом там разворачиваться и выкатываться
// на подиум ... делай загибы рельс полукруглыми"). The rails themselves are this
// shifted by ±RAIL_SEP_HALF along `flat` (see wireRails). The marble's CENTRE
// rides cradleRise(r) above this plane (see troughPath).
//
// Layout in the (side, up) plane (side = horizontal axis perpendicular to descent):
//   1. NECK (wp0) at iris spout exit, s=0, y=yNeck (= end.y − funnelDrop).
//   2. SLIDE: straight diagonal from NECK down-and-LEFT to slide end at
//      (s=−halfWidth, y=yBot + 2·U_RADIUS). 2 intermediate waypoints + endpoint.
//      Going LEFT-HORIZONTAL at the endpoint so the U-bend tangent matches.
//   3. U-BEND: 180° semi-circle in the (side, up) plane, centre at
//      (s=−halfWidth, y=yBot + U_RADIUS), radius U_RADIUS. Goes CCW from
//      top entry (θ=π/2, tangent −side) through LEFT (θ=π, tangent −up) to
//      bottom exit (θ=3π/2, y=yBot, tangent +side). Sampled at N_ARC sub-angles
//      so CatmullRom traces a clean half-circle, not a stretched ellipse.
//   4. FLOOR: horizontal run at y=yBot from U-exit (s=−halfWidth) to arch
//      entry (s=+halfWidth). One midpoint at (s=0, y=yBot) so CatmullRom
//      between the U and arch arcs stays straight instead of bowing.
//   5. ARCH: 180° semi-circle in the (side, up) plane, centre at
//      (s=+halfWidth, y=yBot + ARCH_RADIUS), radius ARCH_RADIUS. Goes CCW
//      from floor entry (θ=3π/2, tangent +side) through RIGHT (θ=2π=0,
//      tangent +up) to top terminus (θ=π/2, y=yBot + 2·ARCH_RADIUS,
//      tangent −side). The winner packs against the BASE of this arch.
//
// History: pre-#54 the descent was a vertical column at iris-x followed by a
// right-angle turn into the floor (#51 reverted #50's swoopy diagonal swoop
// to a clean vertical leg). Vlad msg 1071 flagged the vertical leg as wrong
// ("Сейчас у тебя они прямо падают вниз (что за бред)") and re-introduced
// the diagonal slide, but with ROUNDED bends — both the U-bend and arch are
// now true semi-circles (not the sharp right-angle corner of #51).
export function wirePath(end: Vec3, downDir: Vec3, dims: TroughDims): Vec3[] {
  const side = sideAxis(downDir);
  const yNeck = end[1] - dims.funnelDrop;
  const yBot = yNeck - dims.descent;
  const halfW = dims.halfWidth;
  const uR = U_RADIUS;
  const archR = ARCH_RADIUS;

  // pt(s, y): centreline waypoint at side-coord `s` (along the wire's long axis)
  // and world-up height `y`. Translates back into world (x, y, z) by walking
  // along `side` from `end`.
  const pt = (s: number, y: number): Vec3 => [end[0] + side[0] * s, y, end[2] + side[2] * s];

  const wp: Vec3[] = [];

  // 1. NECK: iris spout exit on the centreline (s=0, y=yNeck). The rail's
  //    centreline starts here; the per-rail irisAnchor + neckFlank waypoints
  //    sit upstream of this on each side (added in wireRails).
  wp.push(pt(0, yNeck));

  // 2. SLIDE: straight diagonal from NECK to slide-end. Slide-end is
  //    (−halfW, yBot + SLIDE_END_LIFT·uR) — at U-bend ENTRY (= U's top, going
  //    LEFT-horizontal). 2 evenly-spaced intermediates so CatmullRom doesn't
  //    bend the slide into a curve.
  const slideEndY = yBot + SLIDE_END_LIFT * uR;
  for (let k = 1; k <= 3; k++) {
    const f = k / 3;
    wp.push(pt(-halfW * f, yNeck + (slideEndY - yNeck) * f));
  }
  // wp[3] is now the slide endpoint at (−halfW, slideEndY) — going LEFT-horizontal
  // at the next segment's tangent (matches U-bend top tangent).

  // 3. U-BEND: 180° semicircle, centre (−halfW, yBot + uR), radius uR. Sampled
  //    at k=1..N_ARC sub-angles from θ=π/2 (top, just covered by slide endpoint)
  //    through θ=π (left, lowest LEFT-ward extent) to θ=3π/2 (bottom = floor
  //    level, going RIGHT-horizontal). Skip k=0 because slide endpoint already
  //    covers θ=π/2.
  const uCs = -halfW;
  const uCy = yBot + uR;
  for (let k = 1; k <= N_ARC; k++) {
    const θ = Math.PI / 2 + (k / N_ARC) * Math.PI;
    wp.push(pt(uCs + uR * Math.cos(θ), uCy + uR * Math.sin(θ)));
  }
  // wp[3 + N_ARC] is now the U-exit at (−halfW, yBot) — going RIGHT-horizontal.

  // 4. FLOOR: horizontal mid-waypoint at (0, yBot). Keeps CatmullRom flat
  //    between the U-exit (last U waypoint) and arch-entry (first arch
  //    waypoint); without it the smoothing curves the floor between two
  //    nearby curved arc samples.
  wp.push(pt(0, yBot));

  // 5. ARCH: 180° semicircle, centre (+halfW, yBot + archR), radius archR.
  //    Sampled at k=0..N_ARC sub-angles from θ=3π/2 (entry at floor going
  //    RIGHT) through θ=2π (rightmost extent) to θ=5π/2 = π/2 (top terminus
  //    at y=yBot + 2·archR, going LEFT-horizontal). Include k=0 so the arch
  //    entry waypoint is the floor-end where the winner packs.
  const aCs = +halfW;
  const aCy = yBot + archR;
  for (let k = 0; k <= N_ARC; k++) {
    const θ = (3 * Math.PI) / 2 + (k / N_ARC) * Math.PI;
    wp.push(pt(aCs + archR * Math.cos(θ), aCy + archR * Math.sin(θ)));
  }
  // wp last is the arch terminus at (+halfW, yBot + 2·archR).

  return wp;
}

// wireRails returns the two RAIL polylines tracing wirePath shifted ±RAIL_SEP_HALF
// along `flat`, with the per-rail iris-flank prefix (irisAnchor + neckFlank)
// prepended. The iris-flank prefix sits at ±aHalf = ±(radius · IRIS_ANCHOR_RATIO)
// — wider than the cradle separation so the rails visibly emerge from the iris
// hole rim, then CatmullRom smooths the aHalf → sHalf taper between neckFlank
// (last prefix waypoint) and the first wirePath waypoint (= centreline neck,
// shifted by ±sHalf to cradle width). `near` is shifted along −flat (camera
// side), `far` along +flat. Length = 2 (prefix) + wirePath.length.
//
// Per-rail waypoint layout (with N_ARC=6 → wirePath = 18 wps → rails = 20 wps):
//   wp0 irisAnchor  — at iris LEVEL (end.y), flat-offset ±aHalf.
//   wp1 neckFlank   — at spout exit (end.y − funnelDrop), SAME ±aHalf.
//   wp2..wp19       — wirePath[0..17] shifted by ±sHalf (cradle width).
//                     wp2 (= wirePath neck) shares y with wp1 but narrows
//                     from aHalf to sHalf, so the CatmullRom curves inward
//                     to cradle width as the rails leave the iris column.
export function wireRails(end: Vec3, downDir: Vec3, radius: number, dims: TroughDims): { near: Vec3[]; far: Vec3[] } {
  const f = flatDir(downDir);
  const base = wirePath(end, downDir, dims);
  const sHalf = RAIL_SEP_HALF;
  const aHalf = radius * IRIS_ANCHOR_RATIO;
  const shift = (sign: number): Vec3[] => {
    const sgnA = sign * aHalf;
    const sgnS = sign * sHalf;
    const irisAnchor: Vec3 = [end[0] + f[0] * sgnA, end[1], end[2] + f[2] * sgnA];
    const neckFlank: Vec3 = [base[0][0] + f[0] * sgnA, base[0][1], base[0][2] + f[2] * sgnA];
    const tail = base.map((p): Vec3 => [p[0] + f[0] * sgnS, p[1], p[2] + f[2] * sgnS]);
    return [irisAnchor, neckFlank, ...tail];
  };
  return { near: shift(-1), far: shift(+1) };
}

// flatDir returns the unit HORIZONTAL projection of `downDir` — the descent
// direction projected onto the ground plane. The wire's long axis (where the
// marbles queue) is PERPENDICULAR to this (= sideAxis); `flat` is the
// rail-separation axis (depth between the two parallel rails).
function flatDir(downDir: Vec3): Vec3 {
  const dx = downDir[0];
  const dz = downDir[2];
  const l = Math.hypot(dx, dz) || 1;
  return [dx / l, 0, dz / l];
}

// sideAxis returns the unit horizontal axis PERPENDICULAR to the track direction
// (= cross(UP, flat) = (fz, 0, −fx)). This is the wire's LONG axis: the slide
// drops from iris toward −side, U-bends at −halfWidth, and the floor + arch
// run from −halfWidth to +halfWidth where the winner packs against the arch
// base. The two parallel rails are offset along `flat` (perpendicular to side).
export function sideAxis(downDir: Vec3): Vec3 {
  const f = flatDir(downDir);
  return [f[2], 0, -f[0]];
}

// wireLeftEdge / wireRightEdge are the wire FLOOR's two endpoints in world space
// — the U-exit (LEFT, where the floor begins) and the arch-entry (RIGHT, where
// the winner packs against the arch base). Both sit at floor height (yBot) so
// the floor reads as a flat horizontal run under the queued marbles. Exposed
// so slots, scenery, and camera framing all anchor to the same two points.
export function wireLeftEdge(end: Vec3, downDir: Vec3, dims: TroughDims): Vec3 {
  const side = sideAxis(downDir);
  const yBot = end[1] - dims.funnelDrop - dims.descent;
  return [end[0] - side[0] * dims.halfWidth, yBot, end[2] - side[2] * dims.halfWidth];
}
export function wireRightEdge(end: Vec3, downDir: Vec3, dims: TroughDims): Vec3 {
  const side = sideAxis(downDir);
  const yBot = end[1] - dims.funnelDrop - dims.descent;
  return [end[0] + side[0] * dims.halfWidth, yBot, end[2] + side[2] * dims.halfWidth];
}

// troughSlots returns the `count` resting MARBLE-CENTRE positions single-file
// along the wire's FLOOR section. Slot 0 (the winner) sits one ball clear of
// the arch BASE at the +side end; each later place sits one spacing back along
// −side toward the U-turn. The Y is offset by cradleRise(radius) above the
// rails' centreline plane so the marble sits CRADLED BETWEEN the two parallel
// rails (SP9 #49, Vlad msg 1050) — contact points on the upper-inner side of
// each rail. `downDir` is the final centerline tangent (flattened internally
// so the queue stays level on the floor run).
export function troughSlots(end: Vec3, downDir: Vec3, count: number, radius: number, gap: number, dims: TroughDims): Vec3[] {
  const side = sideAxis(downDir);
  const right = wireRightEdge(end, downDir, dims);
  const yRide = right[1] + cradleRise(radius); // marble cradled between the two rails
  const spacing = 2 * radius + gap;
  const lipGap = radius + gap; // winner clearance from the arch base (pre-lipPad)
  const lipPad = dims.lipPad ?? 0; // SP9 #76: queue overrun past +halfWidth
  const slots: Vec3[] = [];
  for (let p = 0; p < count; p++) {
    // Distance BACK from the arch base along −side. SP9 #76 subtracts lipPad
    // so the winner sits PAST the arch base by (lipPad − lipGap) when lipPad
    // > lipGap, or one ball clear when lipPad = 0 (SP9 #54 baseline).
    const d = lipGap - lipPad + spacing * p;
    slots.push([right[0] - side[0] * d, yRide, right[2] - side[2] * d]);
  }
  return slots;
}

// troughPath is the cosmetic polyline the MARBLE CENTRE follows from the iris
// hole down to its resting slot (SP9 #54, Vlad msg 1071 — "Шар по рельсам
// должен скатываться до конца ВЛЕВО и потом там разворачиваться и выкатываться
// на подиум"). Marble drops through the iris hole, slides down the rails
// diagonally to the LEFT, U-turns at the U-bend, rolls back RIGHT along the
// floor, and stops at its slot. Waypoints up to and including the U-bend exit
// are SHARED across all marbles (every marble takes the same path until it
// separates onto its own slot); only the slot waypoint differs.
//
// Layout (with N_ARC=6 → 12 waypoints):
//   wp0       hole        — iris-mouth entry, marble drops vertically through
//   wp1       neck        — spout exit, on the iris axis (no ride yet — still
//                            inside the spout, marble has not landed on rails)
//   wp2..wp4  SLIDE       — wirePath slide intermediates + slide-end, LIFTED
//                            by cradleRise(r) (marble centre above rails)
//   wp5..wp10 U-BEND      — wirePath U-bend samples, LIFTED by cradleRise(r)
//                            (small approximation: lift is along world +y rather
//                            than perpendicular-to-rail; visually negligible
//                            because the U-bend transit is brief)
//   wp11      slot        — terminal, this marble's resting position
//
// Note the path does NOT enter the floor midpoint or the arch — once the
// marble exits the U-bend at floor level, CatmullRom interpolates a straight
// line from the U-exit to the slot (both at yRide), no overshoot. SP9 #52
// (Vlad msg 1062) ensured marbles don't overshoot to the lip and snap back;
// the slot stays the terminal waypoint here too.
export function troughPath(
  end: Vec3,
  downDir: Vec3,
  count: number,
  radius: number,
  gap: number,
  slotIndex: number,
  dims: TroughDims,
): Vec3[] {
  const hole: Vec3 = [end[0], end[1], end[2]];
  const neck: Vec3 = [end[0], end[1] - dims.funnelDrop, end[2]];
  const ride = cradleRise(radius);

  const base = wirePath(end, downDir, dims);
  // wirePath layout: wp0 = neck (centreline); wp1..wp3 = slide intermediates +
  // slide-end (3 wps); wp4..wp(3+N_ARC) = U-bend samples (N_ARC wps); then
  // wp(4+N_ARC) = floor midpoint; then arch (N_ARC+1 wps). The marble follows
  // wp1..wp(3+N_ARC) (slide+U) lifted by ride, then jumps to its slot.
  const U_EXIT_IDX = 3 + N_ARC; // inclusive: last wirePath waypoint the marble traverses
  const lifted: Vec3[] = [];
  for (let i = 1; i <= U_EXIT_IDX; i++) {
    lifted.push([base[i][0], base[i][1] + ride, base[i][2]]);
  }

  const slot = troughSlots(end, downDir, count, radius, gap, dims)[slotIndex];

  return [hole, neck, ...lifted, slot];
}

// pathLength is the total arc length of a polyline.
export function pathLength(path: Vec3[]): number {
  let total = 0;
  for (let i = 1; i < path.length; i++) {
    total += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1], path[i][2] - path[i - 1][2]);
  }
  return total;
}

// sampleAlongPath returns the world point at arc length `s` along the polyline,
// clamped to the endpoints (s≤0 → first point, s≥length → last point).
export function sampleAlongPath(path: Vec3[], s: number): Vec3 {
  if (path.length === 0) return [0, 0, 0];
  if (s <= 0 || path.length === 1) return [...path[0]] as Vec3;
  let acc = 0;
  for (let i = 1; i < path.length; i++) {
    const seg = Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1], path[i][2] - path[i - 1][2]);
    if (s <= acc + seg) {
      const f = seg > 0 ? (s - acc) / seg : 0;
      return [
        path[i - 1][0] + (path[i][0] - path[i - 1][0]) * f,
        path[i - 1][1] + (path[i][1] - path[i - 1][1]) * f,
        path[i - 1][2] + (path[i][2] - path[i - 1][2]) * f,
      ];
    }
    acc += seg;
  }
  return [...path[path.length - 1]] as Vec3;
}

// ════════════════════════════════════════════════════════════════════════════
// Finish STAIRCASE (Vlad msgs 2058–2082) — the VISIBLE switchback скат at the
// track end. Vlad approved (sketch v9) a mono-stringer switchback: an UPPER
// flight descending НАЛЕВО (toward −side) to a mid-LANDING (railing on its
// −side), then a LOWER flight reversing and descending НАПРАВО (toward +side)
// down to the lawn, where the finished marbles line up in finishing order.
//
// This is the visible BODY of the descent the finale already performed
// invisibly (the SP9 #42→#54 iris/wire trough, removed from the scene msg 1807):
// the slot a marble takes is still its index in Outcome.Finish
// (lineupOrder/slotIndexForId, unchanged) → the 3D order == Standings order by
// construction, zero re-derivation, zero fairness impact. Marbles roll SMOOTHLY
// down the step nosing line (Vlad msg 2082 chose option 1 over step-hopping).
//
// Frame: built in the (side, downDir, up) frame anchored at `end` (the SHIFTED
// finish point). Local s = along side (−side = LEFT / налево), local d = along
// downDir (forward; the two flights are offset in d so the switchback reads in
// 3D), yRel = world-y − end.y. stairWorld() maps (s,d,yRel) → world with the
// SAME yaw the Race3D mesh group uses (rotation.y = atan2(downDir.x, downDir.z)),
// so the path/slots (here) and the rendered staircase (Race3D) cannot drift.
// ════════════════════════════════════════════════════════════════════════════

export interface StaircaseDims {
  drop: number; // total vertical drop end.y → lawn (= FINISH_DROP); split half per flight
  nUp: number; // steps in the upper flight (descends −side)
  nLo: number; // steps in the lower flight (descends +side)
  gUp: number; // lateral run per upper step (world units along side)
  gLo: number; // lateral run per lower step
  treadW: number; // tread depth along downDir
  depthUp: number; // downDir offset of the upper flight tread centres
  depthLo: number; // downDir offset of the lower flight (> depthUp → in front)
  railH: number; // landing handrail height above the deck
}

// stairWorld maps a staircase-local (s, d, yRel) to world coords, matching the
// Race3D group transform (rotation.y = atan2(downDir.x, downDir.z); pos = end).
export function stairWorld(end: Vec3, downDir: Vec3, s: number, d: number, yRel: number): Vec3 {
  const l = Math.hypot(downDir[0], downDir[2]) || 1;
  const cdx = downDir[0] / l;
  const cdz = downDir[2] / l;
  return [end[0] + cdz * s + cdx * d, end[1] + yRel, end[2] - cdx * s + cdz * d];
}

export interface StairStep {
  s: number; // local side-coord of tread CENTRE
  yRelTop: number; // local tread-TOP height (world-y − end.y)
  d: number; // local downDir offset
  run: number; // tread run along side
  treadW: number; // tread depth along downDir
  rise: number; // step rise (magnitude)
  sideSign: number; // descent direction along side: −1 upper flight, +1 lower flight
  parity: number; // 0 = black, 1 = white (alternates continuously down the path)
}

export interface StaircaseLayout {
  steps: StairStep[]; // upper (−side) then lower (+side), in descent order
  landing: { s: number; d: number; yRel: number; halfSide: number; halfDepth: number };
  rail: { s: number; d0: number; d1: number; yRel: number; height: number };
  topLip: { s: number; d: number; yRelTop: number; run: number; treadW: number };
  base: { s: number; d: number; yRel: number };
  footS: number; // side-coord of the lower-flight foot
  yLawnRel: number; // lawn height relative to end.y (= −drop)
}

// staircaseLayout returns the seed-independent step/landing/rail layout in
// staircase-LOCAL coords. The Race3D mesh builder and the path/slots below both
// consume it, so the rendered geometry and the marble trajectory never diverge
// (the sand-path lesson: one source for coupled geometry).
export function staircaseLayout(dims: StaircaseDims): StaircaseLayout {
  const { drop, nUp, nLo, gUp, gLo, treadW, depthUp, depthLo } = dims;
  const yLandRel = -drop * 0.5;
  const yLawnRel = -drop;
  const riseUp = -yLandRel / nUp; // magnitude per upper step
  const riseLo = (yLandRel - yLawnRel) / nLo;
  const steps: StairStep[] = [];
  for (let i = 0; i < nUp; i++) {
    steps.push({ s: -(i + 0.5) * gUp, yRelTop: -(i + 0.5) * riseUp, d: depthUp, run: gUp, treadW, rise: riseUp, sideSign: -1, parity: i % 2 });
  }
  const landS = -nUp * gUp;
  for (let j = 0; j < nLo; j++) {
    steps.push({ s: landS + (j + 0.5) * gLo, yRelTop: yLandRel - (j + 0.5) * riseLo, d: depthLo, run: gLo, treadW, rise: riseLo, sideSign: 1, parity: (nUp + j) % 2 });
  }
  const footS = landS + nLo * gLo;
  return {
    steps,
    landing: { s: landS, d: (depthUp + depthLo) / 2, yRel: yLandRel, halfSide: gUp * 1.15, halfDepth: (depthLo - depthUp) / 2 + treadW / 2 },
    rail: { s: landS - gUp * 1.15, d0: depthUp - treadW / 2, d1: depthLo + treadW / 2, yRel: yLandRel, height: dims.railH },
    topLip: { s: -gUp * 0.5, d: depthUp, yRelTop: 0, run: gUp, treadW },
    base: { s: footS + gLo * 0.3, d: depthLo, yRel: yLawnRel },
    footS,
    yLawnRel,
  };
}

// staircaseSlots: resting MARBLE-CENTRE positions on the lawn, single-file along
// +side at the lower-flight foot. Slot 0 (winner) sits FURTHEST +side; each later
// place one spacing back toward the foot, so an arriving marble never has to pass
// an already-placed one. Winner-first == Outcome.Finish (slotIndexForId).
export function staircaseSlots(end: Vec3, downDir: Vec3, count: number, radius: number, gap: number, dims: StaircaseDims): Vec3[] {
  const lay = staircaseLayout(dims);
  const spacing = 2 * radius + gap;
  const sFar = lay.footS + (radius + gap) + spacing * (count - 1);
  const yRel = lay.yLawnRel + radius;
  const slots: Vec3[] = [];
  for (let p = 0; p < count; p++) slots.push(stairWorld(end, downDir, sFar - spacing * p, dims.depthLo, yRel));
  return slots;
}

// staircasePath: the cosmetic marble-CENTRE polyline from the track end, down the
// upper flight (−side), across the landing turn, down the lower flight (+side), to
// the marble's lawn slot. The centre rides `radius` above each tread top, so the
// render-loop ease reads as a smooth roll down the nosing line (Vlad msg 2082 #1).
// slotIndex selects the terminal lawn slot (winner-first).
export function staircasePath(end: Vec3, downDir: Vec3, count: number, radius: number, gap: number, slotIndex: number, dims: StaircaseDims): Vec3[] {
  const lay = staircaseLayout(dims);
  const wp: Vec3[] = [stairWorld(end, downDir, 0, 0, radius)]; // arrival at the track end (smooth handoff)
  for (let k = 0; k < lay.steps.length; k++) {
    if (k === dims.nUp) {
      // explicit landing apex so the 180° turn reads on the platform
      wp.push(stairWorld(end, downDir, lay.landing.s, lay.landing.d, lay.landing.yRel + radius));
    }
    const st = lay.steps[k];
    wp.push(stairWorld(end, downDir, st.s, st.d, st.yRelTop + radius));
  }
  wp.push(staircaseSlots(end, downDir, count, radius, gap, dims)[slotIndex]);
  return wp;
}

// ════════════════════════════════════════════════════════════════════════════
// Finish PODIUM (Vlad msgs 2278–2295) — the staircase now lands on a raised,
// checker-topped podium instead of the bare lawn. The marbles still line up
// single-file in finish order along +side (winner-first == Outcome.Finish), but
// the TOP-3 stand on small gold/silver/bronze steps (1st highest, at the +side
// end), and the place numbers (8→1) are engraved on the plinth front. Pure
// presentation of the already-decided result — zero fairness impact, no golden.
//
// The staircase foot is sunk onto the LID TOP (the caller sets
// stairDims.drop = FINISH_DROP − plinthH − lidH), so staircaseSlots already rest
// at lid+radius: the flat places (4–8) keep their lawn Y, and only the top-3 are
// lifted by their step height. All podium geometry is expressed in the SAME
// staircase-LOCAL (s, d, yRel) frame and mapped through stairWorld, so the
// rendered plinth/steps and the marble slots cannot drift (the sand-path lesson).
// ════════════════════════════════════════════════════════════════════════════

export interface PodiumDims {
  plinthH: number; // plinth body height (lawn → just under the lid)
  lidH: number; // checker lid thickness
  stepB: number; // 3rd-place (bronze) step rise above the lid
  stepS: number; // 2nd-place (silver) step rise
  stepG: number; // 1st-place (gold) step rise (tallest)
}

// podiumStepRaise is the extra height the place at slot `p` is lifted above the
// lid: gold (winner, p=0) highest, then silver, bronze; every other place flat.
export function podiumStepRaise(p: number, pod: PodiumDims): number {
  return p === 0 ? pod.stepG : p === 1 ? pod.stepS : p === 2 ? pod.stepB : 0;
}

// podiumSlots: the resting marble-CENTRE positions. Same single-file line as
// staircaseSlots (winner furthest +side, on the lid) but the top-3 are raised
// onto their step. Caller must have sized stairDims.drop so the foot lands on the
// lid; then the flat places already sit at lid+radius from staircaseSlots.
export function podiumSlots(end: Vec3, downDir: Vec3, count: number, radius: number, gap: number, dims: StaircaseDims, pod: PodiumDims): Vec3[] {
  const flat = staircaseSlots(end, downDir, count, radius, gap, dims);
  return flat.map((s, p): Vec3 => [s[0], s[1] + podiumStepRaise(p, pod), s[2]]);
}

// podiumPath: marble-CENTRE polyline down the staircase then up onto its podium
// slot. Identical to staircasePath except the terminal waypoint is the (possibly
// step-raised) podium slot, so a top-3 marble rolls off the last stair and rises
// onto its step.
export function podiumPath(end: Vec3, downDir: Vec3, count: number, radius: number, gap: number, slotIndex: number, dims: StaircaseDims, pod: PodiumDims): Vec3[] {
  const wp = staircasePath(end, downDir, count, radius, gap, slotIndex, dims);
  wp[wp.length - 1] = podiumSlots(end, downDir, count, radius, gap, dims, pod)[slotIndex];
  return wp;
}

export interface PodiumStep { place: number; s: number; sHalf: number; yRelBot: number; h: number; }
export interface PodiumBox { sCenter: number; sHalf: number; d: number; dHalf: number; yRelBot: number; yRelTop: number; }
export interface PodiumLayout {
  plinth: PodiumBox; // slate body, lawn → lid underside
  lid: PodiumBox; // checker top
  steps: PodiumStep[]; // gold/silver/bronze blocks on the lid (places 1/2/3)
  numbers: { place: number; s: number }[]; // engraved on the plinth front face
  frontDRel: number; // d of the front (+downDir) face where numbers sit
  numbersYRel: number; // yRel centre-line of the engraved numbers
}

// podiumLayout returns the scenery descriptors in staircase-LOCAL coords, so the
// Race3D builder maps them through stairWorld with the same group yaw and the
// plinth/steps coincide with podiumSlots exactly.
export function podiumLayout(count: number, radius: number, gap: number, dims: StaircaseDims, pod: PodiumDims): PodiumLayout {
  const lay = staircaseLayout(dims);
  const spacing = 2 * radius + gap;
  const sFar = lay.footS + (radius + gap) + spacing * (count - 1); // slot 0 (winner) side-coord
  const sNear = sFar - spacing * (count - 1); // last place side-coord
  const lidTopRel = lay.yLawnRel; // staircase foot == lid top (caller sized drop so)
  const lidBotRel = lidTopRel - pod.lidH;
  const meadowRel = lidBotRel - pod.plinthH; // plinth bottom on the true lawn
  const margin = radius + gap * 0.5 + 0.5;
  const sMin = sNear - margin;
  const sMax = sFar + margin;
  const sCenter = (sMin + sMax) / 2;
  const sHalf = (sMax - sMin) / 2;
  const d = dims.depthLo;
  const dHalf = dims.treadW * 0.5 + radius * 0.35;
  const plinth: PodiumBox = { sCenter, sHalf, d, dHalf, yRelBot: meadowRel, yRelTop: lidBotRel };
  const lid: PodiumBox = { sCenter, sHalf, d, dHalf, yRelBot: lidBotRel, yRelTop: lidTopRel };
  const steps: PodiumStep[] = [];
  for (let p = 0; p < Math.min(3, count); p++) {
    steps.push({ place: p + 1, s: sFar - spacing * p, sHalf: spacing * 0.5, yRelBot: lidTopRel, h: podiumStepRaise(p, pod) });
  }
  const numbers: { place: number; s: number }[] = [];
  for (let p = 0; p < count; p++) numbers.push({ place: p + 1, s: sFar - spacing * p });
  return { plinth, lid, steps, numbers, frontDRel: d + dHalf, numbersYRel: (meadowRel + lidBotRel) / 2 };
}
