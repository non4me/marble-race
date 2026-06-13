package sim

// course_procedural.go assembles vertical@v3 anew for every race: the node
// sequence and each node's parameters are drawn from the race RNG, so the same
// hidden seed always rebuilds the same track (the WASM verifier re-derives it
// bit-for-bit) while every match gets a fresh layout. See
// docs/superpowers/specs/2026-05-21-sp6-procedural-dynamic-track-design.md.
//
// Determinism contract: all geometry math uses only the + - * / sqrt op-set.
// Crucially, headings turn by steering — head = normalize(head + perp·delta) —
// never by a sin/cos rotation, so turns stay verifier-safe. The RNG draws here
// happen before the spawn permutation and jitter in SimulateCourse, so the whole
// track is part of the same provably-fair derivation.
//
// Node palette: static (straight, turns, funnel, drop, bumpers, finish basin),
// time-activated (mines, pop-up barriers), and moving/load-coupled (a laterally
// sliding platform and a springboard that bends under marble weight). The
// dynamic nodes emit per-frame render state but only their physics is pinned by
// the golden/WASM verifier; see dynamic.go.

func init() { proceduralBuilders["vertical@v3"] = verticalV3 }

// Procedural geometry constants. Changing any of these changes every v3 outcome
// and requires a version bump (vertical@v4).
const (
	pTop        = 220.0 // world Y of the start
	pCruise     = 0.72  // cruise downslope (steeper than v2's 0.6 → faster)
	pDropSlope  = 1.25  // near-vertical plunge chutes
	pFinSlope   = 0.5   // gentle finish basin
	pWidth      = 9.0   // cruise floor width (also drop width: see drop())
	pTurnWidth  = 11.0  // wider on bends so fast marbles stay contained
	pFacet      = 3.5   // facet length; turns are arcs of these
	pOverlap    = 2.2   // back-overlap per segment, seals junction gaps at bends
	pHeadZMin   = 0.32  // never let a turn aim the course back uphill in Z
	pRailLift   = 0.3   // how far a turn's edge rail rides above the floor surface
	pRailRadius = 0.8   // turn edge-rail capsule radius (rounded containment)
	pBumperR    = 0.7   // slalom bumper radius (smaller than v1's so gaps stay open)

	// Dynamic (Phase B) node parameters. These are cosmetic-timing knobs, but
	// they still feed the deterministic outcome, so changing them needs a v4 bump.
	pMineNubR      = 0.3  // resting nub radius of a mine
	pMineBlastLo   = 1.6  // min peak blast radius
	pMineBlastHi   = 2.1  // max peak blast radius
	pMinePeriodLo  = 2.0  // min seconds between mine blasts
	pMinePeriodHi  = 3.5  // max seconds between mine blasts
	pMineBlastFrac = 0.4  // fraction of the period each blast lasts
	pBarHalfFrac   = 0.26 // barrier half-width as a fraction of pWidth (leaves side gaps)
	pBarHeight     = 2.0  // barrier rise height
	pBarPeriodLo   = 2.2  // min seconds between barrier pops
	pBarPeriodHi   = 3.4  // max seconds between barrier pops
	pBarUpFrac     = 0.34 // fraction of the period the barrier is up (down most of the time)

	// Moving / load-coupled (Phase C) node parameters. Cosmetic-timing knobs that
	// still feed the deterministic outcome → changing them needs a v4 bump.
	pPlatHalfFrac   = 0.28       // sliding-platform half-width as a fraction of pWidth
	pPlatThick      = 0.3        // platform half-thickness
	pPlatHalfLen    = 3.0        // platform half-length along travel
	pPlatAmpLo      = 1.0        // min lateral slide half-throw
	pPlatAmpHi      = 1.8        // max lateral slide half-throw
	pPlatPeriodLo   = 2.0        // min seconds per slide cycle
	pPlatPeriodHi   = 3.2        // max seconds per slide cycle
	pSeesawPitSlope = pDropSlope // steep chute beneath the board, giving its bent end clearance
	pSeesawLen      = 5.0        // springboard length downhill from the hinge
	pSeesawWFrac    = 0.7        // board half-width as a fraction of the half lane width
	pSeesawThick    = 0.3        // board half-thickness
	pSeesawMaxTilt  = 0.2        // bound on the (downhill-only) bend, short of the chute
	pSeesawStiff    = 5.0        // restoring stiffness back to the rest slope
	pSeesawDamp     = 2.0        // tilt-velocity damping
	pSeesawGain     = 6.0        // bend drive per unit normalized marble lever
)

