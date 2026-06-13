package sim

// course_procedural_v12.go assembles vertical@v12. Same obstacle-free middle
// run as v11, but the START horn is rebuilt from scratch: instead of N=15
// stepped micro-facets (smoothHornStart), v12 uses ONE wide flat floor box
// plus TWO TILTED wall boxes — a single solid wall per side angled inward
// at the horn's convergence angle. Zero seams, zero visible fins.
//
// Driving feedback — Vlad msg 1475, 2026-05-25, with a top-down screenshot of
// v11 in production showing residual triangular wall-fins on both sides of
// the wedge:
//
//	«зубцы остались. В чем проблема сделать одну сплошную стену под нужным углом?»
//
// He's right: a Box collider's Axes field accepts any orthonormal basis, so
// a single Box can be rotated by the horn's taper angle to form a smooth
// converging wall. The N-stepped pattern in hornStart() / smoothHornStart()
// was inertia from copying addFloorOver(), not a geometric necessity.
//
// Changes vs v11:
//
//  1. g.solidHornStart() replaces g.smoothHornStart(). 3 colliders for the
//     entire horn (1 floor + 2 walls) vs v11's 60 (15 floors + 30 walls +
//     15 tubes). Wall inner faces are perfectly smooth tilted planes from
//     (±9.5, ·, 0) to (±4.5, ·, 21u) in segment-local coords.
//
//  2. NO tube wrapper over the horn span. v10/v11 wrapped each horn micro-
//     facet in a per-facet Tube, which was both a cost (15 extra colliders)
//     and a renderer eyesore (a stepped cylindrical envelope visible from
//     above as the same fin pattern). The solid walls + flat floor of v12
//     contain marbles fully: marbles drop from the drum just above pV4Top,
//     land on the floor with near-zero vertical velocity, then roll/slide
//     down the wedge — they never reach wallHeight=2.5 above the floor at
//     the horn end where the bore would have been narrowest. The drop()
//     immediately following still calls addFloorOver, which still calls
//     addTube — the continuous bore picks up from the horn end onward,
//     unchanged from v11.
//
//  3. b.cur advances by length=pFacet*6 along dirAt(pDropSlope) and exactly
//     one centerline vertex is appended at the segment end (vs v11's 15
//     centerline vertices through the horn). The centerline polyline through
//     the horn is now a single straight segment; bore audit and gate progress
//     evaluate against that straight line — equivalent to a perfectly
//     straight horn axis, which is exactly what v11's polyline already
//     approximated.
//
// Why a new version (not a v11 tweak): the collider set, the collider count,
// the centerline density, and the tube coverage all change. Every seed
// produces a different Outcome (different collision history at the horn,
// different early-race dynamics). v11's archived rounds must keep replaying
// byte-for-byte from their revealed seed+commit, so v12 is registered
// separately with its own golden and its own determinism row in
// scripts/verify-wasm-determinism.sh. When chess obstacles + bench-pedestal
// scenery are approved, they get reintroduced behind their own version
// numbers (v13, v14, …) — never by mutating v12.
//
// Performance: solidHornStart is the cheapest horn variant yet. Each
// resolveStatic substep iterates Course.Colliders for every body; v12's
// horn contributes 3 colliders, v11's contributed 60, v10's contributed 24.
// Expect per-sim cost ≈ 0.6× v11 (= ~0.9× v10) — the solid-wall horn is
// actually faster than v10's stepped hornStart, not just visually cleaner.
// Production Monte Carlo pricing latency drops proportionally.

func init() { proceduralBuilders["vertical@v12"] = verticalV12 }

func verticalV12(n int, rng *RNG) Course {
	g := &trackGen{
		b:    newCourseBuilder(Vec3{0, pV4Top, 0}),
		rng:  rng,
		head: Vec3{0, 0, 1},
	}
	g.b.enableTube(pV4TubeMargin) // tube armed; horn opts out, drop() onward uses it

	g.solidHornStart() // SP9 #145: 1 floor + 2 tilted walls, no tube, no facet seams
	g.drop()           // standard opening plunge (RNG flow starts here; identical to v11)

	// Obstacle-free action palette — same as v11. Only {turn, straight, funnel};
	// no bumpers, no mines, no barriers, no platforms, no seesaws. Weights
	// match v11 so the middle-run RNG draws produce equivalent layout density.
	actions := []func(){
		func() { g.turn(-1) }, func() { g.turn(-1) },
		func() { g.turn(1) }, func() { g.turn(1) },
		g.straight, g.straight, g.straight, g.straight,
		g.funnel, g.funnel,
	}

	for i := 0; i < pV5Nodes; i++ {
		switch {
		case i > 0 && i%pV4FunnelEach == 0:
			g.funnel()
		default:
			actions[g.intn(0, len(actions)-1)]()
		}
	}

	g.funnel() // re-bunch before the line
	g.finish()

	c := g.b.Build(
		[]float64{0.2, 0.4, 0.6, 0.8, 1.0},
		openingSpawnsCfg(n, pV4SpawnSpread, pV4SpawnStagger),
		Vec3{0, -9.8, 0},
	)
	c.RandomizeSpawns = true
	c.Radius = pV4Radius
	c.MinRollSpeed = pV7MinRoll
	c.RecoveryTimeS = pV7RecoveryS
	c.CatchupGain = pV6CatchupGain
	c.Spawns = symStaggerSpawns(n, pV4SpawnSpread, pV4SpawnStagger, rng)
	c.Dynamics = stripPopBarriers(c.Dynamics)
	return c
}
