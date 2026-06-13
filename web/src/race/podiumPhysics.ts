// 1D collision physics for marbles ON the wire's flat-floor section. Once a
// marble exits the U-bend, the scripted troughPath ease hands off to this
// step: side-coordinate position + side-velocity along the horizontal floor,
// with lip-wall (arch base) and U-exit walls that bounce, ball-ball elastic
// collisions, light damping, and a soft pull toward each marble's target slot
// so the queue eventually settles into its podium configuration.
//
// Pure, deterministic, frame-rate independent given a fixed dt. The renderer
// is responsible for clamping dt (a frame longer than ~33 ms can let a fast
// marble tunnel through a neighbour without resolving). Equal-mass marbles, so
// 1D elastic exchange reduces to a simple velocity-blend by restitution.
//
// World mapping happens in the renderer: side-coordinate x ∈ [-halfW, +halfW]
// maps to `floorCentre + side·x` where floorCentre is the midpoint of the
// wire's left and right edges (wireLeftEdge / wireRightEdge in finaleLineup).
// Y stays at yRide = floor.y + cradleRise(radius).
//
// SP9 #62 (Vlad msg 1112, 2026-05-23): «при докатке на подиуме шары должны
// активно взаимодействовать как они в реальности сталкиваются и раскатываются
// при ударе должна предаваться кинетическая энергия».

export interface PodiumPhys {
  // Side-coordinate of the marble centre on the floor. -halfW = U-bend exit,
  // +halfW = lip / arch base. Constrained to [-halfW + r, +halfW - r] by walls.
  x: number;
  // Velocity along the side axis (+ = toward lip).
  v: number;
  // The slot side-coordinate this marble is meant to rest at. The settle pull
  // and the static target the wide-framing camera composes against both read it.
  targetX: number;
  // True once the marble has exited the U-bend and is on the floor under physics
  // control. While false, the renderer drives the marble along the scripted
  // troughPath (drop + slide + U-bend); position/velocity ignored.
  active: boolean;
}

export interface PodiumDims {
  // Floor half-width in side-coordinates (matches TroughDims.halfWidth). The
  // VISIBLE arch base sits at +halfW (right wall of the visible geometry); see
  // lipPad for the asymmetric extension that lets the queue dock past it.
  halfW: number;
  // Asymmetric RIGHT-wall extension past +halfW (side-coordinate units). The
  // marble's centre is allowed to reach `halfW + lipPad − radius`, so the
  // winner physically docks against the arch's overhang rather than parking
  // one full diameter shy of the visible lip. SP9 #76 (Vlad msg 1160 — «зону
  // упора сместить чуть правее там где реально губа уже»): with lipPad=0 the
  // wall coincides with the arch base, leaving the winner one radius clear of
  // the lip; lipPad=r packs the winner under the arch's interior, where the
  // arch wire is already cleared at marble-ride height (`cradleRise(r)` above
  // yBot puts the inner curve at side-coord ≈ halfW + 0.98 for r=0.8, leaving
  // ~0.2u of daylight to the wire). Left wall is unchanged.
  lipPad: number;
  // Marble radius (matches descriptor.marble_radius).
  radius: number;
  // Coefficient of restitution against the lip (arch base) and U-exit walls.
  // 0 = inelastic (marble sticks); 1 = perfectly elastic. Tuned for a clear
  // bounce-back from the lip without ringing the queue.
  restitutionWall: number;
  // 1D pair restitution. 1 = perfect Newton's-cradle swap; <1 bleeds energy.
  // Equal-mass elastic collision in 1D is a velocity swap; the restitution
  // factor blends toward inelastic (centre-of-mass-shared) behaviour.
  restitutionBall: number;
  // Per-frame friction factor on the floor. Applied as `v *= damping^(60·dt)`
  // so it is frame-rate invariant: at 60 fps it's exactly `damping` per frame.
  damping: number;
  // Constant acceleration magnitude (units/s²) pulling each marble toward its
  // targetX. Small enough that collisions dominate the early roll-out and
  // marbles can be pushed past their slot, but non-zero so the queue settles.
  settlePull: number;
}

// activatePodium creates the initial physics state for a marble that has just
// exited the U-bend. Position pinned at the U-exit (left edge, plus its own
// radius so it isn't overlapping the U wall on frame 1), velocity toward the
// lip equal to `v0`, target set to its place's slot side-coordinate.
export function activatePodium(halfW: number, radius: number, v0: number, targetX: number): PodiumPhys {
  return { x: -halfW + radius, v: v0, targetX, active: true };
}

// slotSideX returns the side-coordinate of the resting slot for the marble in
// finish place `placeIndex` (0 = winner, packed against the lip). spacing =
// 2·r + gap; the winner sits one ball-and-gap clear of the visible arch base,
// then SP9 #76's lipPad shifts every slot right by the same amount so the
// queue docks against the actual lip overhang (the wall is also pushed right
// by lipPad — see clampWalls). Each later place is one spacing back along
// −side from the previous.
export function slotSideX(halfW: number, radius: number, gap: number, placeIndex: number, lipPad = 0): number {
  const spacing = 2 * radius + gap;
  const lipGap = radius + gap;
  return halfW + lipPad - lipGap - spacing * placeIndex;
}