// trackGen carries the assembly state: the builder, the RNG, and the current
// horizontal heading (a unit vector in the XZ plane; the course always descends
// in -Y on top of this heading).
type trackGen struct {
	b    *courseBuilder
	rng  *RNG
	head Vec3 // unit XZ heading; starts pointing +Z
}

// f draws a float in [lo, hi).
func (g *trackGen) f(lo, hi float64) float64 { return lo + g.rng.Float64()*(hi-lo) }

// intn draws an int in [lo, hi] inclusive (guarding the rng==1.0 edge).
func (g *trackGen) intn(lo, hi int) int {
	if hi <= lo {
		return lo
	}
	k := lo + int(g.rng.Float64()*float64(hi-lo+1))
	if k > hi {
		k = hi
	}
	return k
}

// dirAt is the travel direction for the current heading at the given downslope.
func (g *trackGen) dirAt(slope float64) Vec3 {
	return Vec3{g.head.X, -slope, g.head.Z}.Normalize()
}

// steer rotates the heading in the XZ plane by nudging it toward its left
// perpendicular and renormalizing — no trig, so it stays verifier-safe. A nudge
// that would aim the course too far off +Z (back uphill, risking self-overlap)
// is refused, which bounds how far the track can wander.
func (g *trackGen) steer(delta float64) {
	left := Vec3{-g.head.Z, 0, g.head.X}
	h := g.head.Add(left.Scale(delta)).Normalize()
	if h.Z < pHeadZMin {
		return
	}
	g.head = h
}

// --- node palette (Phase A: static) ---

// straight appends a few cruise-slope facets along the current heading.
func (g *trackGen) straight() {
	for i, segs := 0, g.intn(2, 4); i < segs; i++ {
		g.b.addFloorOver(g.dirAt(pCruise), pFacet, pWidth, vFloorThick, pOverlap)
	}
}

// turn sweeps a GENTLE arc, steering each facet by a small delta (sign -1 =
// left, +1 = right). The floor facets carry NO box walls; instead a continuous
// capsule rail runs along each edge, chained vertex-to-vertex through the whole
// arc. This is what finally kills turn stalls: rotated per-facet box walls left
// an inner notch and an outer wedge seam that trapped the odd fast marble (~9/30
// stalls). A capsule rail is rounded (no notch to catch on) and continuous (no
// seam to fall through), and it sits far enough inboard (axis at ±w/2, so a
// marble is held ~railR+marbleRadius from it) that the marble never reaches the
// floor's outer edge where the inter-facet wedge actually opens.
func (g *trackGen) turn(sign float64) {
	facets := g.intn(6, 10)
	delta := g.f(0.035, 0.06) * sign
	// msg 1700: every segment one width — turns no longer get +2u over
	// cruise. Containment is still handled by the tube/bore (radius
	// scales with floor half-width) and the rails set just below.
	const w = pWidth
	// edge returns the two rail vertices at cursor c for a facet whose frame is
	// (r, up): the floor edges at ±w/2, lifted so the rail body straddles a
	// resting marble's centre height.
	edge := func(c, r, up Vec3) (Vec3, Vec3) {
		return c.Add(r.Scale(-w * 0.5)).Add(up.Scale(pRailLift)),
			c.Add(r.Scale(w * 0.5)).Add(up.Scale(pRailLift))
	}
	var prevL, prevR Vec3
	have := false
	for i := 0; i < facets; i++ {
		g.steer(delta)
		dir := g.dirAt(pCruise)
		r, up := frame(dir)
		c0 := g.b.cursor()
		l0, r0 := edge(c0, r, up)
		if have { // bridge the kink between this facet and the previous one
			g.b.add(Capsule{A: prevL, B: l0, R0: pRailRadius})
			g.b.add(Capsule{A: prevR, B: r0, R0: pRailRadius})
		}
		g.b.addFloorPlain(dir, pFacet, w, vFloorThick)
		c1 := g.b.cursor()
		l1, r1 := edge(c1, r, up)
		g.b.add(Capsule{A: l0, B: l1, R0: pRailRadius})
		g.b.add(Capsule{A: r0, B: r1, R0: pRailRadius})
		prevL, prevR, have = l1, r1, true
	}
}

// drop is a short run of steep facets along the current heading: the field
// accelerates hard and spreads. Drops use NO back-overlap: a back-overlap would
// make the steep floor poke up above the gentler preceding segment, forming an
// up-step dam at the drop entrance that piles the whole field up (measured:
// 30/30 stalls). Drops are LANE-width (not narrower): a preceding turn holds the
// field with rails at ±pTurnWidth/2, so a marble can exit a bend ~railR+marbleR
// inboard of that — wider than a narrow chute's walls. A narrower drop then put
// its wall back-face right at the bend→drop junction, and a wide-exiting marble
// wedged on that end-face / ran off the narrow floor's edge (measured: seeds 221
// & 240 of 400 stalled exactly there). At lane width the bend's reach fits inside
// the drop floor, so no node sequence can strand a marble at the seam.
func (g *trackGen) drop() {
	for i, segs := 0, g.intn(3, 5); i < segs; i++ {
		g.b.addFloorOver(g.dirAt(pDropSlope), pFacet, pWidth, vFloorThick, 0)
	}
}

// hornStart prepends a sequence of WIDENING floor facets at the very top of
// the course (SP9 #138, Vlad msg 1447–1452, 2026-05-25): «У всех шаров должны
// быть одинаковые стартовые возможности; трек должен быть широким в начале и
// плавно сужаться до текущей ширны». Without it, the first floor segment is
// drop() at pWidth=9 (walls at ±4.5, bore R=5.3), but openingSpawnsCfg lays
// the lateral row at spread=pV4SpawnSpread=12 → outermost marble centres at
// ±6 (surfaces at ±6.8). The two edge slots therefore spawned outside the
// walls AND penetrating the bore at t=0; the sim's first frame reflected
// them inward while centred marbles spawned cleanly — a lateral bias every
// race. Vlad spotted it because edge marbles consistently lagged early.
//
// Widths picked so the worst-case spawn slot (lateral 6 paired with the
// deepest along-offset world Z≈4.41 under the symStaggerSpawns permutation,
// which can land it in horn facet 3) sits ≥0.5u inside the walls and ≥1.0u
// inside the bore. Facet 6 matches pWidth exactly so the seam to drop() is
// a ZERO-step width transition — no inward wall jump that could trap a fast
// edge marble at the horn→drop junction. All facets use backOverlap=0 (same
// rule as drop(): both surfaces lie at pDropSlope, so no up-step dam can
// form and a back-overlap would only flap a sliver above the centerline at
// the previous facet's seam).
//
// Per-facet spawn-clearance (n=8, pV4SpawnSpread=12, pV4SpawnStagger=0.9,
// marble radius pV4Radius=0.8, bore R = halfWidth + pV4TubeMargin(0.8)):
//
//	facet 1: W=19 (walls ±9.5, bore R=10.3)  ← covers world Z [0,    2.19]
//	facet 2: W=17 (walls ±8.5, bore R= 9.3)  ← covers world Z [2.19, 4.38]
//	facet 3: W=15 (walls ±7.5, bore R= 8.3)  ← covers world Z [4.38, 6.56]
//	facet 4: W=13 (walls ±6.5, bore R= 7.3)
//	facet 5: W=11 (walls ±5.5, bore R= 6.3)
//	facet 6: W=9  (walls ±4.5, bore R= 5.3)  ← matches drop() width
//
// Worst spawn slot (lateral 6, along 6.3) lands in facet 3 at world Z=4.41:
// marble surface ±6.8 sits 0.7u inside the walls and 1.5u inside the bore.
//
// RNG-free: no g.f()/g.intn() draws, so the rest of the procedural course's
// RNG sequence is byte-identical to v9 from the following g.drop() onward —
// v10 changes only the prepended geometry and the consequent centerline,
// spawn-resolution physics, and downstream collision history.
func (g *trackGen) hornStart() {
	hornWidths := []float64{19.0, 17.0, 15.0, 13.0, 11.0, 9.0}
	for _, w := range hornWidths {
		g.b.addFloorOver(g.dirAt(pDropSlope), pFacet, w, vFloorThick, 0)
	}
}