// podiumStep advances every active marble by `dt` and resolves wall + ball
// collisions, returning a fresh array (states is not mutated). For multi-pile
// settling (e.g. five marbles already against the lip when a sixth lands)
// collisions are swept multiple times per call so the impulse propagates
// through the queue in one step — Newton's-cradle style.
export function podiumStep(states: PodiumPhys[], dt: number, dims: PodiumDims): PodiumPhys[] {
  const { halfW, lipPad, radius, restitutionWall, restitutionBall, damping, settlePull } = dims;
  const out = states.map((s) => ({ ...s }));

  // 1. Integrate position + velocity for each active marble. Damping applied
  //    per-frame-equivalent so it is frame-rate independent (damping is the
  //    factor at 60 fps; at any other rate we power by the frame ratio).
  const dampPow = Math.pow(damping, dt * 60);
  for (const s of out) {
    if (!s.active) continue;
    // Soft pull toward target slot: tiny constant accel, deadband near target
    // so a marble doesn't dither over the slot once it has effectively settled.
    const dx = s.targetX - s.x;
    if (Math.abs(dx) > radius * 0.05) {
      s.v += Math.sign(dx) * settlePull * dt;
    }
    s.x += s.v * dt;
    s.v *= dampPow;
    clampWalls(s, halfW, lipPad, radius, restitutionWall);
  }

  // 2. Ball-ball collisions: sort by x (works because 1D — adjacent pairs are
  //    the only ones that can collide once sorted). Sweep until no overlap to
  //    propagate the impulse through a stack of touching marbles in one step.
  const active = out.filter((s) => s.active).sort((a, b) => a.x - b.x);
  const minDx = 2 * radius;
  for (let pass = 0; pass < 6; pass++) {
    let changed = false;
    for (let k = 1; k < active.length; k++) {
      const a = active[k - 1];
      const b = active[k];
      const dx = b.x - a.x;
      if (dx < minDx) {
        // Resolve overlap symmetrically (equal mass).
        const push = (minDx - dx) / 2;
        a.x -= push;
        b.x += push;
        // 1D elastic with restitution e (mass-equal, so each marble's post
        // velocity is a linear blend of the two pre-velocities). e=1 → swap.
        // For e<1 the centre-of-mass-aligned component is preserved while the
        // relative-velocity component is reduced by e.
        //
        // Approach gate: ONLY exchange velocities if the pair is actually
        // closing (a.v > b.v, i.e. left mate moving right faster than right
        // mate). Without this, multi-pass position resolution leaves residual
        // overlap that the next pass "fixes" by spuriously swapping velocities
        // again — turning a Newton's-cradle propagation into a rebound
        // oscillation. Separating pairs only need position separation.
        if (a.v > b.v) {
          const e = restitutionBall;
          const va = a.v;
          const vb = b.v;
          a.v = ((1 - e) / 2) * va + ((1 + e) / 2) * vb;
          b.v = ((1 + e) / 2) * va + ((1 - e) / 2) * vb;
        }
        // Re-clamp both — a near-wall push could have shoved one out of bounds.
        clampWalls(a, halfW, lipPad, radius, restitutionWall);
        clampWalls(b, halfW, lipPad, radius, restitutionWall);
        changed = true;
      }
    }
    if (!changed) break;
  }

  return out;
}

// clampWalls enforces the floor's two end-walls. RIGHT wall sits at +halfW +
// lipPad — past the visible arch base by SP9 #76's overhang allowance so the
// winner can roll INTO the arch's interior space (still clear of the arch wire
// at marble-ride height, see PodiumDims.lipPad). LEFT wall stays at −halfW
// (U-exit bottom). A marble crossing either is pushed back inside by overlap,
// with velocity reversed and scaled by restitutionWall so the lip rebound
// reads as a clear bounce.
function clampWalls(s: PodiumPhys, halfW: number, lipPad: number, radius: number, restitutionWall: number): void {
  const right = halfW + lipPad - radius;
  if (s.x > right) {
    s.x = right;
    if (s.v > 0) s.v = -s.v * restitutionWall;
  } else if (s.x < -halfW + radius) {
    s.x = -halfW + radius;
    if (s.v < 0) s.v = -s.v * restitutionWall;
  }
}

// totalKineticEnergy is the sum of ½·v² over all active marbles (equal mass
// = 1). Used by tests to assert that elastic collisions preserve energy up to
// restitution and that damping monotonically reduces it.
export function totalKineticEnergy(states: PodiumPhys[]): number {
  let ke = 0;
  for (const s of states) if (s.active) ke += 0.5 * s.v * s.v;
  return ke;
}

// totalMomentum is the signed sum of v over all active marbles. In a closed
// 1D pair collision (no walls), momentum is conserved exactly regardless of
// restitution — the partial-restitution formula above preserves the sum.
export function totalMomentum(states: PodiumPhys[]): number {
  let p = 0;
  for (const s of states) if (s.active) p += s.v;
  return p;
}