// smoothHornStart is the v11 replacement for hornStart (SP9 #141, Vlad msg 1464,
// 2026-05-25): «сужение должно быть ПЛАВНЫМ а не зубчатая стенка за которую
// сразу на старте ударяются и тормозят боковые шары». v10's 6 facets dropped
// the floor-width by 2u per seam (walls and tube-bore stepping ~1u inward each
// time): a marble at the outer wall (lateral ≈9.5 in facet 1) crossing into
// facet 2 found the new walls at ±8.5 and the new tube at R=9.3 — its surface
// at ±10.3 was suddenly outside both, so the tube collider snapped it inward by
// ~1u in one frame. That snap is the perpendicular "step" Vlad saw and felt;
// the boundary marbles lost forward speed at each step.
//
// smoothHornStart preserves the SAME endpoints (start width 19, end width 9,
// same six-facet length pFacet*6 = 21u along pDropSlope), but subdivides into
// N micro-facets with WIDTHS linearly interpolated between adjacent endpoints.
// Per-seam inner-wall step = (wStart-wEnd)/(2N) = 5/N units. Marble radius is
// pV4Radius=0.8u — the design constraint is step < radius so the marble surface
// stays in contact with BOTH facets across the seam (continuous roll, no
// perpendicular slam). N=15 gives a 0.333u step (42% of the radius) — a wide
// safety margin against perpendicular impulses while keeping the collider count
// manageable for resolveStatic (which is O(bodies × colliders) per substep with
// no broadphase).
//
// Other invariants preserved exactly:
//   - Total along-axis length = pFacet*6 (so the centerline reaches the same
//     point the v10 horn did; the following drop()/etc see the same b.cursor).
//   - Same dirAt(pDropSlope) on every facet → same slope.
//   - Same backOverlap=0 (both surfaces lie on pDropSlope, no up-step dam can form).
//   - RNG-free (no g.intn/g.f draws), so v11's downstream RNG flow is determined
//     only by the rest of verticalV11 — not by horn subdivision.
//
// Why N=15 (not N=40 as originally tried): each addFloorOver call appends 4
// static colliders (floor + 2 walls + tube wrapper), so the horn alone adds
// 4×N to Course.Colliders. At N=40 that's +160 vs v10's 24, roughly doubling
// every SimulateCourse call (verified: Contained sweep went from ~2.55s/seed
// for v10 to ~5.28s/seed for v11@N=40; 120-seed Duration breached the 10-min
// test timeout). N=15 yields 60 horn colliders — a 2.5× cut at the cost of
// raising the seam step from 0.125u to 0.333u, both deep inside the radius
// safety envelope. Per-sim cost ≈ 1.5× v10 instead of 2.1×; production
// Monte Carlo pricing latency rises proportionally.
//
// Bumping N higher than 15 only matters if a player can SEE the residual
// stepping in the rendered mesh from spectator distance — the physics already
// absorbs the step. Revisit only on a visual complaint, not a fairness one.
const pV11HornSegments = 15

func (g *trackGen) smoothHornStart() {
	const wStart, wEnd = 19.0, 9.0
	// Each micro-facet is short enough that the wall-step at each seam is
	// smaller than the marble radius. pFacet*6 total length / N micro-facets.
	subLen := pFacet * 6.0 / float64(pV11HornSegments)
	dir := g.dirAt(pDropSlope)
	for i := 0; i < pV11HornSegments; i++ {
		// Linear taper: facet i runs from width(i/N) to width((i+1)/N). Use the
		// midpoint width so each box is centred on the average — this keeps the
		// floor/wall/tube placement consistent at both ends of every facet.
		t := (float64(i) + 0.5) / float64(pV11HornSegments)
		w := wStart + (wEnd-wStart)*t
		g.b.addFloorOver(dir, subLen, w, vFloorThick, 0)
	}
}

// solidHornStart is the v12 replacement for smoothHornStart (SP9 #145, Vlad
// msg 1475, 2026-05-25): «зубцы остались. В чем проблема сделать одну
// сплошную стену под нужным углом?». v11's N=15 micro-facet horn still
// showed visible wall-fin teeth in the rendered scene because adjacent
// facets' wall boxes are perpendicular prisms sitting at slightly different
// x-offsets — every seam protrudes outward as a small triangular shelf,
// the renderer happily draws all 30 of them, and the spectator sees a
// pronounced sawtooth band on both sides of the wedge.
//
// The fix Vlad asked for is the right one: a Box collider's Axes field
// accepts any orthonormal basis, so a SINGLE Box per wall can be rotated by
// the horn's convergence angle to form a perfectly smooth tilted plane on
// the marble's side. No seams to render, no facet-to-facet step at all.
//
// Geometry, in the segment-local frame (right/up/dir from frame(dir)):
//
//	x_local = right (lateral across track), y_local = up (perpendicular to
//	   floor), z_local = dir (downslope)
//
//	Floor:  one flat rectangular box, width = wStart = 19u (the WIDER end),
//	         length = pFacet*6 = 21u along dir, thickness = vFloorThick. Sits
//	         on x=[-wStart/2,+wStart/2], y=[-vFloorThick,0], z=[0,length].
//	         At the front of the horn (z=length) the floor extends 5u past
//	         each wall — those protrusions are unreachable (the walls block
//	         the marble), so they exist only as visible flat shelves at the
//	         horn→drop seam. Trade for simplicity; can be replaced with a
//	         multi-box trapezoid approximation if the shelves look wrong.
//
//	Right wall:
//	  Inner face line in plan view runs from (+wStart/2, 0) at z=0 to
//	  (+wEnd/2, length) at z=length. Vector along this line is
//	    wL = normalize((-halfDiff, 0, length))   in local coords
//	  with halfDiff = (wStart - wEnd)/2 = 5u. Outward normal (perpendicular
//	  to wL, in the xz-plane, pointing +x-ish away from the centerline) is
//	    wOut = up × wL = (length/L, 0, halfDiff/L)   where L = |(-halfDiff, 0, length)|
//	  Box centre sits at the midpoint of the inner face, offset wOut*
//	  (wallThickness/2) outward and up*(wallHeight/2) upward. Half-extents
//	  are (wallThickness/2, wallHeight/2, L/2) along axes (wOut, up, wL).
//
//	Left wall: mirror across x=0. Inner face from (-wStart/2, 0) at z=0 to
//	  (-wEnd/2, length) at z=length. wL_left = normalize((+halfDiff, 0, length)),
//	  wOut_left = wL_left × up = (-length/L, 0, halfDiff/L) (away from origin).
//	  Same half-extents.
//
// No tube wrapper. The horn's 21u span operates without an inverse cylinder
// — the two solid walls + flat floor are the entire containment. The
// drop() that follows immediately calls addFloorOver, which (since
// enableTube was set) appends a tube starting at the horn end and extending
// inward by tubeSeamPad=1u. So the continuous bore picks up at the horn-
// drop boundary, the marble flows out of the horn straight into the drop
// tube, and the v11→v12 change is localised to a 21u stretch of open-bore
// containment.
//
// Centerline: exactly ONE vertex appended (at b.cur + dir*length). v11's
// 15 horn vertices became 2 (start + end). The centerline through the horn
// is now a straight segment — the same straight axis v11's polyline
// approximated piecewise. Bore audit and gate progress both evaluate
// against polylines; a single straight segment is well-defined.
//
// Determinism: no RNG draws, only + - * / sqrt (via Vec3.Normalize). Build
// bit-identical native vs wasm modulo the same FP-rounding-mode drift
// task #135 tracks for v4..v11.
//
// Collider count: 3 (floor + 2 walls). v11: 60. v10: 24. So v12 is
// CHEAPER per sim than either ancestor — resolveStatic still has no
// broadphase, but with 3 horn colliders contributing instead of 60, the
// per-sim Monte Carlo cost drops accordingly.
func (g *trackGen) solidHornStart() {
	const wStart, wEnd = 19.0, 9.0
	const length = pFacet * 6.0 // 21u, same total horn length as v10/v11
	halfDiff := (wStart - wEnd) * 0.5
	dir := g.dirAt(pDropSlope)
	right, up := frame(dir)

	// Floor: one rectangular box at the wider end's width. Same construction
	// as addFloorOver's floor box (axes aligned with right/up/dir), no tube
	// wrapper.
	mid := g.b.cur.Add(dir.Scale(length * 0.5))
	floorCenter := mid.Sub(up.Scale(vFloorThick * 0.5))
	g.b.add(Box{
		Center: floorCenter,
		Half:   Vec3{wStart * 0.5, vFloorThick * 0.5, length * 0.5},
		Axes:   [3]Vec3{right, up, dir},
	})

	// Tilted-wall geometry. Compute the wall's long axis and its outward
	// normal in the LOCAL segment frame, then convert each local-frame vector
	// to world coordinates via the segment basis (right, up, dir).
	//
	//   wLLocal: unit vector along the right wall's inner face line, in
	//            local coords (x=right, y=up, z=dir). Goes from (+wStart/2,
	//            0, 0) to (+wEnd/2, 0, length), so its direction is
	//            (-halfDiff, 0, length) normalised.
	//   wOutLocal: perpendicular to wLLocal in the xz-plane, pointing +x-ish
	//              outward from the wedge for the right wall.
	wLLocal := Vec3{-halfDiff, 0, length}.Normalize()
	wOutLocal := Vec3{0, 1, 0}.Cross(wLLocal) // (length/L, 0, halfDiff/L)
	wallHalfLen := Vec3{-halfDiff, 0, length}.Len() * 0.5

	// Convert a local-frame vector (lx, ly, lz) to world-frame:
	//   world = lx*right + ly*up + lz*dir.
	toWorld := func(lx, ly, lz float64) Vec3 {
		return right.Scale(lx).Add(up.Scale(ly)).Add(dir.Scale(lz))
	}

	// Right wall.
	//   midpoint of inner face in local: ((wStart+wEnd)/4, 0, length/2)
	//   centre = midpoint + wOutLocal*(wallThickness/2) + up*(wallHeight/2)
	rMidLocalX := (wStart + wEnd) * 0.25
	rMidLocalZ := length * 0.5
	rCenterLocal := Vec3{
		rMidLocalX + wOutLocal.X*(wallThickness*0.5),
		wallHeight * 0.5,
		rMidLocalZ + wOutLocal.Z*(wallThickness*0.5),
	}
	rCenter := g.b.cur.Add(toWorld(rCenterLocal.X, rCenterLocal.Y, rCenterLocal.Z))
	rOutWorld := toWorld(wOutLocal.X, wOutLocal.Y, wOutLocal.Z)
	rUpWorld := up
	rLongWorld := toWorld(wLLocal.X, wLLocal.Y, wLLocal.Z)
	g.b.add(Box{
		Center: rCenter,
		Half:   Vec3{wallThickness * 0.5, wallHeight * 0.5, wallHalfLen},
		Axes:   [3]Vec3{rOutWorld, rUpWorld, rLongWorld},
	})

	// Left wall — mirror across x=0 in local frame.
	//   wLLocal_left = (+halfDiff, 0, length)/L
	//   wOutLocal_left = wLLocal_left × up = (-length/L, 0, halfDiff/L)
	//                    (negative x, slightly +z — outward from the wedge)
	wLLocalLeft := Vec3{halfDiff, 0, length}.Normalize()
	wOutLocalLeft := wLLocalLeft.Cross(Vec3{0, 1, 0})
	lMidLocalX := -(wStart + wEnd) * 0.25
	lCenterLocal := Vec3{
		lMidLocalX + wOutLocalLeft.X*(wallThickness*0.5),
		wallHeight * 0.5,
		rMidLocalZ + wOutLocalLeft.Z*(wallThickness*0.5),
	}
	lCenter := g.b.cur.Add(toWorld(lCenterLocal.X, lCenterLocal.Y, lCenterLocal.Z))
	lOutWorld := toWorld(wOutLocalLeft.X, wOutLocalLeft.Y, wOutLocalLeft.Z)
	lLongWorld := toWorld(wLLocalLeft.X, wLLocalLeft.Y, wLLocalLeft.Z)
	g.b.add(Box{
		Center: lCenter,
		Half:   Vec3{wallThickness * 0.5, wallHeight * 0.5, wallHalfLen},
		Axes:   [3]Vec3{lOutWorld, up, lLongWorld},
	})

	// Advance cursor by the segment length. ONE centerline vertex appended.
	// Crucially: NO tube wrapper — we deliberately skip g.b.addTube here.
	g.b.cur = g.b.cur.Add(dir.Scale(length))
	g.b.centers = append(g.b.centers, g.b.cur)
}

// funnel lays a straight floor flanked by two converging rails, re-bunching a
// strung-out field toward the centerline before the next feature.
func (g *trackGen) funnel() {
	start := g.b.cursor()
	dir := g.dirAt(pCruise)
	length := pFacet * 5
	r, up := frame(dir)
	g.b.addFloorOver(dir, length, pWidth, vFloorThick, pOverlap)

	topHalf := pWidth*0.5 - 0.4
	botHalf := vThroatHalf
	lt := start.Add(dir.Scale(1)).Add(r.Scale(-topHalf)).Add(up.Scale(0.5))
	lb := start.Add(dir.Scale(length - 1)).Add(r.Scale(-botHalf)).Add(up.Scale(0.5))
	rt := start.Add(dir.Scale(1)).Add(r.Scale(topHalf)).Add(up.Scale(0.5))
	rb := start.Add(dir.Scale(length - 1)).Add(r.Scale(botHalf)).Add(up.Scale(0.5))
	g.b.add(Capsule{A: lt, B: lb, R0: vRailRadius})
	g.b.add(Capsule{A: rt, B: rb, R0: vRailRadius})
}

// bumpers lays a straight floor strewn with sphere bumpers in an alternating
// slalom: consecutive bumpers sit on opposite sides of the centerline (never ON
// it) and are spread evenly down the run, so the field is scattered without ever
// pinning a marble. A bumper exactly on the centerline traps a marble head-on in
// a symmetric cusp it cannot roll out of (the lateral momentum oscillates through
// zero); an off-centre bumper lets the slope slide the marble around it. The
// alternating sides also guarantee a clear serpentine path — two bumpers never
// straddle the lane at the same point.
func (g *trackGen) bumpers() {
	start := g.b.cursor()
	dir := g.dirAt(pCruise)
	length := pFacet * 5
	r, _ := frame(dir)
	g.b.addFloorOver(dir, length, pWidth, vFloorThick, pOverlap)

	count := g.intn(3, 5)
	for i := 0; i < count; i++ {
		// Even along-spacing keeps any two bumpers apart down the run.
		along := length * (float64(i) + 0.5) / float64(count)
		// |off| in [1.0, pWidth*0.32], side alternating by index → slalom.
		off := g.f(1.0, pWidth*0.32)
		if i%2 == 1 {
			off = -off
		}
		g.b.add(Sphere{C0: start.Add(dir.Scale(along)).Add(r.Scale(off)), R0: pBumperR})
	}
}

// mine lays a straight floor seeded with 1-2 periodically-pulsing mines, sitting
// off-centre on the surface. Each blast shoves nearby marbles outward, scattering
// the field; between blasts a mine is just a small inert nub. Mines never remove
// floor, so they cannot strand a marble.
func (g *trackGen) mine() {
	start := g.b.cursor()
	dir := g.dirAt(pCruise)
	length := pFacet * 4
	r, up := frame(dir)
	g.b.addFloorOver(dir, length, pWidth, vFloorThick, pOverlap)

	for i, count := 0, g.intn(1, 2); i < count; i++ {
		along := length * (float64(i) + 1) / float64(count+1)
		off := g.f(-pWidth*0.22, pWidth*0.22)
		center := start.Add(dir.Scale(along)).Add(r.Scale(off)).Add(up.Scale(pMineNubR))
		period := g.f(pMinePeriodLo, pMinePeriodHi)
		g.b.addDynamic(Mine{
			Center:   center,
			NubR:     pMineNubR,
			BlastR:   g.f(pMineBlastLo, pMineBlastHi),
			Phase:    g.f(0, period),
			Period:   period,
			BlastDur: period * pMineBlastFrac,
		})
	}
}

// barrier lays a straight floor with 1-2 pop-up barriers, each spanning only the
// central part of the lane (so a side gap always remains) and offset so the open
// gap varies. Each barrier rises for part of every cycle and retracts the rest,
// deflecting marbles without ever penning them (it retracts every period) or
// removing floor.
func (g *trackGen) barrier() {
	start := g.b.cursor()
	dir := g.dirAt(pCruise)
	length := pFacet * 4
	r, up := frame(dir)
	g.b.addFloorOver(dir, length, pWidth, vFloorThick, pOverlap)

	for i, count := 0, g.intn(1, 2); i < count; i++ {
		along := length * (float64(i) + 1) / float64(count+1)
		side := g.f(-pWidth*0.2, pWidth*0.2)
		base := start.Add(dir.Scale(along)).Add(r.Scale(side))
		period := g.f(pBarPeriodLo, pBarPeriodHi)
		g.b.addDynamic(PopBarrier{
			Base:      base,
			Right:     r,
			Up:        up,
			Dir:       dir,
			HalfWidth: pWidth * pBarHalfFrac,
			HalfThick: 0.3,
			Height:    pBarHeight,
			Phase:     g.f(0, period),
			Period:    period,
			UpDur:     period * pBarUpFrac,
		})
	}
}

// platform lays a straight floor with one laterally-sliding panel riding flush
// with the catch floor mid-run. The panel's surface velocity sweeps a riding
// marble sideways; when the panel slides out from under it the marble is already
// on the catch floor at the same height (seamless, no drop) and the lane walls
// contain it — so it scatters the field without ever stranding a marble.
func (g *trackGen) platform() {
	start := g.b.cursor()
	dir := g.dirAt(pCruise)
	length := pFacet * 4
	r, up := frame(dir)
	g.b.addFloorOver(dir, length, pWidth, vFloorThick, pOverlap)

	// Panel top flush with the centerline (== catch-floor top), centred mid-run.
	c0 := start.Add(dir.Scale(length * 0.5))
	period := g.f(pPlatPeriodLo, pPlatPeriodHi)
	g.b.addDynamic(MovePlatform{
		Center0:   c0,
		Axis:      r,
		Right:     r,
		Up:        up,
		Dir:       dir,
		HalfWidth: pWidth * pPlatHalfFrac,
		HalfThick: pPlatThick,
		HalfLen:   pPlatHalfLen,
		Amp:       g.f(pPlatAmpLo, pPlatAmpHi),
		Phase:     g.f(0, period),
		Period:    period,
	})
}

// seesaw floats a load-coupled springboard over a steep recessed chute. The
// board is hinged at its uphill edge (flush with the entry, only a board-thick
// lip to roll over) and rests along the gentle cruise slope; the chute floor
// beneath it descends on the much steeper drop slope, so the gap under the
// board's free end always exceeds how far the board can bend. A loaded board
// tips marbles off its end into the chute — which carries them straight out —
// and can never pinch a marble against the floor (the prior flush-on-floor
// design dammed the whole field). The board is also narrower than the lane, so
// marbles stream freely past it on either side. The restoring spring re-levels
// the board for the next pack.
func (g *trackGen) seesaw() {
	boardDir := g.dirAt(pCruise) // gentle board rest slope
	r, up := frame(boardDir)
	// Sink the hinge by one board-thickness so the board's TOP — not its centre —
	// is flush with the entry floor. Its uphill end-face is then buried below the
	// surface and marbles roll straight on; left at floor level it was a 0.3 lip
	// that pinned the odd slow marble against the un-tilting hinge end (~1/8
	// stranded per board).
	hinge := g.b.cursor().Sub(up.Scale(pSeesawThick))
	// Steep chute beneath and beyond the board: pFacet*3 along the drop slope
	// spans the board's horizontal footprint with runout to spare. No back-overlap
	// (like drop): the steep floor must not poke up above the gentler entry.
	g.b.addFloorOver(g.dirAt(pSeesawPitSlope), pFacet*3, pWidth, vFloorThick, 0)
	g.b.addDynamic(&Seesaw{
		Pivot:     hinge,
		Right:     r,
		Up:        up,
		Dir:       boardDir,
		Length:    pSeesawLen,
		HalfWidth: pWidth * 0.5 * pSeesawWFrac,
		HalfThick: pSeesawThick,
		MaxTilt:   pSeesawMaxTilt,
		Stiffness: pSeesawStiff,
		Damping:   pSeesawDamp,
		LoadGain:  pSeesawGain,
	})
}

// finish lays the gentle runout basin where lanes merge to the line.
// Width matches pWidth (msg 1700): every track fragment shares one width
// so seams between segments are flush — no visible step where one
// segment ends 1u wider than the next.
func (g *trackGen) finish() {
	g.b.addFloorOver(g.dirAt(pFinSlope), pFacet*4, pWidth, vFloorThick, pOverlap)
}

// verticalV3 assembles a fresh course from the RNG: an opening drop, a
// seed-drawn middle sequence of nodes, a re-bunching funnel, then the finish
// basin. The marble count sizes the start row; the layout is otherwise
// seed-driven. RandomizeSpawns is set so the start grid is shuffled too.
func verticalV3(n int, rng *RNG) Course {
	g := &trackGen{
		b:    newCourseBuilder(Vec3{0, pTop, 0}),
		rng:  rng,
		head: Vec3{0, 0, 1},
	}

	g.drop() // always open with a plunge so the field has speed entering node 1

	for i, k := 0, g.intn(5, 8); i < k; i++ {
		switch g.intn(0, 9) {
		case 0:
			g.straight()
		case 1:
			g.turn(-1)
		case 2:
			g.turn(1)
		case 3:
			g.funnel()
		case 4:
			g.drop()
		case 5:
			g.bumpers()
		case 6:
			g.mine()
		case 7:
			g.barrier()
		case 8:
			g.seesaw()
		default:
			g.platform()
		}
	}

	g.funnel() // re-bunch before the line
	g.finish()

	c := g.b.Build([]float64{0.2, 0.4, 0.6, 0.8, 1.0}, openingSpawns(n), Vec3{0, -9.8, 0})
	c.RandomizeSpawns = true
	return c
}

// openingSpawns lays a staggered row across the top of the opening drop, just
// above the floor, for the r=0.4 default ball (v3). The slot order is shuffled
// per race (RandomizeSpawns).
func openingSpawns(n int) []Vec3 { return openingSpawnsCfg(n, vSpawnSpread, 0.45) }

// openingSpawnsCfg is openingSpawns with the lateral spread and along-track queue
// stagger as parameters, so a course authored for a bigger ball (vertical@v4,
// r=0.8) can spread the row wider and stagger it deeper to spawn collision-free
// without disturbing v3's narrow r=0.4 grid.
func openingSpawnsCfg(n int, spread, stagger float64) []Vec3 {
	start := Vec3{0, pTop, 0}
	dir0 := Vec3{0, -pDropSlope, 1}.Normalize()
	r0, up0 := frame(dir0)
	spawns := make([]Vec3, n)
	for i := 0; i < n; i++ {
		var side float64
		if n > 1 {
			side = (float64(i)/float64(n-1) - 0.5) * spread
		}
		spawns[i] = start.
			Add(dir0.Scale(float64(i) * stagger)).
			Add(r0.Scale(side)).
			Add(up0.Scale(0.6))
	}
	return spawns
}
